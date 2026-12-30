// Client-side fare filtering and formatting.
//
// The bestprice response already contains every connection's duration, change
// count, times, products and expected occupancy, so these filters cost zero
// extra API requests - they narrow data already in hand. That matters: the
// request budget is the scarce resource, so anything that can be decided
// locally must be.
//
// Anything that changes what DB *returns* lives in FareOptions instead, because
// it costs a fresh scan.

import {
	isOvernight,
	minutesIntoDay,
	MINUTE_MS,
	occupancyLevel,
	transferWaitMinutes,
} from './filters-format.js'
import { hasActiveFilters, type Connection, type FareFilters, type FareInterval, type Notice } from './types.js'
import type { OperatorTrip } from './operators.js'
import { withoutUnconfirmedFlixHeadlines } from './flix-db-fares.js'

export {
	delayLabel,
	euroCents,
	formatClock,
	formatDuration,
	formatDurationCell,
	formatDurationCompact,
	formatDurationShort,
	formatEuro,
	formatOccupancy,
	formatTimeOfDay,
	isOvernight,
	minutesIntoDay,
	OCCUPANCY_ATTRIBUTIVE,
	OCCUPANCY_LABELS,
	occupancyLevel,
	parseTimeOfDay,
	transferMinutes,
	transferWaitMinutes,
	windowLabel,
} from './filters-format.js'
export { otherClassDelta, type ClassDelta } from './filters-class-delta.js'
export { migrateSearchSort, sortConnections, type ConnectionSort, type SearchSort, type SortContext } from './filters-sort.js'

const HOUR_MS = 3_600_000

// A rail-replacement service is a bus in every way the traveller cares about,
// so "ohne Bus" has to exclude it too.
const BUS_PRODUCTS = new Set(['BUS', 'FERNBUS', 'ERSATZVERKEHR'])

/**
 * How punctual a connection is, in percent, or null when nothing is known.
 *
 * Injected rather than imported so this module stays free of the roughly 0.5 MB delay
 * chunk: the day view supplies a lookup once its table has loaded, and the
 * Background Runner supplies none at all.
 */
export type PunctualLookup = (connection: Connection) => number | null

/**
 * The Zuverlaessigkeits-Score, 0-100, or null when no part is measurable. A
 * partially covered connection still has a score; its detail view names the
 * uncovered legs.
 *
 * Injected for the same reason as `PunctualLookup`, and kept separate from it
 * because they are different questions: the punctuality lookup is the weakest
 * leg's own figure and is what the stored `minPunctualPercent` watch filter has
 * always meant, while the score is a probability over the whole journey. One
 * type for both would let a watch silently change what it is asking for.
 */
export type ScoreLookup = (connection: Connection) => number | null

interface FilterContext {
	firstClass: boolean
	punctualOf?: PunctualLookup
	scoreOf?: ScoreLookup
}

/** One filter rule: true when the connection passes it. */
type FilterCheck = (connection: Connection, filters: FareFilters, context: FilterContext) => boolean

// A fare DB is still delivering on request stays listed; one DB never
// delivered does not - the row would be a train nobody can book here.
const hasDeliverableFare: FilterCheck = connection =>
	connection.price !== null || connection.deutschlandTicketCovered === true ||
	connection.pricePending === true

// Every limit below rejects only a value that is known to break it, so a NaN
// time or duration (an unparseable timestamp) stays listed instead of
// silently vanishing.
const notOver = (value: number, limit: number): boolean =>
	Number.isNaN(value) || Number.isNaN(limit) || value <= limit

const notUnder = (value: number, limit: number): boolean =>
	Number.isNaN(value) || Number.isNaN(limit) || value >= limit

const withinMaxDuration: FilterCheck = (connection, filters) =>
	filters.maxDurationHours === null || notOver(connection.durationMs, filters.maxDurationHours * HOUR_MS)

