import { formatDurationShort, formatEuro, type ScoreLookup } from './filters.js'
import type { Connection } from './types.js'

/**
 * Which connection a day should open on.
 *
 * The grid answers "what does this day cost", so the cheapest fare is the right
 * headline there. The list underneath answers a different question - "which
 * train do I take" - and the cheapest is regularly the wrong answer to that one.
 *
 * Measured 2026-08-10 against live `tagesbestpreis` responses: 16 days over
 * Berlin-Muenchen, Koeln-Hamburg, Frankfurt-Berlin and Muenchen-Hamburg, 523
 * connections. The rule swaps on 5 of the 16 days, and FOUR of those five cost
 * the traveller nothing at all - same fare, fewer changes or up to two hours
 * less on the train, because DB prices a whole time band at one figure. The
 * fifth costs 2,00 EUR for a direct train 2:42 h faster. The one day it
 * DECLINED to swap is what calibrates the ceiling below: the direct alternative
 * there was 49,99 against 21,99, a 127% surcharge nobody should be nudged into
 * by a fare app.
 *
 * Deliberately a SWAP, not a score. A weighted sum over price, duration and
 * changes needs three constants nobody can defend, silently reorders the whole
 * list, and produces no sentence to show the traveller. This produces one
 * sentence naming exactly what was traded, and every threshold it uses appears
 * in that sentence - so a rule the traveller disagrees with is a rule they can
 * see and overrule with one tap.
 *
 * Runs in the Background Runner's engine too, so: no `Intl`, no `URL`, no DOM
 * (`bahnsparer-android.md`).
 */

/**
 * Most a better journey may cost over the day's cheapest fare.
 *
 * Both halves bind, and each stops what the other lets through. A tenth of a
 * 20 EUR fare is 2 EUR, which is the right order for a cheap ticket; a tenth of
 * a 200 EUR fare is 20 EUR, which is not a rounding error to anybody. The flat
 * ceiling caps the expensive end, the ratio caps the cheap end.
 */
const MAX_SURCHARGE_RATIO = 0.1
const MAX_SURCHARGE_EUR = 5

/**
 * Least time saved that is worth paying for at all.
 *
 * Under half an hour the difference is inside the noise a single delay creates,
 * so charging for it would be selling the traveller a promise the railway does
 * not make.
 */
const MIN_SAVED_MS = 30 * 60_000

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

export interface Recommendation {
	/** The connection the day should open on. */
	connection: Connection
	/** The cheapest fare of the day - the figure the grid printed. */
	cheapest: Connection
	/**
	 * What the swap costs and buys, or null when there was no swap.
	 *
	 * Null is not "no reason available": it means the recommendation IS the
	 * cheapest, and a sentence explaining that would be noise on top of the
	 * "Bestpreis" mark the row already carries.
	 */
	reason: string | null
}

export interface ExistingTicketRecommendation {
	/** The connection to preselect when the fare is already paid. */
	connection: Connection
	/** The shortest connection among those with the fewest changes. */
	baseline: Connection
	/** The one material reliability trade, or null when the baseline wins. */
	reason: string | null
}

const priced = (connections: Connection[]): Connection[] =>
	connections.filter(connection => typeof connection.price === 'number')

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

const coveredAtNoCost = (connection: Connection): boolean =>
	connection.deutschlandTicketCovered === true && connection.price === 0

/**
 * Whether this covered 0-EUR connection is too slow to stand among the paid
 * ones. False without a complete paid connection to measure against, so a
 * Deutschlandticket-only day is untouched.
 */
export const slowCoveredConnection = (connection: Connection, connections: Connection[]): boolean => {
	if (!coveredAtNoCost(connection)) return false
	const fastestPaid = connections.reduce<number | null>((best, other) => (
		typeof other.price === 'number' && other.price > 0 && !other.hasPartialPrice &&
			(best === null || other.durationMs < best)
			? other.durationMs
			: best
	), null)
	return fastestPaid !== null && connection.durationMs > fastestPaid + MAX_COVERED_EXTRA_MS
}

/**
 * The candidates a recommendation may choose between.
 *
 * A fare covering part of the route is not a cheaper fare - the standing rule in
 * this codebase, and the one a recommendation could most easily smuggle past.
 * Partial fares are considered only when DB is selling nothing else at all.
 */
const candidatesOf = (connections: Connection[]): Connection[] => {
	const complete = connections.filter(connection => !connection.hasPartialPrice)
	return complete.length > 0 ? complete : connections
}

