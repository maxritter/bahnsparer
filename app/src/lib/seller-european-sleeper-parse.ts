import type { SellerItineraryLeg } from './seller-match.js'
import {
	booleanValue, finiteNumber, LOCAL_DATE_TIME, matchingString, objectValue, onlyOne,
	samePassengerTypes, STATION_ID, stringValue, trainNumbersMatch, validInstant, validIsoDay,
	type ParsedTrip, type PreparedRequest,
} from './seller-european-sleeper-shared.js'

const ROUTE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export interface ParsedTripResult {
	valid: boolean
	trip: ParsedTrip | null
}

/** A structurally valid outward search result before it is matched to the selected leg. */
interface TripCandidate {
	trip: Record<string, unknown>
	routeId: string
	departureTime: string
	arrivalTime: string
	travelDate: string
	trainNumber: string
	fromLocationId: string
	toLocationId: string
	bookable: boolean
}

const INVALID: ParsedTripResult = { valid: false, trip: null }
const NO_MATCH: ParsedTripResult = { valid: true, trip: null }

const localMinute = (value: string | null): string | null =>
	value && validInstant(value) ? value.slice(0, 16) : null

const actualLocation = (
	trip: Record<string, unknown>,
	key: 'alternativeFromId' | 'alternativeToId',
	fallback: string,
): string | null => {
	const mapped = stringValue(objectValue(trip.detourInfo)?.[key])
	const value = mapped ?? fallback
	return STATION_ID.test(value) ? value : null
}

const validGroup = (group: Record<string, unknown> | null): group is Record<string, unknown> & { searchResultOutward: unknown[] } =>
	Array.isArray(group?.searchResultOutward) && Array.isArray(group.searchResultReturn)

/** Every group must be well formed; their outward results are matched together. */
const outwardResults = (data: unknown): unknown[] | null => {
	const root = objectValue(data)
	if (!Array.isArray(root?.routeSearchResults)) {
		return null
	}
	const groups = root.routeSearchResults.map(objectValue)
	return groups.every(validGroup) ? groups.flatMap(group => group.searchResultOutward) : null
}

const partyMatchesRequest = (trip: Record<string, unknown>, prepared: PreparedRequest): boolean =>
	samePassengerTypes(trip.passengerTypes, prepared.search.passengerTypes) &&
	finiteNumber(trip.bicycleCount) === prepared.search.bicycleCount

const tripCandidate = (result: Record<string, unknown>, prepared: PreparedRequest): TripCandidate | null => {
	const trip = objectValue(result.trip)
	if (!trip || !partyMatchesRequest(trip, prepared)) {
		return null
	}
	const routeId = matchingString(result.routeId, ROUTE_ID)
	const departureTime = matchingString(result.departureDateTime, LOCAL_DATE_TIME)
	const arrivalTime = matchingString(trip.arrivalTime, LOCAL_DATE_TIME)
	const travelDate = stringValue(trip.travelDate)
	if (!routeId || !departureTime || !arrivalTime || !travelDate) {
		return null
	}
	const trainNumber = stringValue(trip.trainNumber)
	const fromLocationId = stringValue(trip.fromLocationId)
	const toLocationId = stringValue(trip.toLocationId)
	const bookable = booleanValue(trip.bookable)
	if (!trainNumber || !fromLocationId || !toLocationId || bookable === null) {
		return null
	}
	return validIsoDay(travelDate)
		? { trip, routeId, departureTime, arrivalTime, travelDate, trainNumber, fromLocationId, toLocationId, bookable }
		: null
}

const searchStationsMatch = (candidate: TripCandidate, prepared: PreparedRequest): boolean =>
	candidate.fromLocationId === prepared.origin.searchId &&
	candidate.toLocationId === prepared.destination.searchId

const scheduleMatches = (candidate: TripCandidate, leg: SellerItineraryLeg): boolean =>
	candidate.departureTime.slice(0, 16) === localMinute(leg.departure) &&
	candidate.arrivalTime.slice(0, 16) === localMinute(leg.arrival) &&
	trainNumbersMatch(candidate.trainNumber, leg)

interface TripMatchContext {
	leg: SellerItineraryLeg
	isoDay: string
	prepared: PreparedRequest
}

const matchedTrip = (candidate: TripCandidate, { leg, isoDay, prepared }: TripMatchContext): ParsedTrip | null => {
	if (!candidate.bookable || candidate.travelDate !== isoDay || !searchStationsMatch(candidate, prepared)) {
		return null
	}
	const actualFromLocationId = actualLocation(candidate.trip, 'alternativeFromId', candidate.fromLocationId)
	const actualToLocationId = actualLocation(candidate.trip, 'alternativeToId', candidate.toLocationId)
	if (!actualFromLocationId || !actualToLocationId) {
		return null
	}
	const actualStationsMatch = prepared.origin.actualIds.includes(actualFromLocationId) &&
		prepared.destination.actualIds.includes(actualToLocationId)
	if (!actualStationsMatch || !scheduleMatches(candidate, leg)) {
		return null
	}
	return {
		routeId: candidate.routeId,
		trainNumber: candidate.trainNumber,
		travelDate: candidate.travelDate,
		departureTime: candidate.departureTime,
		arrivalTime: candidate.arrivalTime,
		actualFromLocationId,
		actualToLocationId,
	}
}

/** Results without a trip are skipped; a malformed result invalidates the whole response. */
const resultOutcome = (resultValue: unknown, context: TripMatchContext): ParsedTripResult => {
	const result = objectValue(resultValue)
	if (!result) {
		return INVALID
	}
	if (result.trip === null) {
		return NO_MATCH
	}
	const candidate = tripCandidate(result, context.prepared)
	return candidate ? { valid: true, trip: matchedTrip(candidate, context) } : INVALID
}

/** Find the single bookable train that is exactly the selected leg; malformed data fails closed. */
export const parseTrip = (
	data: unknown,
	leg: SellerItineraryLeg | undefined,
	isoDay: string,
	prepared: PreparedRequest,
): ParsedTripResult => {
	const results = outwardResults(data)
	if (!results || !leg) {
		return INVALID
	}
	const outcomes = results.map(result => resultOutcome(result, { leg, isoDay, prepared }))
	if (outcomes.some(outcome => !outcome.valid)) {
		return INVALID
	}
	return { valid: true, trip: onlyOne(outcomes.flatMap(outcome => outcome.trip ? [outcome.trip] : [])) }
}
