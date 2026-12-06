import { sellerQuoteRequestForConnection } from '../src/lib/seller-request.js'
import type { SellerQuoteRequest } from '../src/lib/seller-quotes.js'
import { measuredSellerStationAliases } from '../src/lib/seller-stations.js'
import type { Connection, FareOptions, Station } from '../src/lib/types.js'
import {
	cleanError, inBand, observedSampleKeys, sampleDays, sampleKey, writeCheckpoint,
	type CheckpointIdentity, type SampleCalendar, type TimeBand,
} from './provider-benchmark-collect-shared.js'
import {
	ticketObservation, type CollectedTicketObservation,
} from './provider-ticket-benchmark-collect-observation.js'
import {
	dbReference, providerPick, type TicketQuoteContext,
} from './provider-ticket-benchmark-collect-quote.js'

export interface TicketCohort {
	providerId: string
	from: string
	to: string
	target: number
}

export interface TicketBenchmarkConfig extends SampleCalendar {
	version: number
	timezone: string
	timeBands: TimeBand[]
	ticketCohorts: TicketCohort[]
	coverageCohorts: TicketCohort[]
}

export interface TicketCollectorContext extends TicketQuoteContext {
	identity: CheckpointIdentity
	outputPath: string
	config: TicketBenchmarkConfig
	cohorts: readonly TicketCohort[]
	station: (name: string) => Promise<Station>
	observations: CollectedTicketObservation[]
}

interface CorridorDay {
	cohort: TicketCohort
	corridor: string
	day: string
	origin: Station
	destination: Station
}

const firstDirect = (
	connections: Connection[], band: TimeBand, origin: Station, destination: Station, options: FareOptions,
): { connection: Connection, request: SellerQuoteRequest } | null => {
	for (const connection of connections) {
		if (connection.cancelled || connection.changes !== 0 || !inBand(connection, band)) {
			continue
		}
		const request = sellerQuoteRequestForConnection(
			connection, origin, destination, options, measuredSellerStationAliases,
		)
		if (request) {
			return { connection, request }
		}
	}
	return null
}

const trainLabel = (connection: Connection): string => connection.legs.filter(leg => leg.product !== 'WALK')
	.map(leg => `${leg.category ?? ''} ${leg.number ?? ''}`.trim()).join(' + ')

/** Collects one direct train per cohort, day and time band until each cohort target is reached. */
export class TicketCollector {
	private readonly seen: Set<string>
	private readonly seenSamples: Set<string>

	constructor (private readonly context: TicketCollectorContext) {
		this.seen = new Set(context.observations.map(row => row.id))
		this.seenSamples = observedSampleKeys(context.observations)
	}

	private cohortDone (cohort: TicketCohort, corridor: string): boolean {
		const { observations, identity } = this.context
		return observations.length >= identity.target ||
			observations.filter(row => row.corridor === corridor).length >= cohort.target
	}

	async collect (): Promise<void> {
		for (const cohort of this.context.cohorts) {
			await this.collectCohort(cohort)
		}
	}

	private async collectCohort (cohort: TicketCohort): Promise<void> {
		const corridor = `${cohort.from} - ${cohort.to}`
		for (const day of sampleDays(this.context.config)) {
			if (this.cohortDone(cohort, corridor)) {
				return
			}
			let origin: Station
			let destination: Station
			try {
				[origin, destination] = await Promise.all([
					this.context.station(cohort.from), this.context.station(cohort.to),
				])
			} catch (error) {
				process.stdout.write(`[station] ${corridor}: ${cleanError(error)}\n`)
				continue
			}
			await this.collectDay({ cohort, corridor, day, origin, destination })
		}
	}

	private async collectDay (corridorDay: CorridorDay): Promise<void> {
		for (const band of this.context.config.timeBands) {
			if (this.cohortDone(corridorDay.cohort, corridorDay.corridor)) {
				return
			}
			await this.collectSample(corridorDay, band)
		}
	}

	private async selectTrain (
		{ corridor, day, origin, destination }: CorridorDay,
		band: TimeBand,
	): Promise<ReturnType<typeof firstDirect>> {
		const { db, dbPool, options } = this.context
		try {
			return firstDirect(await dbPool.run(() => db.journeysAt(
				origin.id, destination.id, `${day}T${band.from}:00`, options,
			)), band, origin, destination, options)
		} catch (error) {
			process.stdout.write(`[journey] ${day} ${corridor}: ${cleanError(error)}\n`)
			return null
		}
	}

	private async collectSample (corridorDay: CorridorDay, band: TimeBand): Promise<void> {
		const { corridor, day } = corridorDay
		const key = sampleKey(corridor, day, band.id)
		if (this.seenSamples.has(key)) {
			return
		}
		const selected = await this.selectTrain(corridorDay, band)
		if (!selected) {
			return
		}
		const { connection, request } = selected
		const train = trainLabel(connection)
		const id = `${this.context.identity.providerId}:${corridor}:${connection.departure}:${train}`
		if (this.seen.has(id)) {
			this.seenSamples.add(key)
			return
		}
		const reference = await dbReference(this.context, connection, request)
		const pick = await providerPick(this.context, request)
		const sample = { id, corridor, connection, request, train, timeBand: band.id }
		this.context.observations.push(await ticketObservation(this.context, sample, reference, pick))
		this.seen.add(id)
		this.seenSamples.add(key)
		await writeCheckpoint(this.context.outputPath, this.context.identity, this.context.observations, false)
		process.stdout.write(
			`[${this.context.observations.length}/${this.context.identity.target}] ${day} ${corridor} ` +
			`${pick.providerResult}\n`,
		)
	}
}