const withinDepartureWindow: FilterCheck = (connection, filters) => {
	const departureMinutes = minutesIntoDay(connection.departure)
	if (filters.departureAfterMinutes !== null && departureMinutes < filters.departureAfterMinutes) {
		return false
	}
	return filters.departureBeforeMinutes === null || notOver(departureMinutes, filters.departureBeforeMinutes)
}

const arrivesAfterEarliest: FilterCheck = (connection, filters) =>
	filters.arrivalAfterMinutes === null || notUnder(minutesIntoDay(connection.arrival), filters.arrivalAfterMinutes)

const arrivesBeforeLatest: FilterCheck = (connection, filters) => {
	if (filters.arrivalBeforeMinutes === null) {
		return true
	}
	// An overnight arrival lands on the next day; compare against elapsed
	// minutes from the departure day so it is not wrongly accepted.
	const arrivalMinutes = minutesIntoDay(connection.arrival)
	const spansMidnight = new Date(connection.arrival).getTime() - new Date(connection.departure).getTime() > 0 &&
		arrivalMinutes < minutesIntoDay(connection.departure)
	return !(spansMidnight || arrivalMinutes > filters.arrivalBeforeMinutes)
}

const passesBusFilter: FilterCheck = (connection, filters) =>
	!filters.excludeBus || !connection.legs.some(leg => BUS_PRODUCTS.has(leg.product))

const withinMaxOccupancy: FilterCheck = (connection, filters, { firstClass }) => {
	if (filters.maxOccupancy === null) {
		return true
	}
	// Unknown occupancy (0) never disqualifies - DB simply has no forecast
	// yet, and hiding those connections would empty the list weeks ahead.
	return notOver(occupancyLevel(connection.occupancy, firstClass), filters.maxOccupancy)
}

const withinMaxTransferWait: FilterCheck = (connection, filters) =>
	filters.maxTransferWaitMinutes === null ||
	notOver(transferWaitMinutes(connection), filters.maxTransferWaitMinutes)

const passesOvernightFilter: FilterCheck = (connection, filters) => {
	if (filters.overnight === 'exclude') {
		return !isOvernight(connection)
	}
	return filters.overnight !== 'only' || isOvernight(connection)
}

// Only DB's own top severity. A NIEDRIG notice rides on every connection of a
// Bauarbeiten weekend and names lines the journey never touches, so honouring
// it would empty the calendar rather than clean it.
const passesDisruptionFilter: FilterCheck = (connection, filters) =>
	!filters.excludeDisrupted || connection.disruption !== 'HOCH'

/** A minimum that an unknown value (null) always passes; the value is read only when a minimum is set. */
const meetsMinimum = (minimum: number | null, read: () => number | null): boolean => {
	if (minimum === null) {
		return true
	}
	const value = read()
	return !(value !== null && value < minimum)
}

// No record is not a bad record. The per-train layer covers ICE, IC and EC
// only, so treating "unknown" as a miss would empty a regional list
// outright. Same rule as unknown occupancy above.
const meetsMinPunctuality: FilterCheck = (connection, filters, { punctualOf }) =>
	meetsMinimum(filters.minPunctualPercent, () => punctualOf?.(connection) ?? null)

// Unknown passes, exactly as unknown occupancy and unknown punctuality do
// above. Dropping unscoreable connections here would make the filter a
// coverage filter: turn it on and the list becomes the well-measured ICEs,
// which is the failure this whole feature is built to avoid.
const meetsMinScore: FilterCheck = (connection, filters, { scoreOf }) =>
	meetsMinimum(filters.minScore, () => scoreOf?.(connection) ?? null)

const FILTER_CHECKS: readonly FilterCheck[] = [
	hasDeliverableFare,
	withinMaxDuration,
	withinDepartureWindow,
	arrivesAfterEarliest,
	arrivesBeforeLatest,
	passesBusFilter,
	withinMaxOccupancy,
	withinMaxTransferWait,
	passesOvernightFilter,
	passesDisruptionFilter,
	meetsMinPunctuality,
	meetsMinScore,
]

