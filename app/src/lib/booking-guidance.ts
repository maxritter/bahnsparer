// Selective booking context from one fixed travel day's own evidence.

import { CACHE_MINUTES } from './history.js'
import type { DayObservation, Watch } from './types.js'

/**
 * The same relative move used for sold-out/rise alerts.
 *
 * Relative rather than euros because one DB fare bucket is substantial on a
 * 19.99 fare and noise on a 159.99 fare. Keeping one threshold also prevents
 * notifications and the in-app reading from disagreeing about which gap is
 * worth attention.
 */
export const SIGNIFICANT_PRICE_GAP_RATIO = 1.2

export type BookingGuidance =
	| {
		kind: 'returned-low'
		current: number
		low: number
		previous: number
		observations: number
		lastSeenAt: number
	}
	| {
		kind: 'above-prior-low'
		current: number
		low: number
		difference: number
		observations: number
		lastSeenAt: number
	}

/** Guidance speaks only for a watch of exactly this one fixed travel day. */
const watchesOnlyDay = (watch: Watch, isoDay: string): boolean =>
	!watch.repeat && watch.dates?.length === 1 && watch.dates[0] === isoDay

/** The day's observations; in first class only those made after the class was verified. */
const trustedPoints = (watch: Watch, isoDay: string): DayObservation[] => {
	const verifiedFrom = watch.firstClassVerifiedFrom?.[isoDay]
	return (watch.observations?.[isoDay] ?? []).filter(point => !watch.options.firstClass ||
		(typeof verifiedFrom === 'number' && point.at >= verifiedFrom))
}

/** When the day was last seen, if that result is still within the cache window. */
const freshLastSeenAt = (watch: Watch, isoDay: string, nowMs: number): number | null => {
	const lastSeenAt = watch.lastSeenAt?.[isoDay]
	if (typeof lastSeenAt !== 'number' || !Number.isFinite(lastSeenAt)) {
		return null
	}
	return nowMs - lastSeenAt > CACHE_MINUTES * 60_000 ? null : lastSeenAt
}

const lowestPrice = (points: DayObservation[], start: number): number => {
	let low = start
	for (const point of points) {
		if (point.price < low) {
			low = point.price
		}
	}
	return low
}

/** The current price is the low again after a dearer one, and it was seen before. */
const returnedLow = (
	points: DayObservation[], current: number, previous: number, lastSeenAt: number,
): BookingGuidance | null => {
	const seenBefore = points.slice(0, -1).some(point => point.price === current)
	return seenBefore && previous > current
		? { kind: 'returned-low', current, low: current, previous, observations: points.length, lastSeenAt }
		: null
}

/**
 * Return only history context that adds something to the price row itself.
 *
 * A first new low is already stated by the price delta. One price state, a
 * small wobble, a stale result and a multi-day watch all return null rather
 * than filling every row with an obvious or non-actionable banner.
 */
export const bookingGuidance = (
	watch: Watch, isoDay: string, nowMs: number,
): BookingGuidance | null => {
	if (!watchesOnlyDay(watch, isoDay)) {
		return null
	}
	const points = trustedPoints(watch, isoDay)
	const lastSeenAt = freshLastSeenAt(watch, isoDay, nowMs)
	const latest = points.at(-1)
	const before = points.at(-2)
	if (lastSeenAt === null || latest === undefined || before === undefined) {
		return null
	}

	const current = latest.price
	const previous = before.price
	const low = lowestPrice(points, current)

	if (current === low) {
		return returnedLow(points, current, previous, lastSeenAt)
	}
	// The row already prints the move from `previous` to `current`. If that
	// previous value IS the low, repeating the same comparison under an
	// Autopilot label adds no information.
	if (previous === low || low <= 0 || current < low * SIGNIFICANT_PRICE_GAP_RATIO) {
		return null
	}
	return {
		kind: 'above-prior-low',
		current,
		low,
		difference: current - low,
		observations: points.length,
		lastSeenAt,
	}
}
