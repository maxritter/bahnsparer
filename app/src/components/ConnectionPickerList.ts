import { bestOfMarks, type BestMark } from '../lib/best-of.js'
import { samePhysicalConnection } from '../lib/dticket.js'
import { filterConnections, sortConnections, type SearchSort } from '../lib/filters.js'
import type { OperatorTrip } from '../lib/operators.js'
import { slowCoveredConnection } from '../lib/recommend.js'
import type { Connection } from '../lib/types.js'
import { connectionKey } from './ConnectionPickerChoice.js'
import type { Recommendation } from './ConnectionPickerSearchPrice.js'
import { connectionRank, listSort, tripRank } from './ConnectionPickerSort.js'

export type Row =
	| { kind: 'db', connection: Connection, groupHead?: boolean }
	| { kind: 'operator', trip: OperatorTrip }

export type DbRow = Extract<Row, { kind: 'db' }>

type Lookup = (connection: Connection) => number | null

/** One row of the list: the same physical train in a first-class search, the same fare otherwise. */
export const sameRowIn = (firstClass: boolean) => (left: Connection, right: Connection): boolean =>
	firstClass ? samePhysicalConnection(left, right) : connectionKey(left) === connectionKey(right)

/**
 * Tagesbestpreis can repeat the exact same connection in several fare
 * intervals. Rendering those copies with the same React key leaves stale rows
 * behind after a sort, so the visible percentages no longer follow the order
 * the comparator produced. One UI identity must become exactly one row.
 */
export const uniqueConnections = (connections: Connection[]): Connection[] =>
	[...new Map(connections.map(connection => [connectionKey(connection), connection])).values()]

/**
 * In a first-class search whose cheapest fare is an unverified upgrade, the
 * "Guenstigste" chip belongs to the verified pick rather than to the fare the
 * marks found cheapest.
 */
const moveCheapestMark = (bestMarks: Map<Connection, BestMark[]>, winner: Connection | null): void => {
	for (const [connection, marks] of bestMarks) {
		const withoutCheapest = marks.filter(mark => mark !== 'cheapest')
		if (withoutCheapest.length > 0) {
			bestMarks.set(connection, withoutCheapest)
		} else {
			bestMarks.delete(connection)
		}
	}
	if (!winner) {
		return
	}
	const marks = bestMarks.get(winner) ?? []
	if (!marks.includes('cheapest')) {
		bestMarks.set(winner, [...marks, 'cheapest'])
	}
}

export interface ListInput {
	timeFiltered: Connection[]
	all: Connection[]
	sort: SearchSort
	existingTicket: boolean
	firstClass: boolean
	recommended: Recommendation
	/** A first-class search whose top fare is not proven a whole ticket. */
	upgradeAware: boolean
	searchPriceOrLast: (connection: Connection) => number
	punctualOf: Parameters<typeof filterConnections>[3]
	scoreValueOf: Lookup
	transferValueOf: Lookup
	flexOf: Lookup
	selected: Connection | null
	stale: boolean
	matchesSelected: (candidate: Connection) => boolean
	/** Rows another part of the picker already shows. */
	shownElsewhere: (connection: Connection) => boolean
	usable: (connection: { departure: string }) => boolean
	listedTrips: OperatorTrip[]
	interleaved: boolean
}

const ordered = (input: ListInput): Connection[] => {
	const baseSort = listSort(input.existingTicket, input.sort)
	if (baseSort === 'price' && input.upgradeAware) {
		return [...input.timeFiltered].sort((left, right) => input.searchPriceOrLast(left) - input.searchPriceOrLast(right))
	}
	return sortConnections(input.timeFiltered, baseSort, {
		firstClass: input.firstClass,
		punctualOf: input.punctualOf,
		scoreOf: input.scoreValueOf,
		transferOf: input.transferValueOf,
		flexOf: input.flexOf,
	})
}

/** The list's own copy of a recommended connection, which in a first-class search may be priced differently. */
const listCopy = (pool: Connection[], connection: Connection, firstClass: boolean): Connection =>
	(firstClass ? pool.find(candidate => samePhysicalConnection(candidate, connection)) ?? connection : connection)

/** Under Empfohlen the pick opens the list. */
const ranked = (input: ListInput, sorted: Connection[]): Connection[] => {
	const { recommended, firstClass } = input
	if (input.sort !== 'recommended' || !recommended) {
		return sorted
	}
	const sameRow = sameRowIn(firstClass)
	const pick = listCopy(input.timeFiltered, recommended.connection, firstClass)
	return [pick, ...sorted.filter(connection => !sameRow(connection, recommended.connection))]
}

/*
 * Under Empfohlen the covered 0-EUR chains too slow to stand among the paid
 * trains follow them as one named group, quickest first (Entwurf E6,
 * 2026-09-07). "Guenstig" still sorts them to the top - that is what the
 * sort says. A fast covered row keeps its place among the paid ones.
 */
const coveredTailOf = (sort: SearchSort, rows: Connection[]): Set<Connection> => new Set(sort === 'recommended'
	? rows.filter(connection => slowCoveredConnection(connection, rows))
	: [])

