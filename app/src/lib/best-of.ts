// The day's fastest, cheapest, safest and best-compromise connection, marked in
// the list so a traveller can find each at a glance instead of sorting four
// times. Besser-Bahn's four best-of markers, fused onto Bahnsparer's own
// recommendation and reliability score rather than a separate networked model.
//
// The honest half is "only where they differ": a day with one obvious best train,
// or where a whole time band ties at one fare, gets no badges - a badge on every
// row says nothing, and a badge on a tie claims a winner there was none. So each
// axis marks a STRICT unique winner, the safest only when it is clearly ahead,
// and the compromise only when it actually swapped away from the cheapest.
//
// Pure and Runner-safe (no Intl, URL or DOM): the marking is the same wherever
// the list is built.

import { MIN_SCORE_GAP, type Recommendation } from './recommend.js'
import type { Connection } from './types.js'

export type BestMark = 'cheapest' | 'fastest' | 'safest' | 'compromise'

export const BEST_MARK_LABELS: Record<BestMark, string> = {
	compromise: 'Bester Kompromiss',
	cheapest: 'G\u00fcnstigste',
	fastest: 'Schnellste',
	safest: 'Zuverl\u00e4ssigste',
}

/** The order a row shows several marks in, so it reads the same way every time. */
export const BEST_MARK_ORDER: BestMark[] = ['compromise', 'cheapest', 'fastest', 'safest']

/** The strict unique minimum on a numeric axis, or null on a tie or an empty pool. */
const uniqueMin = (pool: Connection[], key: (connection: Connection) => number | null): Connection | null => {
	let best: Connection | null = null
	let bestKey = Number.POSITIVE_INFINITY
	let tied = false
	for (const connection of pool) {
		const value = key(connection)
		if (value === null) {
			continue
		}
		if (value < bestKey) { best = connection; bestKey = value; tied = false }
		else if (value === bestKey) {
			tied = true
		}
	}
	return tied ? null : best
}

/**
 * Which connections are the day's fastest / cheapest / safest / best compromise.
 *
 * `scoreOf` is the Verbindungs-Score reliability (0-100 or null), and `recommended`
 * is this app's own recommendation for the day - so the four marks all rest on
 * figures the rest of the list already shows, never a second opinion.
 */
export const bestOfMarks = (
	connections: Connection[],
	scoreOf: (connection: Connection) => number | null,
	recommended: Recommendation | null,
): Map<Connection, BestMark[]> => {
	const marks = new Map<Connection, BestMark[]>()
	const add = (connection: Connection | null | undefined, mark: BestMark): void => {
		if (!connection) {
			return
		}
		const list = marks.get(connection) ?? []
		if (!list.includes(mark)) {
			list.push(mark)
		}
		marks.set(connection, list)
	}
	// Nothing to compare with one train.
	if (connections.length < 2) {
		return marks
	}

	// Cheapest among COMPLETE fares - a part-route fare is not a cheaper fare, the
	// standing rule in this codebase (recommend.ts, split-ticket.ts).
	const priced = connections.filter(connection => typeof connection.price === 'number')
	const complete = priced.filter(connection => !connection.hasPartialPrice)
	const pool = complete.length > 0 ? complete : priced
	// A tie between Deutschlandticket chains at 0 EUR goes to the fastest of
	// them (Entwurf E6, 2026-09-07): the mark still names one row, and the
	// quickest of the free ones is the one worth pointing at. Paid fares that
	// tie - DB prices a whole time band at one figure - still mark nothing, as
	// before; equal durations mark nothing either.
	const cheapest = uniqueMin(pool, connection => connection.price)
	const covered = pool.filter(connection =>
		connection.deutschlandTicketCovered === true && connection.price === 0)
	add(
		cheapest ?? (covered.length === pool.filter(connection => connection.price === 0).length && covered.length > 1
			? uniqueMin(covered, connection => connection.durationMs)
			: null),
		'cheapest',
	)

	add(uniqueMin(connections, connection => connection.durationMs), 'fastest')

	// Safest only when clearly ahead: the score's own held-out calibration is not
	// tighter than MIN_SCORE_GAP, so a one-point lead is not a safest train.
	const scored = connections
		.map(connection => ({ connection, score: scoreOf(connection) }))
		.filter((entry): entry is { connection: Connection, score: number } => entry.score !== null)
		.sort((a, b) => b.score - a.score)
	if (scored.length >= 2 && scored[0].score - scored[1].score >= MIN_SCORE_GAP) {
		add(scored[0].connection, 'safest')
	}

	// The compromise is this app's own recommendation, and only when it actually
	// swapped away from the cheapest - a null reason means it IS the cheapest,
	// already marked, and a second badge on it would claim a choice it did not make.
	if (recommended && recommended.reason !== null) {
		add(recommended.connection, 'compromise')
	}

	return marks
}

/** The marks for one connection, in display order. */
export const marksInOrder = (marks: BestMark[] | undefined): BestMark[] =>
	BEST_MARK_ORDER.filter(mark => marks?.includes(mark))
