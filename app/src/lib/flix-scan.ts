// Pricing a window of days at Flix, and what gets kept afterwards.
//
// Shaped after the DB scan in `calendar.ts` on purpose - same pool, same
// cached-day skip, same progress callback - so the two run side by side without
// one starving the other. They do NOT share a budget: Flix is a different host
// with its own bucket, measured 2026-08-09 at ten rapid searches with no 429.
//
// What is stored per day is a SUMMARY, never the itinerary list, for the reason
// `history.ts` gives about the DB cache: one real Flix day is 138 KB on the
// wire, and a month of those would not belong in localStorage.
//
// The three absences are kept apart here exactly as the DB grid keeps them:
//
//   day missing from `days`      the scan has not reached it yet
//   day present, price null      scanned, and Flix sells no train that day
//   day present, price a number  a real fare
//
// Collapsing the middle case into the first is the standing bug in this area:
// "no FlixTrain that day" is an answer, and rendering it as "still loading"
// makes a finished scan look broken.

import { runPool } from './throttle.js'
import type { FlixApi, FlixParty, FlixTrip } from './flix-api.js'
import type { FlixCorridor } from './flix-route.js'

/** The cheapest bookable train Flix sold on one day. */
export interface FlixDaySummary {
	/** null means the day was checked and Flix had no train. */
	price: number | null
	departure: string | null
	arrival: string | null
	durationMs: number | null
	changes: number | null
	/** Who actually runs it - not always FlixTrain. Empty when price is null. */
	operators: string[]
	departureStation: string | null
	arrivalStation: string | null
}

/** A day that was checked and had nothing, spelled out rather than implied. */
export const emptyFlixDay = (): FlixDaySummary => ({
	price: null,
	departure: null,
	arrival: null,
	durationMs: null,
	changes: null,
	operators: [],
	departureStation: null,
	arrivalStation: null,
})

/**
 * The cheapest trip of a day, reduced to what a grid cell and a comparison
 * need. Ties break on the shorter journey - at equal money, time is the only
 * axis left.
 */
export const summariseFlixDay = (trips: FlixTrip[]): FlixDaySummary => {
	let best: FlixTrip | null = null
	for (const trip of trips) {
		if (best === null) { best = trip; continue }
		if (trip.price < best.price) { best = trip; continue }
		if (trip.price === best.price && trip.durationMs < best.durationMs) {
			best = trip
		}
	}
	if (best === null) {
		return emptyFlixDay()
	}
	return {
		price: best.price,
		departure: best.departure,
		arrival: best.arrival,
		durationMs: best.durationMs,
		changes: best.changes,
		operators: best.operators,
		departureStation: best.departureStation,
		arrivalStation: best.arrivalStation,
	}
}

export interface FlixScanOptions {
	party: FlixParty
	concurrency?: number
	spacingMs?: number
	/** Days already known, keyed by ISO day, which cost no request. */
	cached?: Record<string, FlixDaySummary>
	onDay?: (isoDay: string, summary: FlixDaySummary) => void
	onProgress?: (done: number, total: number) => void
	signal?: { aborted: boolean }
}

export interface FlixScanResult {
	days: Record<string, FlixDaySummary>
	/** How many requests this actually cost, for the budget assertions. */
	requested: number
	errors: unknown[]
}

/**
 * Prices each day in `days` at Flix, skipping any already in `cached`.
 *
 * One request per day, because one Flix search covers a whole day - so this
 * costs exactly `days.length` minus the cache hits, and nothing else. A day
 * whose request fails is left OUT of the result rather than recorded as empty:
 * a failure is "unknown", and writing it down as "no train" would cache a lie.
 */
export const scanFlixDays = async (
	api: FlixApi,
	corridor: FlixCorridor,
	days: string[],
	{ party, concurrency = 2, spacingMs = 300, cached, onDay, onProgress, signal }: FlixScanOptions,
): Promise<FlixScanResult> => {
	const result: Record<string, FlixDaySummary> = {}
	const pending: string[] = []

	for (const isoDay of days) {
		const hit = cached?.[isoDay]
		if (hit) {
			result[isoDay] = hit
			onDay?.(isoDay, hit)
			continue
		}
		pending.push(isoDay)
	}

	let done = 0
	const outcomes = await runPool<void>(
		pending.map(isoDay => async () => {
			if (signal?.aborted) {
				return
			}
			const day = await api.trainDay(corridor.from.id, corridor.to.id, isoDay, party)
			const summary = summariseFlixDay(day.trips)
			result[isoDay] = summary
			onDay?.(isoDay, summary)
			done++
			onProgress?.(done, pending.length)
		}),
		{ concurrency, spacingMs },
	)

	const errors: unknown[] = []
	for (const outcome of outcomes) {
		if (!outcome.ok) {
			errors.push(outcome.error)
		}
	}
	return { days: result, requested: pending.length - errors.length, errors }
}
