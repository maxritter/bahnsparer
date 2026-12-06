import type { ReactNode } from 'react'
import { samePhysicalConnection } from '../lib/dticket.js'
import type { OperatorTrip } from '../lib/operators.js'
import type { Connection, FareFilters, FareInterval, FareOffer } from '../lib/types.js'
import { choseUncoveredTrain, connectionKey } from './ConnectionPickerChoice.js'
import { inWindow } from './ConnectionPickerDays.js'
import { flexpreisOf } from './ConnectionPickerFares.js'
import { countUnder, hiddenByFilters, lowest } from './ConnectionPickerFilterCounts.js'
import { connectionCount } from './ConnectionPickerSections.js'
import type { Async } from './TripPanels.js'

type Predicate = (connection: Connection) => boolean

/** A connection with an amount, partial or not. */
export const hasPrice = (connection: Connection): connection is Connection & { price: number } =>
	typeof connection.price === 'number'

/** The interval the strip shows as picked, or null without a pick. */
export const windowFrom = (intervals: FareInterval[], fromTime: string | null): FareInterval | null =>
	(fromTime ? intervals.find(interval => interval.from === fromTime) ?? null : null)

/** A comparison request's row the list's own filters, cutoff and window would also show. */
export const comparableIn = (
	passesOperatorFilter: Predicate,
	usable: (connection: { departure: string }) => boolean,
	pickedWindow: FareInterval | null,
): Predicate => connection =>
	passesOperatorFilter(connection) && usable(connection) && inWindow(connection, pickedWindow)

/** The row's Flexpreis once its ladder answered. */
export const flexFromLadder = (
	ladders: Record<string, Async<FareOffer[]>>,
	connection: Connection,
	hasBahnCard: boolean,
	firstClass: boolean,
): number | null => {
	const state = ladders[connectionKey(connection)]
	return state?.kind === 'ready'
		? flexpreisOf(state.value, connection.firstClass ?? firstClass, hasBahnCard)
		: null
}

/** True when any of the predicates holds. */
export const anyOf = (...predicates: Predicate[]): Predicate => connection =>
	predicates.some(predicate => predicate(connection))

/** The paid alternative the traveller chose, already shown as its own row above the list. */
export const paidRowShownAbove = (selected: Connection | null, paidBest: Connection | null): Predicate => {
	const chosen = choseUncoveredTrain(selected, paidBest)
	return connection => chosen && paidBest !== null && samePhysicalConnection(connection, paidBest)
}

export const classLabelOf = (firstClass: boolean): string => (firstClass ? '1. Klasse' : '2. Klasse')

/** The distinct operator names on offer, for the sort note below the control; null without any. */
export const operatorOrderNames = (trips: OperatorTrip[]): string[] | null =>
	(trips.length > 0 ? [...new Set(trips.map(trip => trip.operator))] : null)

type CountSource = Parameters<typeof countUnder>[1]

/** Every count and lowest price the head, the chips, the sheet and the operator rows state. */
export const pickerCounts = (input: {
	filters: FareFilters
	filterEntries: unknown[]
	timeFiltered: Connection[]
	all: Connection[]
	pricedAll: Array<Connection & { price: number }>
	displayedVisible: Connection[]
	/** Rows another part of the picker already shows. */
	shownElsewhere: Predicate
	listedTrips: OperatorTrip[]
	usable: (connection: { departure: string }) => boolean
	effectiveSearchPrice: (connection: Connection) => number | null
	draft: FareFilters | null
	source: CountSource
}): {
	countLabel: string
	headCount: ReactNode
	hiddenCount: number
	draftCount: number
	cheapestNow: number | null
	dbCheapest: number | null
} => {
	const { source, usable } = input
	/** What the count caption describes: the rows the list can show, DB and operators together. */
	// The comparison row is not one of the rows this caption counts - it sits
	// above the list with its own heading.
	const listCount = input.timeFiltered.filter(connection => !input.shownElsewhere(connection)).length +
		input.listedTrips.length
	const hiddenCount = hiddenByFilters(input.filters, input.all.length, source)
	const countLabel = connectionCount(listCount)
	return {
		countLabel,
		hiddenCount,
		headCount: input.filterEntries.length > 0 && hiddenCount > 0
			? <>{listCount} von {listCount + hiddenCount} Verbindungen</>
			: countLabel,
		draftCount: input.draft ? countUnder(input.draft, source) : listCount,
		/** What the traveller's filters left, as one honest line - complete fares only. */
		cheapestNow: lowest(input.pricedAll
			.filter(connection => usable(connection) && !connection.hasPartialPrice)
			.map(connection => connection.price)),
		/**
		 * The cheapest COMPLETE DB fare of this day, for the "guenstiger als DB" note.
		 *
		 * A partial fare is not a DB price the traveller could pay instead, so it
		 * cannot be what a provider is measured against (bahnsparer-db-api.md).
		 */
		dbCheapest: lowest(input.displayedVisible
			.map(connection => (connection.hasPartialPrice ? null : input.effectiveSearchPrice(connection)))),
	}
}
