// Validation of the experiment definition. The DB API accepts an unknown product
// code and prices something else rather than rejecting it, so every code and
// every cross-reference in scenarios.json is checked here (see config.ts).

import type { CorridorSpec, HorizonSpec, ProfileSpec, Scenarios, SeriesSpec } from './types.ts'

/** Product codes DB accepts. An unknown one is priced as something else. */
const VALID_PRODUCTS = new Set([
	'ICE', 'EC_IC', 'IR', 'REGIONAL', 'SBAHN', 'BUS', 'SCHIFF', 'UBAHN', 'TRAM', 'ANRUFPFLICHTIG',
])

/** The six bucket start hours tagesbestpreis returns. Verified live. */
export const BUCKET_HOURS = ['00', '07', '10', '13', '16', '19']

export class ConfigError extends Error {}

const fail = (message: string): never => {
	throw new ConfigError(`scenarios.json: ${message}`)
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v)

const isIntegerAtLeast = (v: unknown, min: number): v is number =>
	typeof v === 'number' && Number.isInteger(v) && v >= min

const isNonEmptyString = (v: unknown): v is string =>
	typeof v === 'string' && v.trim() !== ''

const objectOrFail = (v: unknown, message: string): Record<string, unknown> =>
	isPlainObject(v) ? v : fail(message)

const nonEmptyArrayOrFail = (v: unknown, message: string): unknown[] =>
	Array.isArray(v) && v.length > 0 ? v : fail(message)

const integerOrFail = (v: unknown, min: number, message: string): number =>
	isIntegerAtLeast(v, min) ? v : fail(message)

const stringOrFail = (v: unknown, message: string): string =>
	isNonEmptyString(v) ? v : fail(message)

const parseInterval = (interval: unknown): number => {
	if (typeof interval !== 'number' || !Number.isFinite(interval) || interval < 1) {
		return fail('intervalMinutes must be a number >= 1')
	}
	return interval
}

const parseHorizon = (h: unknown, i: number): HorizonSpec => {
	const horizon = objectOrFail(h, `horizons[${i}] must be an object`)
	const days = integerOrFail(horizon.days, 1, `horizons[${i}].days must be an integer >= 1`)
	const everyNCycles = integerOrFail(horizon.everyNCycles, 1, `horizons[${i}].everyNCycles must be an integer >= 1`)
	return { days, everyNCycles }
}

const parseHorizons = (raw: unknown): HorizonSpec[] => {
	const horizons = nonEmptyArrayOrFail(raw, 'horizons must be a non-empty array').map(parseHorizon)
	const dupDays = horizons.map(h => h.days).filter((d, i, a) => a.indexOf(d) !== i)
	if (dupDays.length > 0) {
		fail(`duplicate horizon days: ${dupDays.join(', ')}`)
	}
	return horizons
}

const parseCorridor = (c: unknown, i: number): CorridorSpec => {
	const corridor = objectOrFail(c, `corridors[${i}] must be an object`)
	const from = stringOrFail(corridor.from, `corridors[${i}].from must be a non-empty string`)
	const to = stringOrFail(corridor.to, `corridors[${i}].to must be a non-empty string`)
	if (from === to) {
		fail(`corridors[${i}] has the same origin and destination`)
	}
	const hours = corridor.hours
	if (typeof hours !== 'number' || hours <= 0) {
		return fail(`corridors[${i}].hours must be a positive number`)
	}
	return { from, to, hours }
}

const parseCorridors = (raw: unknown): CorridorSpec[] => {
	const corridors = nonEmptyArrayOrFail(raw, 'corridors must be a non-empty array').map(parseCorridor)
	const seenCorridor = new Set<string>()
	for (const c of corridors) {
		const key = `${c.from}|${c.to}`
		if (seenCorridor.has(key)) {
			fail(`duplicate corridor ${c.from} -> ${c.to}`)
		}
		seenCorridor.add(key)
	}
	return corridors
}

const isBucketHour = (hour: unknown): hour is string =>
	typeof hour === 'string' && BUCKET_HOURS.includes(hour)

