// What a watch has actually seen, per day and over time.
//
// This is the store two features rest on: Preise renders the fares the
// background run found as a real connection table, and the price history is
// tappable - a point has to know which day and which train it came from. The
// 60-point rollup of window lows this replaced could answer neither, because a
// window low is a number with no journey behind it.
//
// Runs inside the Background Runner, so: no Intl, no URL, no DOM, nothing at
// module scope that touches them.

import type { DayBest } from './filters.js'
import type { Connection, DayObservation, PricePoint, WatchConnection } from './types.js'

/**
 * How many observations one day keeps.
 *
 * A day is only re-priced when the rotating cursor reaches it, and only a price
 * MOVE is stored, so 24 is a long life for one travel day rather than a day's
 * worth of runs. Past it the oldest goes.
 */
export const MAX_POINTS_PER_DAY = 24

/**
 * How many observations one watch keeps across all its days.
 *
 * The per-day cap alone is not a ceiling: a 28-day watch could hold 672 points,
 * which measures 146 KB of JSON. This one is the ceiling, at 87 KB per watch
 * (223 bytes a point, measured on a realistic fill rather than estimated).
 *
 * A day's NEWEST point is never dropped to satisfy it, because that is the fare
 * the results table shows and the link it books.
 */
export const MAX_OBSERVATION_POINTS = 400

/** At most three lines: past that the card has no room and the label is noise. */
const MAX_LINES = 3

/**
 * Drops days no longer watched, so the per-day maps do not grow without bound.
 *
 * One rule for every map a watch keeps by day - known prices, notified prices,
 * notified rises and observations. A second copy of it would drift, and a map
 * that kept days the run no longer checks would quietly outlive the watch.
 */
export const pruneStaleDays = <T>(byDay: Record<string, T>, validDays: Set<string>): Record<string, T> => {
	const kept: Record<string, T> = {}
	for (const [isoDay, value] of Object.entries(byDay)) {
		if (validDays.has(isoDay)) {
			kept[isoDay] = value
		}
	}
	return kept
}

/**
 * The storable half of the connection a fare belongs to.
 *
 * Null when the day was answered from an interval headline: there is no
 * journey behind such a price, and inventing one is how a booking link lands on
 * a train that was never offered.
 */
export const watchConnectionFromConnection = (
	connection: Connection,
	occupancy: number | null = null,
	disruption: WatchConnection['disruption'] = null,
): WatchConnection => {
	return {
		departure: connection.departure,
		arrival: connection.arrival,
		durationMs: connection.durationMs,
		changes: connection.changes,
		// A walking section is not a train and its "line" is the word Fussweg.
		lines: connection.legs
			.filter(leg => leg.product !== 'WALK')
			.map(leg => leg.line)
			.slice(0, MAX_LINES),
		// DB's own "no forecast" is 0. Collapsed into null so a reader has one
		// absence value and cannot render a level nobody measured.
		occupancy: occupancy === null || occupancy === 0 ? null : occupancy,
		disruption,
	}
}

export const watchConnection = (best: DayBest): WatchConnection | null => {
	const connection = best.connection
	return connection
		? watchConnectionFromConnection(connection, best.occupancy, best.disruption)
		: null
}

/** Total points across every day of one watch. */
const countPoints = (observations: Record<string, DayObservation[]>): number => {
	return Object.values(observations).reduce((total, points) => total + points.length, 0)
}

/**
 * Trims a watch back under the global cap, oldest first.
 *
 * Each day's newest point is excluded from the candidates outright: it is the
 * fare the results table renders and the link it books, so a watch with many
 * days would otherwise lose its current answer for the days it happens to have
 * checked least recently.
 */
const capTotal = (observations: Record<string, DayObservation[]>): Record<string, DayObservation[]> => {
	const over = countPoints(observations) - MAX_OBSERVATION_POINTS
	if (over <= 0) {
		return observations
	}

	const droppable = Object.values(observations)
		.flatMap(points => points.slice(0, -1))
		.sort((a, b) => a.at - b.at)
	const doomed = new Set(droppable.slice(0, over))

	return Object.fromEntries(
		Object.entries(observations).map(([isoDay, points]) => [isoDay, points.filter(point => !doomed.has(point))]),
	)
}

