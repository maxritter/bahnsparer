// Orders for the day detail list. Split from filters.ts, which re-exports
// every name here.

import { occupancyLevel, transferWaitMinutes } from './filters-format.js'
import type { PunctualLookup, ScoreLookup } from './filters.js'
import type { Connection } from './types.js'

export type ConnectionSort =
	'price' | 'flexpreis' | 'departure' | 'late' | 'duration' | 'occupancy' | 'punctual' | 'score' | 'connection'

/**
 * The order a connection list opens in, including the app's own recommendation.
 *
 * `recommended` is not a sort function - it pins one connection and orders the
 * rest by price - so it lives beside the sorts rather than among them. It is
 * here, and not in the picker, because the traveller's chosen order is kept in
 * app state and in their search defaults.
 */
export type SearchSort = ConnectionSort | 'recommended'

const SEARCH_SORTS: readonly SearchSort[] = [
	'recommended', 'price', 'flexpreis', 'departure', 'late', 'duration', 'occupancy', 'punctual', 'score', 'connection',
]

/** A stored order, or the recommendation when the stored value is not one. */
export const migrateSearchSort = (raw: unknown): SearchSort =>
	SEARCH_SORTS.find(sort => sort === raw) ?? 'recommended'

/** What the data-backed orders read for each row. */
export interface SortContext {
	firstClass?: boolean
	punctualOf?: PunctualLookup
	scoreOf?: ScoreLookup
	transferOf?: ScoreLookup
	/** The Flexpreis for a row once its fare ladder is in; null until then. */
	flexOf?: (connection: Connection) => number | null
}

type Comparator = (a: Connection, b: Connection) => number

/** Price, with a connection without a fare sorted after every priced one. */
const priceRank = (connection: Connection): number => connection.price ?? Number.POSITIVE_INFINITY

const byPrice: Comparator = (a, b) => priceRank(a) - priceRank(b)

/** Highest rank first, unknown (-1) last, price breaking the tie. */
const byRankDescending = (rank: (connection: Connection) => number): Comparator =>
	(a, b) => rank(b) - rank(a) || byPrice(a, b)

const COMPARATORS: Record<ConnectionSort, (context: SortContext) => Comparator> = {
	price: () => byPrice,
	departure: () => (a, b) => a.departure.localeCompare(b.departure),
	// A row whose Flexpreis is not in yet sorts last, never first: an
	// unknown flexible fare is not a cheap one (Play review, 1.16.2).
	flexpreis: context => {
		const flex = (connection: Connection): number => context.flexOf?.(connection) ?? Number.POSITIVE_INFINITY
		return (a, b) => flex(a) - flex(b) || byPrice(a, b)
	},
	late: () => (a, b) => b.departure.localeCompare(a.departure),
	duration: () => (a, b) => a.durationMs - b.durationMs,
	occupancy: context => {
		const load = (connection: Connection): number => {
			const level = occupancyLevel(connection.occupancy, context.firstClass ?? false)
			return level === 0 ? Number.POSITIVE_INFINITY : level
		}
		return (a, b) => load(a) - load(b) || byPrice(a, b)
	},
	punctual: context => byRankDescending(connection => context.punctualOf?.(connection) ?? -1),
	// An unscoreable connection sorts LAST, never first. Sorting "no record"
	// as a high score is how a scoring system quietly starts ranking by how
	// much data we have rather than by how good the journey is.
	score: context => byRankDescending(connection => context.scoreOf?.(connection) ?? -1),
	connection: context => {
		const rank = (connection: Connection): number => context.transferOf?.(connection) ?? -1
		return (a, b) => rank(b) - rank(a)
			|| transferWaitMinutes(a) - transferWaitMinutes(b)
			|| byPrice(a, b)
	},
}

/**
 * Stable ordering for the day detail list.
 *
 * The data-backed orders put the BEST first - emptiest train, most punctual
 * train, safest change - and send everything DB has no figure for to the end
 * rather than to the top. An unknown sorted as zero would fill the first screen
 * with the rows that say the least.
 *
 * `connection` replaced the former `wait` and `transfer` orders (2026-09-05
 * audit, 7b): short changes ARE the risky changes, so the two sorted almost
 * identically. The measured chance leads and the waiting time breaks the tie.
 */
export const sortConnections = (
	connections: Connection[],
	sort: ConnectionSort,
	context: SortContext = {},
): Connection[] =>
	[...connections].sort(COMPARATORS[sort](context))
