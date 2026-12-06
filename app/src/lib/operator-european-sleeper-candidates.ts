// Parse European Sleeper's route search into bookable outward candidates.

import { sellerExplicitInstant } from './seller-request.js'
import type { ResolvedEuropeanSleeperOperatorStation } from './operator-european-sleeper-stations.js'

const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/

export interface EuropeanSleeperCandidate {
	routeId: string
	trainNumber: string
	departure: string
	arrival: string
	actualOriginId: string
	actualDestinationId: string
}

/** The requested end stations a candidate must leave from and arrive at. */
export interface EuropeanSleeperCandidateRoute {
	from: ResolvedEuropeanSleeperOperatorStation
	to: ResolvedEuropeanSleeperOperatorStation
}

export const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const finiteNumber = (value: unknown): number | null =>
	typeof value === 'number' && Number.isFinite(value) ? value : null

const actualLocation = (
	trip: Record<string, unknown>,
	key: 'alternativeFromId' | 'alternativeToId',
	fallback: string,
): string => stringValue(objectValue(trip.detourInfo)?.[key]) ?? fallback

const INCOMPLETE_TRIP = 'European Sleeper lieferte eine unvollst\u00e4ndige Verbindung'

interface EuropeanSleeperTripFields {
	trip: Record<string, unknown>
	routeId: string
	departure: string
	arrival: string
	trainNumber: string
	travelDate: string
	fromLocationId: string
	toLocationId: string
}

const requiredText = (value: unknown): string => {
	const text = stringValue(value)
	if (text === null) {
		throw new Error(INCOMPLETE_TRIP)
	}
	return text
}

const requiredLocalDateTime = (value: unknown): string => {
	const text = requiredText(value)
	if (!LOCAL_DATE_TIME.test(text)) {
		throw new Error(INCOMPLETE_TRIP)
	}
	return text
}

const singleAdultPassenger = (passengerTypes: unknown): boolean =>
	Array.isArray(passengerTypes) && passengerTypes.length === 1 && passengerTypes[0] === 72

const completeTripShape = (trip: Record<string, unknown>): boolean =>
	typeof trip.bookable === 'boolean' &&
	singleAdultPassenger(trip.passengerTypes) &&
	finiteNumber(trip.bicycleCount) === 0

const tripFields = (result: Record<string, unknown>): EuropeanSleeperTripFields => {
	const trip = objectValue(result.trip)
	if (!trip || !completeTripShape(trip)) {
		throw new Error(INCOMPLETE_TRIP)
	}
	return {
		trip,
		routeId: requiredText(result.routeId),
		departure: requiredLocalDateTime(result.departureDateTime),
		arrival: requiredLocalDateTime(trip.arrivalTime),
		trainNumber: requiredText(trip.trainNumber),
		travelDate: requiredText(trip.travelDate),
		fromLocationId: requiredText(trip.fromLocationId),
		toLocationId: requiredText(trip.toLocationId),
	}
}

const endpointMatches = (
	station: ResolvedEuropeanSleeperOperatorStation,
	searchId: string,
	actualId: string,
): boolean => searchId === station.searchId && station.actualIds.includes(actualId)

const candidateFrom = (
	resultValue: unknown,
	route: EuropeanSleeperCandidateRoute,
	isoDay: string,
): EuropeanSleeperCandidate | null => {
	const result = objectValue(resultValue)
	if (!result) {
		throw new Error('European Sleeper lieferte eine ung\u00fcltige Verbindung')
	}
	if (result.trip === null) {
		return null
	}
	const fields = tripFields(result)
	const actualOriginId = actualLocation(fields.trip, 'alternativeFromId', fields.fromLocationId)
	const actualDestinationId = actualLocation(fields.trip, 'alternativeToId', fields.toLocationId)
	const bookableOnDay = fields.trip.bookable === true && fields.travelDate === isoDay
	if (!bookableOnDay ||
		!endpointMatches(route.from, fields.fromLocationId, actualOriginId) ||
		!endpointMatches(route.to, fields.toLocationId, actualDestinationId)) {
		return null
	}
	const departure = sellerExplicitInstant(fields.departure)
	const arrival = sellerExplicitInstant(fields.arrival)
	if (!departure || !arrival || Date.parse(arrival) <= Date.parse(departure)) {
		throw new Error('European Sleeper lieferte ung\u00fcltige Fahrzeiten')
	}
	return {
		routeId: fields.routeId,
		trainNumber: fields.trainNumber,
		departure,
		arrival,
		actualOriginId,
		actualDestinationId,
	}
}

const searchGroups = (body: string): unknown[] => {
	let data: unknown
	try {
		data = JSON.parse(body) as unknown
	} catch {
		throw new Error('European Sleeper lieferte keine lesbare Verbindungsliste')
	}
	const root = objectValue(data)
	if (!root || !Array.isArray(root.routeSearchResults)) {
		throw new Error('European Sleeper lieferte keine vollst\u00e4ndige Verbindungsliste')
	}
	return root.routeSearchResults
}

const outwardResults = (groupValue: unknown): unknown[] => {
	const group = objectValue(groupValue)
	if (!group || !Array.isArray(group.searchResultOutward) ||
		!Array.isArray(group.searchResultReturn)) {
		throw new Error('European Sleeper lieferte eine unvollst\u00e4ndige Verbindungsliste')
	}
	return group.searchResultOutward
}

export const candidatesFrom = (
	body: string,
	route: EuropeanSleeperCandidateRoute,
	isoDay: string,
): EuropeanSleeperCandidate[] => {
	const candidates: EuropeanSleeperCandidate[] = []
	for (const groupValue of searchGroups(body)) {
		for (const resultValue of outwardResults(groupValue)) {
			const candidate = candidateFrom(resultValue, route, isoDay)
			if (candidate) {
				candidates.push(candidate)
			}
		}
	}
	return candidates
}
