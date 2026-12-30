import { isOvernight, minutesIntoDay, MINUTE_MS } from './filters-format.js'
import type { OperatorTrip } from './operators.js'
import type { FareFilters } from './types.js'

const HOUR_MS = 3_600_000

const notOver = (value: number, limit: number): boolean =>
	Number.isNaN(value) || Number.isNaN(limit) || value <= limit

const notUnder = (value: number, limit: number): boolean =>
	Number.isNaN(value) || Number.isNaN(limit) || value >= limit

const validTimestamp = (value: string): boolean =>
	value.length > 0 && Number.isFinite(Date.parse(value))

const hasValidTimes = (trip: OperatorTrip): boolean =>
	trip.durationMs > 0 && validTimestamp(trip.departure) && validTimestamp(trip.arrival)

const hasDepartureWindow = (filters: FareFilters): boolean =>
	filters.departureAfterMinutes !== null || filters.departureBeforeMinutes !== null

const hasArrivalWindow = (filters: FareFilters): boolean =>
	filters.arrivalAfterMinutes !== null || filters.arrivalBeforeMinutes !== null

const hasTimeWindow = (filters: FareFilters): boolean =>
	hasDepartureWindow(filters) || hasArrivalWindow(filters)

const needsTimes = (filters: FareFilters): boolean =>
	filters.maxDurationHours !== null || filters.overnight !== 'any' || hasTimeWindow(filters)

type OperatorCheck = (trip: OperatorTrip, filters: FareFilters) => boolean

const hasRequiredTimes: OperatorCheck = (trip, filters) =>
	!needsTimes(filters) || hasValidTimes(trip)

const withinMaxDuration: OperatorCheck = (trip, filters) =>
	filters.maxDurationHours === null || notOver(trip.durationMs, filters.maxDurationHours * HOUR_MS)

const withinDepartureWindow: OperatorCheck = (trip, filters) => {
	const departureMinutes = minutesIntoDay(trip.departure)
	if (filters.departureAfterMinutes !== null && departureMinutes < filters.departureAfterMinutes) {
		return false
	}
	return filters.departureBeforeMinutes === null || notOver(departureMinutes, filters.departureBeforeMinutes)
}

const arrivesAfterEarliest: OperatorCheck = (trip, filters) =>
	filters.arrivalAfterMinutes === null || notUnder(minutesIntoDay(trip.arrival), filters.arrivalAfterMinutes)

const arrivesBeforeLatest: OperatorCheck = (trip, filters) => {
	if (filters.arrivalBeforeMinutes === null) {
		return true
	}
	const arrivalMinutes = minutesIntoDay(trip.arrival)
	const spansMidnight = Date.parse(trip.arrival) - Date.parse(trip.departure) > 0 &&
		arrivalMinutes < minutesIntoDay(trip.departure)
	return !(spansMidnight || arrivalMinutes > filters.arrivalBeforeMinutes)
}

const passesOvernightFilter: OperatorCheck = (trip, filters) => {
	if (filters.overnight === 'exclude') {
		return !isOvernight(trip)
	}
	return filters.overnight !== 'only' || isOvernight(trip)
}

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

const withinMaxTransferWait: OperatorCheck = (trip, filters) =>
	filters.maxTransferWaitMinutes === null ||
	notOver(operatorTransferWaitMinutes(trip), filters.maxTransferWaitMinutes)

const OPERATOR_CHECKS: readonly OperatorCheck[] = [
	hasRequiredTimes,
	withinMaxDuration,
	withinDepartureWindow,
	arrivesAfterEarliest,
	arrivesBeforeLatest,
	passesOvernightFilter,
	withinMaxTransferWait,
]

/**
 * Whether a competing operator's departure satisfies the filters that apply to
 * it: time windows, maximum duration, overnight choice and transfer waits.
 * Used by both calendar scans and background price watches so an excluded
 * early-morning or late-night provider trip never wins a day or fires an alert.
 */
export const operatorTripMatchesFilters = (trip: OperatorTrip, filters: FareFilters): boolean =>
	OPERATOR_CHECKS.every(check => check(trip, filters))