/**
 * Records one observation for one day.
 *
 * A point is appended only when the price MOVED, which makes the series a
 * lossless step function: "still 39.99" is already stated by the point that
 * said 39.99, and storing one point per run per day would be 576 points a day
 * per watch. Deliberately not thinned by time the way the old rollup was - a
 * real move ten minutes after the last one is precisely the data point the
 * history exists for.
 */
export const appendObservation = (
	observations: Record<string, DayObservation[]>,
	isoDay: string,
	point: DayObservation,
): Record<string, DayObservation[]> => {
	const existing = observations[isoDay] ?? []
	const last = existing.at(-1)

	if (last?.price === point.price) {
		// Same price, so no new point - but the LATEST point of a day is what the
		// results table renders and books from, so it adopts the connection just
		// found. `at` stays where the price first appeared, which is where the
		// step starts.
		if (point.connection === null && point.provider === undefined && last.provider === undefined) {
			return observations
		}
		return {
			...observations,
			[isoDay]: [...existing.slice(0, -1), {
				...last,
				...(point.connection ? { connection: point.connection } : {}),
				provider: point.provider,
			}],
		}
	}

	const grown = existing.concat(point)
	return capTotal({
		...observations,
		[isoDay]: grown.length > MAX_POINTS_PER_DAY ? grown.slice(grown.length - MAX_POINTS_PER_DAY) : grown,
	})
}

/** The most recent observation of one day, or null when it has never been priced. */
export const latestObservation = (
	observations: Record<string, DayObservation[]> | undefined,
	isoDay: string,
): DayObservation | null => {
	const points = observations?.[isoDay]
	return points && points.length > 0 ? points.at(-1) ?? null : null
}

/** The most recent observation of a day at or before `at`, or null. */
const observationAt = (points: DayObservation[], at: number): DayObservation | null => {
	let found: DayObservation | null = null
	for (const point of points) {
		if (point.at > at) {
			break
		}
		found = point
	}
	return found
}

/**
 * One point of the watch's own price line.
 *
 * Carries the day and the connection that produced the low, because tapping a
 * point has to open the fare behind it - a bare price cannot say which of
 * twenty-eight days it belonged to.
 */
export interface WindowLowPoint extends PricePoint {
	isoDay: string
	connection: WatchConnection | null
}

interface DayLow {
	isoDay: string
	point: DayObservation
}

/** The cheapest latest-known fare over the watched days at one instant. */
const lowAt = (observations: Record<string, DayObservation[]>, watched: string[], at: number): DayLow | null => {
	let low: DayLow | null = null
	for (const isoDay of watched) {
		const point = observationAt(observations[isoDay] ?? [], at)
		if (point && (low === null || point.price < low.point.price)) {
			low = { isoDay, point }
		}
	}
	return low
}

/**
 * The cheapest fare across the whole watched window, as it moved over time.
 *
 * At each instant the low is the minimum over every watched day of that day's
 * most recent observation AT OR BEFORE that instant - not the cheapest ever
 * seen, because a day that has since gone up must stop owning the low. A point
 * is emitted only where the low actually changes, so the series stays a step
 * function rather than one point per check.
 *
 * Ties go to the earlier travel day, which is the one a traveller reads first.
 */
export const windowLowSeries = (
	observations: Record<string, DayObservation[]> | undefined,
	days: string[],
): WindowLowPoint[] => {
	if (!observations) {
		return []
	}
	// Only days the watch still covers: a day it has dropped is not part of
	// today's answer, however cheap it once was.
	const watched = days.filter(isoDay => (observations[isoDay]?.length ?? 0) > 0).sort((a, b) => a.localeCompare(b))
	const instants = watched
		.flatMap(isoDay => (observations[isoDay] ?? []).map(point => point.at))
		.sort((a, b) => a - b)

	const series: WindowLowPoint[] = []
	let previous: number | null = null
	for (const at of instants) {
		const low = lowAt(observations, watched, at)
		if (!low || low.point.price === previous) {
			continue
		}
		previous = low.point.price
		series.push({ at, price: low.point.price, isoDay: low.isoDay, connection: low.point.connection })
	}
	return series
}
