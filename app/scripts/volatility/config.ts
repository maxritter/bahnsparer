// Loads and VALIDATES the experiment definition, and derives the journey list
// from it.
//
// The validation is not ceremony. The DB API accepts an unknown product code or
// traveller type and prices something else rather than rejecting it
// (bahnsparer-db-api.md), so a typo in scenarios.json would produce a run that
// looks healthy and answers a different question. Every code is therefore
// checked against the set DB actually documents, and every cross-reference
// (a series naming a window, two series sharing a key) is checked too.

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Journey, Scenarios, SeriesSpec } from './types.ts'

const HERE = dirname(fileURLToPath(import.meta.url))

export const DATA_DIR = join(homedir(), '.bahnsparer-experiments', 'volatility')
// VOLA_DB points the collector and the dashboard at another database - a smoke
// test must never write into a collection that is running.
export const DB_PATH = process.env.VOLA_DB ?? join(DATA_DIR, 'prices.db')
export const SCENARIOS_PATH = join(HERE, 'scenarios.json')
export const DASHBOARD_PORT = Number(process.env.VOLA_PORT ?? 7654)

/** Product codes DB accepts. An unknown one is priced as something else. */
const VALID_PRODUCTS = new Set([
	'ICE', 'EC_IC', 'IR', 'REGIONAL', 'SBAHN', 'BUS', 'SCHIFF', 'UBAHN', 'TRAM', 'ANRUFPFLICHTIG',
])

/** The six bucket start hours tagesbestpreis returns. Verified live. */
export const BUCKET_HOURS = ['00', '07', '10', '13', '16', '19']

class ConfigError extends Error {}

const fail = (message: string): never => { throw new ConfigError(`scenarios.json: ${message}`) }

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Validate a parsed scenarios document. Exported so a test can drive it with
 * bad input without touching the filesystem.
 */
export const validateScenarios = (raw: unknown): Scenarios => {
	if (!isPlainObject(raw)) fail('top level must be an object')
	const doc = raw as Record<string, unknown>

	const interval = doc.intervalMinutes
	if (typeof interval !== 'number' || !Number.isFinite(interval) || interval < 1) {
		fail('intervalMinutes must be a number >= 1')
	}

	if (!Array.isArray(doc.horizons) || doc.horizons.length === 0) fail('horizons must be a non-empty array')
	const horizons = (doc.horizons as unknown[]).map((h, i) => {
		if (!isPlainObject(h)) return fail(`horizons[${i}] must be an object`)
		const days = h.days, every = h.everyNCycles
		if (typeof days !== 'number' || !Number.isInteger(days) || days < 1) fail(`horizons[${i}].days must be an integer >= 1`)
		if (typeof every !== 'number' || !Number.isInteger(every) || every < 1) fail(`horizons[${i}].everyNCycles must be an integer >= 1`)
		return { days: days as number, everyNCycles: every as number }
	})
	const dupDays = horizons.map(h => h.days).filter((d, i, a) => a.indexOf(d) !== i)
	if (dupDays.length) fail(`duplicate horizon days: ${dupDays.join(', ')}`)

	if (!Array.isArray(doc.corridors) || doc.corridors.length === 0) fail('corridors must be a non-empty array')
	const corridors = (doc.corridors as unknown[]).map((c, i) => {
		if (!isPlainObject(c)) return fail(`corridors[${i}] must be an object`)
		const { from, to, hours } = c
		if (typeof from !== 'string' || !from.trim()) fail(`corridors[${i}].from must be a non-empty string`)
		if (typeof to !== 'string' || !to.trim()) fail(`corridors[${i}].to must be a non-empty string`)
		if (from === to) fail(`corridors[${i}] has the same origin and destination`)
		if (typeof hours !== 'number' || hours <= 0) fail(`corridors[${i}].hours must be a positive number`)
		return { from: from as string, to: to as string, hours: hours as number }
	})
	const seenCorridor = new Set<string>()
	for (const c of corridors) {
		const key = `${c.from}|${c.to}`
		if (seenCorridor.has(key)) fail(`duplicate corridor ${c.from} -> ${c.to}`)
		seenCorridor.add(key)
	}

	if (!isPlainObject(doc.windows)) fail('windows must be an object')
	const windows: Record<string, string[] | null> = {}
	for (const [name, value] of Object.entries(doc.windows as Record<string, unknown>)) {
		if (value === null) { windows[name] = null; continue }
		if (!Array.isArray(value) || value.length === 0) fail(`windows.${name} must be null or a non-empty array`)
		for (const hour of value as unknown[]) {
			if (typeof hour !== 'string' || !BUCKET_HOURS.includes(hour)) {
				fail(`windows.${name} contains ${JSON.stringify(hour)}; tagesbestpreis only returns buckets ${BUCKET_HOURS.join(', ')}`)
			}
		}
		windows[name] = value as string[]
	}

	if (!Array.isArray(doc.profiles) || doc.profiles.length === 0) fail('profiles must be a non-empty array')
	const seenSeries = new Set<string>()
	const profiles = (doc.profiles as unknown[]).map((p, i) => {
		if (!isPlainObject(p)) return fail(`profiles[${i}] must be an object`)
		const { key, products, maxTransfers, series } = p
		if (typeof key !== 'string' || !key.trim()) fail(`profiles[${i}].key must be a non-empty string`)
		if (!Array.isArray(products) || products.length === 0) fail(`profiles[${i}].products must be a non-empty array`)
		for (const prod of products as unknown[]) {
			if (typeof prod !== 'string' || !VALID_PRODUCTS.has(prod)) {
				fail(`profiles[${i}].products contains ${JSON.stringify(prod)}, which DB does not define - it would be accepted and priced as something else`)
			}
		}
		if (maxTransfers !== null && (typeof maxTransfers !== 'number' || !Number.isInteger(maxTransfers) || maxTransfers < 0)) {
			fail(`profiles[${i}].maxTransfers must be null or an integer >= 0`)
		}
		if (!Array.isArray(series) || series.length === 0) fail(`profiles[${i}].series must be a non-empty array`)
		const parsedSeries = (series as unknown[]).map((s, j) => {
			if (!isPlainObject(s)) return fail(`profiles[${i}].series[${j}] must be an object`)
			const { key: sKey, window, label } = s
			if (typeof sKey !== 'string' || !sKey.trim()) fail(`profiles[${i}].series[${j}].key must be a non-empty string`)
			if (typeof window !== 'string' || !(window in windows)) {
				fail(`profiles[${i}].series[${j}].window is ${JSON.stringify(window)}, which is not defined in windows`)
			}
			if (typeof label !== 'string' || !label.trim()) fail(`profiles[${i}].series[${j}].label must be a non-empty string`)
			if (seenSeries.has(sKey as string)) fail(`duplicate series key ${JSON.stringify(sKey)} - series keys are the filter identity and must be unique`)
			seenSeries.add(sKey as string)
			return { key: sKey as string, window: window as string, label: label as string } satisfies SeriesSpec
		})
		return {
			key: key as string, products: products as string[],
			maxTransfers: (maxTransfers ?? null) as number | null, series: parsedSeries,
		}
	})

	return {
		intervalMinutes: Number(process.env.VOLA_INTERVAL_MIN ?? interval),
		horizons, corridors, windows, profiles,
	}
}

