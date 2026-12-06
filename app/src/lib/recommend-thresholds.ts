// Thresholds and orderings shared by the day recommendation (`recommend.ts`)
// and the existing-ticket recommendation (`recommend-existing-ticket.ts`).
// Runner-safe like both: no `Intl`, no `URL`, no DOM.

import type { ScoreLookup } from './filters.js'
import type { Connection } from './types.js'

/**
 * Least time saved that is worth paying for at all.
 *
 * Under half an hour the difference is inside the noise a single delay creates,
 * so charging for it would be selling the traveller a promise the railway does
 * not make.
 */
export const MIN_SAVED_MS = 30 * 60_000

/**
 * Least difference in Zuverlaessigkeit that may move a recommendation.
 *
 * Ten points remains deliberately wider than the model's held-out uncertainty:
 * the n-weighted mean absolute error is 1.21 points and the largest populated
 * band gap is 2.6 (`docs/reliability-score.md`). A recommendation changes which
 * train the traveller may buy, so a five-point difference still does not carry
 * enough safety margin for that stronger action.
 */
export const MIN_SCORE_GAP = 10

/** How many points more reliable the candidate is, or null when either is unscoreable. */
export const scoreGap = (
	candidate: Connection, cheapest: Connection, scoreOf?: ScoreLookup,
): number | null => {
	if (!scoreOf) {
		return null
	}
	const mine = scoreOf(candidate)
	const theirs = scoreOf(cheapest)
	if (mine === null || theirs === null) {
		return null
	}
	return mine - theirs
}

/**
 * Orders by fewest changes, then shortest; `tieBreak` settles what remains.
 * Negative when `left` comes first.
 */
export const compareJourneys = <T extends Connection>(
	left: T, right: T, tieBreak: (connection: T) => number,
): number =>
	(left.changes - right.changes)
	|| (left.durationMs - right.durationMs)
	|| (tieBreak(left) - tieBreak(right))
