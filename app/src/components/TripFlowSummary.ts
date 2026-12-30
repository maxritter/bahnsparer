import { cheapestUnderFilters, operatorTripMatchesFilters } from '../lib/filters.js'
import { connectionMatchesHiddenOperator } from '../lib/operator-registry.js'
import type { OperatorProvider, OperatorTrip } from '../lib/operators.js'
import type { CalendarCell, Connection, FareFilters, FareInterval } from '../lib/types.js'
import type { SummaryLeg } from './TripSummary.js'
import type { WatchDay } from './WatchCta.js'
import { cellOn } from './TripFlowDays.js'
import type { FlowLeg, LegKey } from './TripFlowTypes.js'

export interface SummaryContext {
	filters: FareFilters
	firstClass: boolean
	operators: OperatorProvider[]
	visibleIntervals: (intervals: FareInterval[]) => FareInterval[]
	dayOf: (key: LegKey) => string | undefined
	chosen: Partial<Record<LegKey, Connection>>
	chosenTrip: Partial<Record<LegKey, OperatorTrip>>
}

/** A cached day's own price, which stands in until its trains are loaded. */
const cachedDayPrice = (cell: CalendarCell | undefined, filters: FareFilters): number | null => {
	if (!cell?.fromCache || filters.hiddenOperators.length > 0) {
		return null
	}
	return typeof cell.price === 'number' ? cell.price : null
}

const summaryLegOf = (leg: FlowLeg, context: SummaryContext): SummaryLeg => {
	const { filters, operators } = context
	const isoDay = context.dayOf(leg.key)
	const cell = cellOn(leg, isoDay)
	const picked = context.chosen[leg.key] ?? null
	const best = cheapestUnderFilters(context.visibleIntervals(cell?.intervals ?? []), filters, context.firstClass)
	const pickedAllowed = picked !== null &&
		!connectionMatchesHiddenOperator(picked, operators, filters.hiddenOperators)
	const connection = pickedAllowed ? picked : best?.connection ?? null
	/*
	 * The stations the chosen connection was actually priced between.
	 *
	 * Resolved HERE, once, rather than at each of the summary's own uses:
	 * the booking link, the split check, the operator comparison and the
	 * journey it can track all read these two fields, and every one of them
	 * has to be about the journey the traveller picked. Absent - which is
	 * every search naming one station - this is the leg's own pair.
	 */
	const booked = connection?.endpoints ?? { origin: leg.origin, destination: leg.destination }
	const pickedTrip = context.chosenTrip[leg.key]
	const operatorTrip = pickedTrip &&
		!filters.hiddenOperators.includes(pickedTrip.providerId) &&
		operatorTripMatchesFilters(pickedTrip, filters)
		? pickedTrip
		: undefined
	return {
		key: leg.key,
		origin: booked.origin,
		destination: booked.destination,
		isoDay: isoDay ?? '',
		connection,
		operatorTrip,
		dayPrice: best?.price ?? cachedDayPrice(cell, filters),
	}
}

export const summaryLegsOf = (legs: FlowLeg[], context: SummaryContext): SummaryLeg[] =>
	legs.map(leg => summaryLegOf(leg, context))

const hasCompleteFare = (connection: Connection | null): boolean => {
	if (connection === null) {
		return false
	}
	return connection.price !== null && !connection.hasPartialPrice
}

const isReviewableLeg = (leg: SummaryLeg): boolean =>
	leg.isoDay !== '' && (leg.operatorTrip !== undefined || hasCompleteFare(leg.connection))

/** Every leg has a day and a complete fare: a finished answer worth rating. */
export const isReviewableSummary = (legs: SummaryLeg[]): boolean =>
	legs.length > 0 && legs.every(isReviewableLeg)

/**
 * What the two CHOSEN DAYS cost at their own cheapest, which is the only
 * figure comparable with `naiveTotal`.
 *
 * Not the chosen trains: picking a dearer departure raises that sum above the
 * naive one without the trip order having anything to do with it, and the
 * note underneath would then blame a chronology problem that does not exist.
 */
export const pairedDayTotal = (legs: SummaryLeg[]): number | null => legs.reduce<number | null>(
	(sum, leg) => (sum === null || typeof leg.dayPrice !== 'number' ? null : sum + leg.dayPrice),
	0,
)

/**
 * Only worth saying when the pairing itself changed the answer - that is,
 * when the two individually cheapest days are not a trip anyone can take.
 */
export const pairingRaisesTotal = (naive: number | null, paired: number | null): naive is number => {
	if (naive === null || paired === null) {
		return false
	}
	return paired > naive + 0.01
}

/** The chosen days as the summary offers to watch them (2026-08 design, P8). */
export const watchDaysOf = (summaryLegs: SummaryLeg[], legs: FlowLeg[]): WatchDay[] => summaryLegs.map(leg => ({
	leg: leg.key,
	isoDay: leg.isoDay,
	price: leg.dayPrice ?? leg.connection?.price ?? null,
	from: leg.origin.name,
	to: leg.destination.name,
	watched: legs.find(one => one.key === leg.key)?.watchedDays.has(leg.isoDay) ?? false,
}))