// The whole day, no fold: the traveller asked for the complete list and
// the sort menu makes any order one tap away.
const withCoveredLast = (rows: Connection[], coveredTail: Set<Connection>): Connection[] => (coveredTail.size === 0
	? rows
	: [
		...rows.filter(connection => !coveredTail.has(connection)),
		...rows.filter(connection => coveredTail.has(connection))
			.sort((left, right) => left.durationMs - right.durationMs),
	])

/**
 * The chosen train stays on screen even when the sort, the time window or the
 * twelve-row cap would drop it: a "Gewaehlt" state nobody can see is not a
 * state, and the summary would then name a departure the list denies.
 *
 * The cheapest fare is pinned for the same reason, and it is the stronger
 * case: the traveller came here for that figure. Preselecting a dearer train
 * is only defensible while the cheapest one is on screen and one tap away -
 * otherwise the swap reads as the app quietly upselling.
 */
const withPinned = (input: ListInput, listed: Connection[]): Connection[] => {
	const { selected, recommended, firstClass } = input
	const pinned = selected && !input.stale && !listed.some(input.matchesSelected)
		? [selected, ...listed]
		: listed
	if (!recommended) {
		return pinned
	}
	const cheapest = listCopy(input.all, recommended.cheapest, firstClass)
	const sameRow = sameRowIn(firstClass)
	return pinned.some(candidate => sameRow(candidate, cheapest)) ? pinned : [...pinned, cheapest]
}

/** Best-of marks share the list's arrival cutoff and price eligibility. */
const marksFor = (input: ListInput, displayed: Connection[]): Map<Connection, BestMark[]> => {
	const { recommended } = input
	const sameRow = sameRowIn(input.firstClass)
	const recommendationForMarks = recommended ? {
		...recommended,
		connection: displayed.find(connection => sameRow(connection, recommended.connection)) ??
			recommended.connection,
		cheapest: displayed.find(connection => sameRow(connection, recommended.cheapest)) ??
			recommended.cheapest,
	} : null
	const bestMarks = bestOfMarks(
		displayed.filter((connection): connection is Connection & { price: number } =>
			input.usable(connection) && typeof connection.price === 'number'),
		input.scoreValueOf,
		recommendationForMarks,
	)
	if (input.upgradeAware) {
		moveCheapestMark(bestMarks, recommendationForMarks?.cheapest ?? null)
	}
	return bestMarks
}

/**
 * The one list the traveller chooses from.
 *
 * Under a sort both sides can answer, the two are ranked together - that is
 * the point of a comparison. Under a DB-only sort the operator rows follow,
 * because dropping them would hide a cheaper train and ranking them by a
 * figure they do not carry would invent one.
 */
const mergedRows = (input: ListInput, displayed: Connection[], coveredTail: Set<Connection>): Row[] => {
	const { sort } = input
	const trips = input.listedTrips.map((trip): Row => ({ kind: 'operator', trip }))
	if (input.interleaved) {
		const rowRank = (row: Row): number => {
			if (row.kind === 'operator') {
				return tripRank(sort, row.trip)
			}
			return sort === 'price' ? input.searchPriceOrLast(row.connection) : connectionRank(sort, row.connection)
		}
		return [
			...displayed.map((connection): Row => ({ kind: 'db', connection })),
			...trips,
		].sort((a, b) => rowRank(a) - rowRank(b))
	}
	// The covered group closes the list, after the operator rows too: a
	// FlixTrain under "Mit deinem Deutschlandticket" would read as covered.
	const coveredRows = displayed.filter(connection => coveredTail.has(connection))
		.map((connection, index): Row => ({ kind: 'db', connection, groupHead: index === 0 }))
	return [
		...displayed.filter(connection => !coveredTail.has(connection))
			.map((connection): Row => ({ kind: 'db', connection })),
		...trips,
		...coveredRows,
	]
}

/** The rows on screen, in order, with their best-of marks. */
export const buildPickerList = (input: ListInput): {
	displayedVisible: Connection[]
	bestMarks: Map<Connection, BestMark[]>
	merged: Row[]
	coveredTail: Set<Connection>
} => {
	const rankedRows = ranked(input, ordered(input))
	const coveredTail = coveredTailOf(input.sort, rankedRows)
	const visible = withPinned(input, withCoveredLast(rankedRows, coveredTail))
	/*
	 * Exactly as `paidBest` does below: the comparison row above already renders
	 * this connection, so the list must not render it again - once tagged
	 * "1. Klasse" and once "2. Klasse", both saying "Gewaehlt", is what made a
	 * working tap read as a broken one.
	 *
	 * Kept in the list when the comparison row has since moved to a different
	 * train: a choice nothing shows is worse than one shown twice.
	 */
	const displayedVisible = visible.filter(connection => !input.shownElsewhere(connection))
	return {
		displayedVisible,
		bestMarks: marksFor(input, displayedVisible),
		merged: mergedRows(input, displayedVisible, coveredTail),
		coveredTail,
	}
}