const operatorTransferWaitMinutes = (trip: OperatorTrip): number => {
	const legs = trip.itinerary?.legs.filter(leg => leg.mode === 'rail') ?? []
	let longest = 0
	for (let index = 0; index < legs.length - 1; index++) {
		const arrived = legs[index].arrival ? Date.parse(legs[index].arrival!) : Number.NaN
		const departed = legs[index + 1].departure ? Date.parse(legs[index + 1].departure!) : Number.NaN
		if (Number.isFinite(arrived) && Number.isFinite(departed) && departed > arrived) {
			longest = Math.max(longest, (departed - arrived) / MINUTE_MS)
		}
	}
	return longest
}

/**
 * Whether a competing operator's departure satisfies the filters that apply to
 * it: time windows, maximum duration, overnight choice and transfer waits.
 * Used by both calendar scans and background price watches so an excluded
 * early-morning or late-night provider trip never wins a day or fires an alert.
 */
export const operatorTripMatchesFilters = (trip: OperatorTrip, filters: FareFilters): boolean => {
	const hasTimes = trip.departure.length > 0 && trip.arrival.length > 0 &&
		Number.isFinite(Date.parse(trip.departure)) && Number.isFinite(Date.parse(trip.arrival)) &&
		trip.durationMs > 0
	const needsTimes = filters.maxDurationHours !== null ||
		filters.departureAfterMinutes !== null ||
		filters.departureBeforeMinutes !== null ||
		filters.arrivalAfterMinutes !== null ||
		filters.arrivalBeforeMinutes !== null ||
		filters.overnight !== 'any'
	if (needsTimes && !hasTimes) {
		return false
	}
	if (filters.maxDurationHours !== null && !notOver(trip.durationMs, filters.maxDurationHours * HOUR_MS)) {
		return false
	}
	const departureMinutes = minutesIntoDay(trip.departure)
	if (filters.departureAfterMinutes !== null && departureMinutes < filters.departureAfterMinutes) {
		return false
	}
	if (filters.departureBeforeMinutes !== null && !notOver(departureMinutes, filters.departureBeforeMinutes)) {
		return false
	}
	if (filters.arrivalAfterMinutes !== null && !notUnder(minutesIntoDay(trip.arrival), filters.arrivalAfterMinutes)) {
		return false
	}
	if (filters.arrivalBeforeMinutes !== null) {
		const arrivalMinutes = minutesIntoDay(trip.arrival)
		const spansMidnight = Date.parse(trip.arrival) - Date.parse(trip.departure) > 0 &&
			arrivalMinutes < departureMinutes
		if (spansMidnight || arrivalMinutes > filters.arrivalBeforeMinutes) {
			return false
		}
	}
	if (filters.overnight === 'exclude' && isOvernight(trip)) {
		return false
	}
	if (filters.overnight === 'only' && !isOvernight(trip)) {
		return false
	}
	return filters.maxTransferWaitMinutes === null ||
		notOver(operatorTransferWaitMinutes(trip), filters.maxTransferWaitMinutes)
}

export const matchesFilters = (
	connection: Connection,
	filters: FareFilters,
	firstClass = false,
	punctualOf?: PunctualLookup,
	scoreOf?: ScoreLookup,
): boolean => {
	const context: FilterContext = { firstClass, punctualOf, scoreOf }
	return FILTER_CHECKS.every(check => check(connection, filters, context))
}

export const filterConnections = (
	intervals: FareInterval[],
	filters: FareFilters,
	firstClass = false,
	punctualOf?: PunctualLookup,
	scoreOf?: ScoreLookup,
): Connection[] => {
	const matching = intervals.flatMap(interval => interval.connections)
		.filter(connection => matchesFilters(connection, filters, firstClass, punctualOf, scoreOf))
	if (filters.maxExtraDurationMinutes === null || matching.length === 0) {
		return matching
	}
	// A night trip is not a slow day train: its hours are spent asleep, and the
	// default one-hour limit was never meant to hide it (customer mail, 1.27.0 -
	// the day's cheapest train vanished until a 20-24 h window dropped the
	// daytime baseline). Night trips neither set the baseline nor answer to it;
	// `overnight` is the filter that decides about them.
	const daytime = matching.filter(connection => !isOvernight(connection))
	if (daytime.length === 0) {
		return matching
	}
	const fastest = daytime.reduce(
		(best, connection) => Math.min(best, connection.durationMs),
		Number.POSITIVE_INFINITY,
	)
	const limit = fastest + filters.maxExtraDurationMinutes * MINUTE_MS
	return matching.filter(connection => isOvernight(connection) || connection.durationMs <= limit)
}