/**
 * Lowest fare, first one winning a tie.
 *
 * Deliberately the same rule as `cheapestUnderFilters` in `filters.ts`, which is
 * what put the figure in the grid. If the two drifted apart, the list would mark
 * one row "Bestpreis" while the sentence measured its surcharge against another,
 * and the difference it quotes would not be findable on screen.
 * `tests/unit/recommend.test.ts` pins them together.
 */
const cheapestOf = (candidates: Connection[]): Connection =>
	candidates.reduce((best, current) =>
		((current.price as number) < (best.price as number) ? current : best), candidates[0])

/**
 * Whether this connection is better in a way a traveller would notice.
 *
 * Better on one axis, and NOT worse on the other. Saving a change counts only
 * when it does not cost travel time, and saving time counts only when it does
 * not add a change - swapping half an hour for another platform to stand on is
 * the same trade the traveller was trying to avoid, priced the other way round.
 *
 * The symmetry is what keeps the sentence honest: a recommendation that added a
 * change would say only "45 min kuerzer" and quietly leave out what it cost.
 */
const isBetterJourney = (
	candidate: Connection, cheapest: Connection, scoreOf?: ScoreLookup,
): boolean => {
	const savedMs = cheapest.durationMs - candidate.durationMs
	if (candidate.changes > cheapest.changes) return false

	// Reliability is the third axis, and it binds in both directions. A train
	// that is materially less likely to run as planned is not a better journey
	// however much time it saves - that was the trade the traveller was trying
	// to avoid - and a materially more reliable one at no cost in time or
	// changes is better even when nothing else separates them.
	//
	// Only when BOTH scores exist. Comparing a scored connection against an
	// unscoreable one would let the recommendation drift toward whichever train
	// we happen to hold data for, which is this feature's standing failure mode.
	const gap = scoreGap(candidate, cheapest, scoreOf)
	if (gap !== null && gap <= -MIN_SCORE_GAP) return false
	if (gap !== null && gap >= MIN_SCORE_GAP && savedMs >= 0
		&& candidate.changes <= cheapest.changes) return true

	if (candidate.changes < cheapest.changes && savedMs >= 0) return true
	return savedMs >= MIN_SAVED_MS
}

/** How many points more reliable the candidate is, or null when either is unscoreable. */
const scoreGap = (
	candidate: Connection, cheapest: Connection, scoreOf?: ScoreLookup,
): number | null => {
	if (!scoreOf) return null
	const mine = scoreOf(candidate)
	const theirs = scoreOf(cheapest)
	if (mine === null || theirs === null) return null
	return mine - theirs
}

const affordable = (candidate: Connection, cheapest: Connection): boolean => {
	const surcharge = (candidate.price as number) - (cheapest.price as number)
	if (surcharge <= 0) return true
	return surcharge <= (cheapest.price as number) * MAX_SURCHARGE_RATIO && surcharge <= MAX_SURCHARGE_EUR
}

/** Fewest changes, then shortest, then cheapest - in that order, deliberately. */
const bestOf = (candidates: Connection[]): Connection =>
	candidates.reduce((best, current) => {
		if (current.changes !== best.changes) return current.changes < best.changes ? current : best
		if (current.durationMs !== best.durationMs) return current.durationMs < best.durationMs ? current : best
		return (current.price as number) < (best.price as number) ? current : best
	}, candidates[0])

const changeClause = (candidate: Connection, cheapest: Connection): string | null => {
	const saved = cheapest.changes - candidate.changes
	if (saved <= 0) return null
	if (candidate.changes === 0) return 'ohne Umstieg'
	return `${saved} ${saved === 1 ? 'Umstieg' : 'Umstiege'} weniger`
}

const timeClause = (candidate: Connection, cheapest: Connection): string | null => {
	const savedMs = cheapest.durationMs - candidate.durationMs
	if (savedMs < MIN_SAVED_MS) return null
	return `${formatDurationShort(savedMs)} k\u00fcrzer`
}

/**
 * One sentence naming what the swap cost and what it bought.
 *
 * Both figures, no adjectives: the traveller decides whether the trade is worth
 * it, and can only do that if the sentence hands them the two numbers rather
 * than a verdict about them.
 */
const scoreClause = (
	candidate: Connection, cheapest: Connection, scoreOf?: ScoreLookup,
): string | null => {
	const gap = scoreGap(candidate, cheapest, scoreOf)
	if (gap === null || gap < MIN_SCORE_GAP) return null
	return `${Math.round(gap)} Punkte zuverl\u00e4ssiger`
}

