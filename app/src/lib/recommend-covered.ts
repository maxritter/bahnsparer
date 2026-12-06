// Deutschlandticket-covered 0-EUR rows in the day recommendation (`recommend.ts`).
// Runner-safe like it: no `Intl`, no `URL`, no DOM.

import type { Connection } from './types.js'

/**
 * Most a Deutschlandticket-covered 0-EUR connection may be slower than the
 * fastest paid one and still stand among the paid trains (Entwurf E6,
 * 2026-09-07).
 *
 * With the ticket switched on a regional chain at 0 EUR is always the day's
 * cheapest fare, and against 0 EUR no surcharge is ever "affordable" - so
 * Muenchen -> Berlin opened on a 6 h 40 regional chain above every ICE, and a
 * traveller who had meant "price the ICE without the regional legs" read the
 * list as broken. An hour is the swap the sentence below can still defend;
 * beyond it the paid trains carry the recommendation and the covered rows
 * follow as their own group.
 */
export const MAX_COVERED_EXTRA_MS = 60 * 60_000

export const coveredAtNoCost = (connection: Connection): boolean =>
	connection.deutschlandTicketCovered === true && connection.price === 0

/**
 * Whether this covered 0-EUR connection is too slow to stand among the paid
 * ones. False without a complete paid connection to measure against, so a
 * Deutschlandticket-only day is untouched.
 */
export const slowCoveredConnection = (connection: Connection, connections: Connection[]): boolean => {
	if (!coveredAtNoCost(connection)) {
		return false
	}
	const paidDurations = connections.filter(isCompletePaid).map(other => other.durationMs)
	if (paidDurations.length === 0) {
		return false
	}
	return connection.durationMs > Math.min(...paidDurations) + MAX_COVERED_EXTRA_MS
}

const isCompletePaid = (connection: Connection): boolean =>
	typeof connection.price === 'number' && connection.price > 0 && !connection.hasPartialPrice
