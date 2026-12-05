// Selective booking context from one fixed travel day's own evidence.

import { CACHE_MINUTES } from './history.js'
import type { Watch } from './types.js'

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
	if (watch.repeat || watch.dates?.length !== 1 || watch.dates[0] !== isoDay) return null
	const verifiedFrom = watch.firstClassVerifiedFrom?.[isoDay]
	const points = (watch.observations?.[isoDay] ?? []).filter(point => !watch.options.firstClass ||
		(typeof verifiedFrom === 'number' && point.at >= verifiedFrom))
	const observations = points.length
	const lastSeenAt = watch.lastSeenAt?.[isoDay]

	if (observations === 0 || typeof lastSeenAt !== 'number' || !Number.isFinite(lastSeenAt)) {
		return null
	}
	if (nowMs - lastSeenAt > CACHE_MINUTES * 60_000) {
		return null
	}
	if (observations < 2) return null

	const current = points[points.length - 1].price
	const previous = points[points.length - 2].price
	let low = current
	for (const point of points) if (point.price < low) low = point.price

	if (current === low) {
		const seenBefore = points.slice(0, -1).some(point => point.price === current)
		return seenBefore && previous > current
			? { kind: 'returned-low', current, low, previous, observations, lastSeenAt }
			: null
	}
	// The row already prints the move from `previous` to `current`. If that
	// previous value IS the low, repeating the same comparison under an
	// Autopilot label adds no information.
	if (previous === low) return null
	if (low <= 0 || current < low * SIGNIFICANT_PRICE_GAP_RATIO) return null
	return {
		kind: 'above-prior-low',
		current,
		low,
		difference: current - low,
		observations,
		lastSeenAt,
	}
}