/** Load and validate scenarios.json. Throws with a precise message on bad input. */
export const loadScenarios = (path: string = SCENARIOS_PATH): Scenarios => {
	let text: string
	try { text = readFileSync(path, 'utf8') } catch (e) {
		throw new ConfigError(`cannot read ${path}: ${(e as Error).message}`)
	}
	let parsed: unknown
	try { parsed = JSON.parse(text) } catch (e) {
		throw new ConfigError(`${path} is not valid JSON: ${(e as Error).message}`)
	}
	return validateScenarios(parsed)
}

/** Every stored series, in file order, for display and lookup. */
export const seriesList = (s: Scenarios): SeriesSpec[] => s.profiles.flatMap(p => p.series)

/** ISO travel date for an anchor plus a horizon, in UTC. */
export const travelDate = (anchorIso: string, horizonDays: number): string => {
	const d = new Date(`${anchorIso}T00:00:00Z`)
	d.setUTCDate(d.getUTCDate() + horizonDays)
	return d.toISOString().slice(0, 10)
}

/** Whole days from `today` to `travelDay`, both ISO dates, in UTC. */
export const daysUntil = (travelDay: string, today: string): number =>
	Math.round((Date.parse(`${travelDay}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)

/**
 * Journeys due on a given cycle: every corridor crossed with the horizons whose
 * turn it is, skipping travel dates that have passed.
 *
 * `cycle` counts from 0. A horizon with everyNCycles = 4 is sampled on cycles
 * 0, 4, 8 ... which is what keeps the request budget flat as corridors are
 * added: short notice stays every cycle because that is where the price moves.
 */
export const journeysDueOnCycle = (s: Scenarios, anchorIso: string, today: string, cycle: number): Journey[] => {
	const due = s.horizons.filter(h => cycle % h.everyNCycles === 0)
	const out: Journey[] = []
	for (const h of due) {
		const day = travelDate(anchorIso, h.days)
		if (day <= today) continue
		for (const c of s.corridors) out.push({ from: c.from, to: c.to, day, horizon: h.days })
	}
	return out
}

/** Requests a cycle costs, and the worst case, for reporting the budget up front. */
export const budget = (s: Scenarios): { average: number; peak: number } => {
	const perJourney = s.profiles.length
	const corridors = s.corridors.length
	const average = s.horizons.reduce((sum, h) => sum + corridors * perJourney / h.everyNCycles, 0)
	const peak = corridors * perJourney * s.horizons.length
	return { average: Math.round(average), peak }
}
