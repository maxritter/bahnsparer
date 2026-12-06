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
import { ConfigError, validateScenarios } from './config-validation.ts'
import type { Journey, Scenarios, SeriesSpec } from './types.ts'

export { BUCKET_HOURS, validateScenarios } from './config-validation.ts'

const HERE = dirname(fileURLToPath(import.meta.url))

export const DATA_DIR = join(homedir(), '.bahnsparer-experiments', 'volatility')
// VOLA_DB points the collector and the dashboard at another database - a smoke
// test must never write into a collection that is running.
export const DB_PATH = process.env.VOLA_DB ?? join(DATA_DIR, 'prices.db')
export const SCENARIOS_PATH = join(HERE, 'scenarios.json')
export const DASHBOARD_PORT = Number(process.env.VOLA_PORT ?? 7654)

/** Load and validate scenarios.json. Throws with a precise message on bad input. */
export const loadScenarios = (path: string = SCENARIOS_PATH): Scenarios => {
	let text: string
	try {
		text = readFileSync(path, 'utf8')
	} catch (e) {
		throw new ConfigError(`cannot read ${path}: ${(e as Error).message}`)
	}
	let parsed: unknown
	try {
		parsed = JSON.parse(text)
	} catch (e) {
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
		if (day <= today) {
			continue
		}
		for (const c of s.corridors) {
			out.push({ from: c.from, to: c.to, day, horizon: h.days })
		}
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
