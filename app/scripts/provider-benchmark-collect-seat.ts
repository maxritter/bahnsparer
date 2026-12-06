import type { DbApi } from '../src/lib/db-api.js'
import type { ProviderBenchmarkObservation } from '../src/lib/provider-benchmark.js'
import type {
	CurrencyConverter, ReservationProvider, ReservationRequest,
} from '../src/lib/reservation-providers.js'
import { seatReservationRequest } from '../src/lib/seat-reservation.js'
import type { RequestPool } from '../src/lib/throttle.js'
import type { Connection, FareOptions, Station } from '../src/lib/types.js'
import {
	cleanError, ecbFx, inBand, observedSampleKeys, sampleDays, sampleKey, writeCheckpoint,
	type CheckpointIdentity, type SampleCalendar, type SampledObservation, type TimeBand,
} from './provider-benchmark-collect-shared.js'

export interface SeatCohort {
	providerId: string
	target: number
	routes: Array<[string, string]>
}

export interface SeatBenchmarkConfig extends SampleCalendar {
	version: number
	timezone: string
	timeBands: TimeBand[]
	seatCohorts: SeatCohort[]
}

export interface CollectedObservation extends SampledObservation {
	train: string
	originId: string | null
	destinationId: string | null
	dbError: string | null
	providerError: string | null
}

export interface SeatCollectorContext {
	identity: CheckpointIdentity
	outputPath: string
	config: SeatBenchmarkConfig
	cohort: SeatCohort
	db: DbApi
	dbPool: RequestPool
	provider: ReservationProvider
	converter: CurrencyConverter
	options: FareOptions
	station: (name: string) => Promise<Station>
	observations: CollectedObservation[]
}

interface ReferencePrice {
	referenceEur: number | null
	referenceResult: ProviderBenchmarkObservation['referenceResult']
	dbError: string | null
}

interface ProviderQuote {
	providerResult: ProviderBenchmarkObservation['providerResult']
	candidate: ProviderBenchmarkObservation['candidate']
	automaticBooking: boolean
	providerError: string | null
}

interface SeatSample {
	day: string
	corridor: string
	fromName: string
	toName: string
	from: Station
	to: Station
	band: TimeBand
}

const firstReservable = (connections: Connection[], band: TimeBand): Connection | null =>
	connections.find(connection => connection.changes === 0 && inBand(connection, band) &&
		seatReservationRequest(connection, false) !== null) ?? null

const trainKey = (providerId: string, request: ReservationRequest): string =>
	`${providerId}:${request.train.fromExtId}:${request.train.toExtId}:` +
	`${request.train.departure}:${request.train.line}`

/** Collects direct reservable trains per day, route and time band until the target is reached. */
export class SeatCollector {
	private readonly seen: Set<string>
	private readonly seenSamples: Set<string>
	private attempts = 0

	constructor (private readonly context: SeatCollectorContext) {
		this.seen = new Set(context.observations.map(row => row.id))
		this.seenSamples = observedSampleKeys(context.observations)
	}

	private get done (): boolean {
		return this.context.observations.length >= this.context.identity.target
	}

	async collect (): Promise<void> {
		for (const day of sampleDays(this.context.config)) {
			for (const route of this.context.cohort.routes) {
				await this.collectRoute(day, route)
				if (this.done) {
					return
				}
			}
		}
	}

	private async collectRoute (day: string, [fromName, toName]: [string, string]): Promise<void> {
		const corridor = `${fromName} - ${toName}`
		const { timeBands } = this.context.config
		if (timeBands.every(band => this.seenSamples.has(sampleKey(corridor, day, band.id)))) {
			return
		}
		let from: Station
		let to: Station
		try {
			[from, to] = await Promise.all([this.context.station(fromName), this.context.station(toName)])
		} catch (error) {
			process.stdout.write(`[station] ${fromName} - ${toName}: ${cleanError(error)}\n`)
			return
		}
		for (const band of timeBands) {
			if (this.done) {
				return
			}
			await this.collectSample({ day, corridor, fromName, toName, from, to, band })
		}
	}

