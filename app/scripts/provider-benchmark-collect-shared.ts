import { createHash } from 'node:crypto'
import type { DbApi } from '../src/lib/db-api.js'
import type { ProviderBenchmarkObservation } from '../src/lib/provider-benchmark.js'
import { createRequestPool, type RequestPool } from '../src/lib/throttle.js'
import {
	defaultFareOptions, type Connection, type FareOptions, type Station,
} from '../src/lib/types.js'

export { CONFIG_RELATIVE_PATH, loadCheckpoint, prepareRun, writeCheckpoint } from './provider-benchmark-collect-checkpoint.js'
export type { CheckpointIdentity } from './provider-benchmark-collect-checkpoint.js'

export interface TimeBand {
	id: string
	from: string
	to: string
}

export interface SampleCalendar {
	maximumHorizonDays: number
	weekdays: number[]
}

/** Observation fields the shared checkpoint and sampling helpers rely on. */
export interface SampledObservation extends ProviderBenchmarkObservation {
	timeBand: string
}

const DAY_MS = 86_400_000

export const argument = (name: string): string | null => {
	const index = process.argv.indexOf(name)
	return index >= 0 ? process.argv[index + 1] ?? null : null
}

export const cleanError = (error: unknown): string => {
	const value = error instanceof Error ? error.message : String(error)
	return value.replaceAll(/[\r\n\t]+/g, ' ').slice(0, 240)
}

export const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex')

/** Command-line target, bounded by the configured cohort size. */
export const resolveTarget = (targetArgument: string | null, configuredTarget: number): number => {
	const target = targetArgument === null ? configuredTarget : Number(targetArgument)
	if (!Number.isInteger(target) || target < 1 || target > configuredTarget) {
		throw new Error(`Invalid target ${targetArgument ?? ''}`)
	}
	return target
}

/** Timestamped run directory name for a default output path. */
export const runStamp = (): string => new Date().toISOString().replaceAll(/[:.]/g, '-')

/** Default DB fare options for one adult without discounts. */
export const singleAdultFareOptions = (): FareOptions => {
	const options = defaultFareOptions()
	options.travellers = [{ type: 'ERWACHSENER', age: 30, bahncard: null }]
	return options
}

export const createDbPool = (): RequestPool => createRequestPool({
	concurrency: 1, spacingMs: 500, maxSpacingMs: 8000,
	retries: 5, burst: 48, refillPerMinute: 12,
})

export const createProviderPool = (spacingMs: number): RequestPool => createRequestPool({
	concurrency: 1, spacingMs,
	maxSpacingMs: 20_000, retries: 6, burst: 12, refillPerMinute: 10,
})

/** Exact-name DB station lookup, cached for the whole run. */
export const createStationResolver = (db: DbApi, dbPool: RequestPool) => {
	const stations = new Map<string, Station>()
	return async (name: string): Promise<Station> => {
		const cached = stations.get(name)
		if (cached) {
			return cached
		}
		const matches = await dbPool.run(() => db.locations(name, { limit: 12 }))
		const exact = matches.find(value => value.name === name)
		if (!exact) {
			throw new Error(`Station not found: ${name}`)
		}
		stations.set(name, exact)
		return exact
	}
}

const berlinDay = (): string => new Intl.DateTimeFormat('en-CA', {
	timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date())

const addDays = (day: string, offset: number): string =>
	new Date(Date.parse(`${day}T12:00:00Z`) + offset * DAY_MS).toISOString().slice(0, 10)

/** Future Berlin days within the horizon that fall on a configured weekday. */
export const sampleDays = (config: SampleCalendar): string[] => {
	const today = berlinDay()
	const days: string[] = []
	for (let offset = 1; offset <= config.maximumHorizonDays; offset += 1) {
		const day = addDays(today, offset)
		if (config.weekdays.includes(new Date(`${day}T12:00:00Z`).getUTCDay())) {
			days.push(day)
		}
	}
	return days
}

const clockMinutes = (iso: string): number | null => {
	const match = /T(\d{2}):(\d{2})/.exec(iso)
	return match ? Number(match[1]) * 60 + Number(match[2]) : null
}

export const inBand = (connection: Connection, band: TimeBand): boolean => {
	const value = clockMinutes(connection.departure)
	const from = clockMinutes(`T${band.from}`)
	const to = clockMinutes(`T${band.to}`)
	if (value === null || from === null || to === null) {
		return false
	}
	return value >= from && value <= to
}

export const sampleKey = (corridor: string, day: string, bandId: string): string =>
	`${corridor}:${day}:${bandId}`

export const observedSampleKeys = (observations: readonly SampledObservation[]): Set<string> =>
	new Set(observations.map(row => sampleKey(row.corridor, row.departure.slice(0, 10), row.timeBand)))

/** ECB reference-rate provenance stored with converted prices. */
export const ecbFx = (rate: { observedOn: string, unitsPerEuro: number }) => ({
	fx: {
		source: 'ECB' as const,
		observedOn: rate.observedOn,
		unitsPerEuro: rate.unitsPerEuro,
		cardOrIssuerFxFeesExcluded: true as const,
	},
})
