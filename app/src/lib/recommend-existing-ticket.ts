import { formatDurationShort, type ScoreLookup } from './filters.js'
import { compareJourneys, MIN_SAVED_MS, MIN_SCORE_GAP } from './recommend-thresholds.js'
import type { Connection } from './types.js'

export interface ExistingTicketRecommendation {
	/** The connection to preselect when the fare is already paid. */
	connection: Connection
	/** The shortest connection among those with the fewest changes. */
	baseline: Connection
	/** The one material reliability trade, or null when the baseline wins. */
	reason: string | null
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
	const baseline = candidates.reduce<Connection | null>((best, current) => (
		best === null || compareJourneys(current, best, () => 0) < 0 ? current : best
	), null)
	if (!baseline) {
		return null
	}
	const unchanged: ExistingTicketRecommendation = { connection: baseline, baseline, reason: null }
	const baselineScore = scoreOf ? scoreOf(baseline) : null
	if (!scoreOf || baselineScore === null) {
		return unchanged
	}
	const winner = mostReliableAlternative(candidates, baseline, baselineScore, scoreOf)
	if (!winner) {
		return unchanged
	}
	return {
		connection: winner.connection,
		baseline,
		reason: reliabilityTradeReason(winner, baseline, baselineScore),
	}
}

interface ScoredConnection {
	connection: Connection
	score: number
}

const isScored = (entry: { connection: Connection, score: number | null }): entry is ScoredConnection =>
	entry.score !== null

/**
 * The most reliable connection that beats the baseline by `MIN_SCORE_GAP`
 * without adding a change or more than `MIN_SAVED_MS` of travel time.
 */
const mostReliableAlternative = (
	candidates: Connection[], baseline: Connection, baselineScore: number, scoreOf: ScoreLookup,
): ScoredConnection | undefined => {
	const withinTrade = (entry: ScoredConnection): boolean =>
		entry.connection.changes <= baseline.changes
		&& entry.connection.durationMs <= baseline.durationMs + MIN_SAVED_MS
		&& entry.score - baselineScore >= MIN_SCORE_GAP
	const reliable = candidates
		.map(connection => ({ connection, score: scoreOf(connection) }))
		.filter(isScored)
		.filter(withinTrade)
	reliable.sort((left, right) =>
		(right.score - left.score)
		|| compareJourneys(left.connection, right.connection, () => 0))
	return reliable[0]
}

const reliabilityTradeReason = (
	winner: ScoredConnection, baseline: Connection, baselineScore: number,
): string => {
	const gap = Math.round(winner.score - baselineScore)
	const extra = winner.connection.durationMs - baseline.durationMs
	const time = extra > 0 ? `, ${formatDurationShort(extra)} l\u00e4nger` : ''
	return `${gap} Punkte zuverl\u00e4ssiger${time}.`
}
