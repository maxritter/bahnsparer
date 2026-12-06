import { useState } from 'react'
import type { ConnectionSort, SearchSort } from '../lib/filters.js'
import type { OperatorTrip } from '../lib/operators.js'
import type { Connection } from '../lib/types.js'

/** The sorts an operator trip can be ranked by alongside the DB rows. */
export const RANKABLE: ReadonlySet<SearchSort> = new Set<SearchSort>(['price', 'departure', 'duration'])

/** The order the list itself takes: Empfohlen ranks by price before pinning its pick. */
export const listSort = (existingTicket: boolean, sort: SearchSort): ConnectionSort => {
	if (existingTicket) {
		return 'duration'
	}
	return sort === 'recommended' ? 'price' : sort
}

/** A departure, a duration or a price: the figure a rankable sort compares. */
const rankBy = (sort: SearchSort, departure: string, durationMs: number, price: number): number => {
	if (sort === 'departure') {
		return new Date(departure).getTime()
	}
	return sort === 'duration' ? durationMs : price
}

/** Where a competing departure sits under a rankable sort. */
export const tripRank = (sort: SearchSort, trip: OperatorTrip): number =>
	rankBy(sort, trip.departure, trip.durationMs, trip.price)

/** Where a DB row sits under a rankable sort; an unknown price ranks last. */
export const connectionRank = (sort: SearchSort, connection: Connection): number =>
	rankBy(sort, connection.departure, connection.durationMs, connection.price ?? Number.POSITIVE_INFINITY)

/**
 * The order is the caller's when the caller keeps one, exactly as the filters
 * are. This picker is remounted for every opened day (`key` in TripFlow), so
 * an order held here alone was forgotten on the way to the next day, let
 * alone the next search: "Wenn man nicht die empfohlene Sortierung will, muss
 * man manuell jedes mal wieder umstellen" (Play review, 1.15.0).
 */
export const useSortState = (
	sortProp: SearchSort | undefined,
	onSort: ((next: SearchSort) => void) | undefined,
	existingTicket: boolean,
): {
	sort: SearchSort
	sortOpen: boolean
	setSortOpen: (open: boolean) => void
	pickSort: (next: SearchSort) => void
} => {
	const [ownSort, setOwnSort] = useState<SearchSort>(sortProp ?? 'recommended')
	const [sortOpen, setSortOpen] = useState(false)
	const sort = existingTicket ? 'recommended' : sortProp ?? ownSort
	const pickSort = (next: SearchSort): void => {
		setOwnSort(next)
		onSort?.(next)
		setSortOpen(false)
	}
	return { sort, sortOpen, setSortOpen, pickSort }
}