const reasonFor = (
	candidate: Connection, cheapest: Connection, scoreOf?: ScoreLookup,
): string | null => {
	const gains = [
		changeClause(candidate, cheapest),
		timeClause(candidate, cheapest),
		scoreClause(candidate, cheapest, scoreOf),
	]
		.filter((clause): clause is string => clause !== null)
		.join(' und ')
	// Nothing bought is not a swap worth a sentence - and not a swap at all.
	if (gains === '') return null
	const surcharge = (candidate.price as number) - (cheapest.price as number)
	// Under a cent apart is the same fare, and "0,00 EUR mehr" reads as a bug.
	const cost = surcharge < 0.01
		? 'Gleicher Preis'
		// Against a covered row the surcharge IS the ticket, and the sentence
		// names what the traveller would otherwise ride on.
		: coveredAtNoCost(cheapest)
			? `${formatEuro(surcharge)} \u20ac mehr als mit deinem Deutschlandticket`
			: `${formatEuro(surcharge)} \u20ac mehr`
	return `${cost}, daf\u00fcr ${gains}.`
}

/**
 * The connection to open a day on, and why.
 *
 * `connections` are the day's connections AFTER the traveller's own filters: a
 * recommendation may never reach for a train the filters hide.
 */
export const recommendConnection = (
	connections: Connection[], scoreOf?: ScoreLookup,
): Recommendation | null => {
	const candidates = candidatesOf(priced(connections))
	if (candidates.length === 0) return null

	const cheapest = cheapestOf(candidates)
	// The day's true cheapest stays the figure the sentence compares against;
	// only the CHOICE moves on to the paid trains when that cheapest is a
	// covered row too slow to lead (`MAX_COVERED_EXTRA_MS`).
	const eligible = candidates.filter(candidate => !slowCoveredConnection(candidate, candidates))
	const base = eligible.includes(cheapest) ? cheapest : cheapestOf(eligible)
	const qualifying = eligible.filter(candidate =>
		candidate !== base && affordable(candidate, base)
		&& isBetterJourney(candidate, base, scoreOf))
	const winner = qualifying.length === 0 ? base : bestOf(qualifying)
	if (winner === cheapest) return { connection: cheapest, cheapest, reason: null }

	const reason = reasonFor(winner, cheapest, scoreOf)
	// A paid train that buys nothing over the covered row is no recommendation.
	if (reason === null) return { connection: cheapest, cheapest, reason: null }
	return { connection: winner, cheapest, reason }
}

/**
 * Choose a train for an existing flexible ticket without letting a displayed
 * fare influence the answer.
 *
 * Start with the simplest, fastest connection. A materially more reliable one
 * may replace it only when it adds no change and at most thirty minutes. That
 * uses the same ten-point reliability floor as the normal recommendation, while
 * keeping the trade small enough to state rather than hide in a weighted score.
 */
export const recommendExistingTicketConnection = (
	connections: Connection[], scoreOf?: ScoreLookup,
): ExistingTicketRecommendation | null => {
	// Fare completeness is irrelevant here: a partial or missing offer says only
	// what DB would sell now, not whether the existing ticket covers the train.
	const candidates = connections.filter(connection => !connection.cancelled)
	if (candidates.length === 0) return null
	const baseline = candidates.reduce((best, current) => {
		if (current.changes !== best.changes) return current.changes < best.changes ? current : best
		return current.durationMs < best.durationMs ? current : best
	}, candidates[0])
	if (!scoreOf) return { connection: baseline, baseline, reason: null }
	const baselineScore = scoreOf(baseline)
	if (baselineScore === null) return { connection: baseline, baseline, reason: null }
	const reliable = candidates
		.map(connection => ({ connection, score: scoreOf(connection) }))
		.filter((entry): entry is { connection: Connection, score: number } =>
			entry.score !== null && entry.connection.changes <= baseline.changes &&
			entry.connection.durationMs <= baseline.durationMs + MIN_SAVED_MS &&
			entry.score - baselineScore >= MIN_SCORE_GAP)
		.sort((left, right) =>
			(right.score - left.score) ||
			(left.connection.changes - right.connection.changes) ||
			(left.connection.durationMs - right.connection.durationMs))
	const winner = reliable[0]
	if (!winner) return { connection: baseline, baseline, reason: null }
	const gap = Math.round(winner.score - baselineScore)
	const extra = winner.connection.durationMs - baseline.durationMs
	const time = extra > 0 ? `, ${formatDurationShort(extra)} länger` : ''
	return {
		connection: winner.connection,
		baseline,
		reason: `${gap} Punkte zuverlässiger${time}.`,
	}
}