	private async findConnection (sample: SeatSample): Promise<Connection | null> {
		const { db, dbPool, options } = this.context
		let connection: Connection | null = null
		let dbError: string | null = null
		try {
			connection = firstReservable(await dbPool.run(() => db.journeysAt(
				sample.from.id, sample.to.id, `${sample.day}T${sample.band.from}:00`, options,
			)), sample.band)
		} catch (error) {
			dbError = cleanError(error)
		}
		if (!connection && (dbError || this.attempts % 10 === 0)) {
			process.stdout.write(`[attempt ${this.attempts}] ${sample.day} ${sample.fromName} - ${sample.toName} ` +
				`${sample.band.id}: ${dbError ?? 'no direct reservable train'}\n`)
		}
		return connection
	}

	private async collectSample (sample: SeatSample): Promise<void> {
		const key = sampleKey(sample.corridor, sample.day, sample.band.id)
		if (this.seenSamples.has(key)) {
			return
		}
		this.attempts += 1
		const connection = await this.findConnection(sample)
		if (!connection) {
			return
		}
		const request = seatReservationRequest(connection, false)
		if (!request) {
			return
		}
		const id = trainKey(this.context.identity.providerId, request)
		if (this.seen.has(id)) {
			return
		}
		this.seen.add(id)
		const reference = await this.referencePrice(connection)
		const quote = await this.quoteProvider(request)
		this.record(sample, id, request, reference, quote)
		this.seenSamples.add(key)
		await writeCheckpoint(this.context.outputPath, this.context.identity, this.context.observations, false)
		process.stdout.write(
			`[${this.context.observations.length}/${this.context.identity.target}] ${sample.day} ` +
			`${sample.fromName} - ${sample.toName} ${request.train.line} ${quote.providerResult}\n`,
		)
	}

	private async referencePrice (connection: Connection): Promise<ReferencePrice> {
		const { db, dbPool, options } = this.context
		try {
			const reservationPrice = db.reservationPrice?.bind(db)
			if (!reservationPrice) {
				throw new Error('DB reservation API unavailable')
			}
			const referenceEur = await dbPool.run(() => reservationPrice(connection, options))
			return { referenceEur, referenceResult: referenceEur === null ? 'unavailable' : 'priced', dbError: null }
		} catch (error) {
			return { referenceEur: null, referenceResult: 'error', dbError: cleanError(error) }
		}
	}

	private async quoteProvider (request: ReservationRequest): Promise<ProviderQuote> {
		try {
			const quote = await this.context.provider.quote(request)
			if (quote.kind === 'unavailable') {
				return { providerResult: 'unavailable', candidate: null, automaticBooking: false, providerError: null }
			}
			const euro = await this.context.converter.toEuro(quote.price)
			return {
				providerResult: 'priced',
				candidate: {
					amount: quote.price.amount,
					currency: quote.price.currency,
					approximateEur: euro?.amount ?? null,
					...(euro?.rate ? ecbFx(euro.rate) : {}),
				},
				automaticBooking: quote.booking.precision === 'fare' &&
					quote.booking.automation === 'same-origin-webview',
				providerError: null,
			}
		} catch (error) {
			return { providerResult: 'error', candidate: null, automaticBooking: false, providerError: cleanError(error) }
		}
	}

	private record (
		sample: SeatSample,
		id: string,
		request: ReservationRequest,
		reference: ReferencePrice,
		quote: ProviderQuote,
	): void {
		const priced = quote.providerResult === 'priced'
		this.context.observations.push({
			id,
			kind: 'seat',
			providerId: this.context.identity.providerId,
			providerName: this.context.provider.name,
			corridor: sample.corridor,
			departure: request.train.departure,
			exactMatch: true,
			automaticBooking: quote.automaticBooking,
			partyTotalComplete: priced,
			itineraryComplete: priced,
			termsKnown: priced,
			termsAtLeastAsGood: priced,
			termTradeoffs: [],
			referenceResult: reference.referenceResult,
			referenceEur: reference.referenceEur,
			candidate: quote.candidate,
			providerResult: quote.providerResult,
			train: request.train.line,
			originId: request.train.fromExtId,
			destinationId: request.train.toExtId,
			timeBand: sample.band.id,
			dbError: reference.dbError,
			providerError: quote.providerError,
		})
	}
}