/** The one fare that represents a day in the grid. */
export interface DayBest {
	price: number
	durationMs: number | null
	changes: number | null
	/**
	 * DB is only selling part of this route. Kept out of the headline whenever a
	 * complete fare exists, and surfaced in the UI when it does not - a partial
	 * fare shown as "the price" is how a fare app quietly lies.
	 */
	partial: boolean
	/**
	 * Expected occupancy of this exact connection for the searched class, 0-4,
	 * or null when the day was answered from an interval headline and no
	 * connection is behind it.
	 */
	occupancy: number | null
	/** DB's own severity for this connection, null when it reports none. */
	disruption: Notice['priority'] | null
	connection: Connection | null
}

type PricedConnection = Connection & { price: number }

const toBest = (connection: PricedConnection, firstClass: boolean): DayBest => ({
	price: connection.price,
	durationMs: connection.durationMs,
	changes: connection.changes,
	partial: connection.hasPartialPrice,
	occupancy: occupancyLevel(connection.occupancy, firstClass),
	disruption: connection.disruption,
	connection,
})

const cheapestOf = (group: PricedConnection[]): PricedConnection | null =>
	group.reduce<PricedConnection | null>((best, current) => (best === null || current.price < best.price ? current : best), null)

/** The lowest interval headline, optionally leaving partial ones out. */
const headlineOf = (intervals: FareInterval[], onlyComplete: boolean): number | null =>
	intervals
		.filter(interval => !onlyComplete || !interval.partial)
		.reduce<number | null>((best, { price }) => {
			if (price === null) {
				return best
			}
			return best === null || price < best ? price : best
		}, null)

// A headline price has no connection behind it, so there is nothing to
// describe - null, never a fabricated 0.
const headlineBest = (price: number, partial: boolean): DayBest => ({
	price, durationMs: null, changes: null, partial,
	occupancy: null, disruption: null, connection: null,
})

// Same rule as for connections, one level up: a complete interval beats a cheaper
// partial one, and a partial headline is only used when nothing else exists.
const headlineDay = (intervals: FareInterval[]): DayBest | null => {
	const completeHeadline = headlineOf(intervals, true)
	if (completeHeadline !== null) {
		return headlineBest(completeHeadline, false)
	}
	const anyHeadline = headlineOf(intervals, false)
	return anyHeadline === null ? null : headlineBest(anyHeadline, true)
}

/**
 * Cheapest connection for a day under the given filters. Falls back to the
 * interval headline price when no filter is active and no connection detail was
 * returned, so an unfiltered search still shows a fare.
 *
 * Complete fares always win over partial ones, even when the partial one is
 * cheaper: 39.99 EUR that covers half the journey is not a better deal than
 * 63.99 EUR that covers all of it.
 */
export const cheapestUnderFilters = (
	intervals: FareInterval[],
	filters: FareFilters,
	firstClass = false,
): DayBest | null => {
	const eligible = withoutUnconfirmedFlixHeadlines(intervals)
	const priced = filterConnections(eligible, filters, firstClass)
		.filter((connection): connection is PricedConnection => !connection.cancelled && typeof connection.price === 'number')
	const best = cheapestOf(priced.filter(connection => !connection.hasPartialPrice)) ?? cheapestOf(priced)
	if (best) {
		return toBest(best, firstClass)
	}
	const summaryOnly = eligible.every(interval => interval.connections.length === 0)
	return summaryOnly && !hasActiveFilters(filters) ? headlineDay(eligible) : null
}
