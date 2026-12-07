import type { filterConnections } from '../lib/filters.js'
import { filterHiddenOperatorIntervals } from '../lib/operator-registry.js'
import type { OperatorProvider, OperatorTrip } from '../lib/operators.js'
import { hasActiveFilters, noFilters } from '../lib/types.js'
import type { Connection, FareFilters, FareInterval } from '../lib/types.js'
import { joinedFlixRows, pickerConnectionPass } from './ConnectionPickerFlix.js'
import { uniqueConnections } from './ConnectionPickerList.js'
import { tripMatchesConnection } from './ConnectionPickerMatching.js'

type Lookup = (connection: Connection) => number | null

/** Whether a DB row is the same train a competing operator row already shows. */
export const sharedWithTrips = (
	operators: OperatorProvider[],
	trips: OperatorTrip[],
) => (connection: Connection): boolean => trips.some(trip => tripMatchesConnection(operators, trip, connection))

/**
 * What the list would hold under other filters - the live count in the
 * sheet's primary action. The same pipeline as the list itself, minus the
 * comparison rows, which are not the rows the count describes.
 */
export const countUnder = (candidate: FareFilters, source: {
	listIntervals: FareInterval[]
	operators: OperatorProvider[]
	operatorTrips: OperatorTrip[]
	firstClass: boolean | undefined
	punctualOf: Parameters<typeof filterConnections>[3]
	scoreValueOf: Lookup
	usable: (connection: { departure: string }) => boolean
	shownAsComparison: (connection: Connection) => boolean
	canJoinFlix?: boolean
}): number => {
	const { operators } = source
	const trips = source.operatorTrips.filter(trip =>
		source.usable(trip) && !candidate.hiddenOperators.includes(trip.providerId))
	const joined = joinedFlixRows(
		filterHiddenOperatorIntervals(source.listIntervals, operators, candidate.hiddenOperators),
		source.canJoinFlix ? trips : [],
	)
	const dbRows = uniqueConnections(pickerConnectionPass(
		joined.projectedIntervals, candidate, source.firstClass, source.punctualOf, source.scoreValueOf,
	)).filter(connection => !source.shownAsComparison(connection))
	const ownRow = (trip: OperatorTrip): boolean =>
		!joined.hiddenTrips.has(trip) && !dbRows.some(connection => tripMatchesConnection(operators, trip, connection))
	return dbRows.length + trips.filter(ownRow).length
}

/** Connections the traveller's filters removed, said rather than implied. */
export const hiddenByFilters = (filters: FareFilters, shown: number, source: {
	listIntervals: FareInterval[]
	firstClass: boolean | undefined
	punctualOf: Parameters<typeof filterConnections>[3]
	scoreValueOf: Lookup
}): number => (hasActiveFilters(filters)
	? Math.max(0, pickerConnectionPass(
		source.listIntervals, noFilters(), source.firstClass, source.punctualOf, source.scoreValueOf,
	).length - shown)
	: 0)

/** The cheapest of these prices, or null when none is known. */
export const lowest = (prices: Array<number | null>): number | null =>
	prices.reduce<number | null>((low, price) => (price !== null && (low === null || price < low) ? price : low), null)