const parseWindow = (name: string, value: unknown): string[] | null => {
	if (value === null) {
		return null
	}
	const hours = nonEmptyArrayOrFail(value, `windows.${name} must be null or a non-empty array`)
	for (const hour of hours) {
		if (!isBucketHour(hour)) {
			fail(`windows.${name} contains ${JSON.stringify(hour)}; tagesbestpreis only returns buckets ${BUCKET_HOURS.join(', ')}`)
		}
	}
	return hours as string[]
}

const parseWindows = (raw: unknown): Record<string, string[] | null> => {
	const entries = Object.entries(objectOrFail(raw, 'windows must be an object'))
	const windows: Record<string, string[] | null> = {}
	for (const [name, value] of entries) {
		windows[name] = parseWindow(name, value)
	}
	return windows
}

const isValidProduct = (prod: unknown): prod is string =>
	typeof prod === 'string' && VALID_PRODUCTS.has(prod)

const parseProducts = (raw: unknown, path: string): string[] => {
	const products = nonEmptyArrayOrFail(raw, `${path}.products must be a non-empty array`)
	for (const prod of products) {
		if (!isValidProduct(prod)) {
			fail(`${path}.products contains ${JSON.stringify(prod)}, which DB does not define - it would be accepted and priced as something else`)
		}
	}
	return products as string[]
}

const parseMaxTransfers = (raw: unknown, path: string): number | null => {
	if (raw === null) {
		return null
	}
	return integerOrFail(raw, 0, `${path}.maxTransfers must be null or an integer >= 0`)
}

interface SeriesContext {
	path: string
	windows: Record<string, string[] | null>
	seenSeries: Set<string>
}

const parseSeries = (s: unknown, j: number, { path, windows, seenSeries }: SeriesContext): SeriesSpec => {
	const seriesPath = `${path}.series[${j}]`
	const series = objectOrFail(s, `${seriesPath} must be an object`)
	const key = stringOrFail(series.key, `${seriesPath}.key must be a non-empty string`)
	const window = series.window
	if (typeof window !== 'string' || !(window in windows)) {
		return fail(`${seriesPath}.window is ${JSON.stringify(window)}, which is not defined in windows`)
	}
	const label = stringOrFail(series.label, `${seriesPath}.label must be a non-empty string`)
	if (seenSeries.has(key)) {
		fail(`duplicate series key ${JSON.stringify(key)} - series keys are the filter identity and must be unique`)
	}
	seenSeries.add(key)
	return { key, window, label }
}

const parseProfile = (
	p: unknown,
	i: number,
	windows: Record<string, string[] | null>,
	seenSeries: Set<string>,
): ProfileSpec => {
	const path = `profiles[${i}]`
	const profile = objectOrFail(p, `${path} must be an object`)
	const key = stringOrFail(profile.key, `${path}.key must be a non-empty string`)
	const products = parseProducts(profile.products, path)
	const maxTransfers = parseMaxTransfers(profile.maxTransfers, path)
	const series = nonEmptyArrayOrFail(profile.series, `${path}.series must be a non-empty array`)
		.map((s, j) => parseSeries(s, j, { path, windows, seenSeries }))
	return { key, products, maxTransfers, series }
}

const parseProfiles = (raw: unknown, windows: Record<string, string[] | null>): ProfileSpec[] => {
	const seenSeries = new Set<string>()
	return nonEmptyArrayOrFail(raw, 'profiles must be a non-empty array')
		.map((p, i) => parseProfile(p, i, windows, seenSeries))
}

/**
 * Validate a parsed scenarios document. Exported so a test can drive it with
 * bad input without touching the filesystem.
 */
export const validateScenarios = (raw: unknown): Scenarios => {
	const doc = objectOrFail(raw, 'top level must be an object')
	const interval = parseInterval(doc.intervalMinutes)
	const horizons = parseHorizons(doc.horizons)
	const corridors = parseCorridors(doc.corridors)
	const windows = parseWindows(doc.windows)
	const profiles = parseProfiles(doc.profiles, windows)

	return {
		intervalMinutes: Number(process.env.VOLA_INTERVAL_MIN ?? interval),
		horizons, corridors, windows, profiles,
	}
}
