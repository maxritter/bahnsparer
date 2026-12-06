import { sellerStationsMatch, type SellerItineraryLeg, type SellerStationIdentity } from './seller-match.js'
import type { SellerProviderBlocker, SellerQuoteRequest } from './seller-quotes.js'
import type {
	EuropeanSleeperSellerProviderOptions, EuropeanSleeperStationRecord,
} from './seller-european-sleeper.js'
import {
	STATION_ID, stringValue, validInstant, validIsoDay, type PreparedRequest,
} from './seller-european-sleeper-shared.js'

const validActualIds = (ids: readonly string[]): boolean =>
	Array.isArray(ids) && ids.length > 0 && ids.every(id => STATION_ID.test(id))

const stationRecord = (
	value: EuropeanSleeperStationRecord | null,
): EuropeanSleeperStationRecord | null => {
	if (!value || !STATION_ID.test(value.searchId) || !stringValue(value.name) || !validActualIds(value.actualIds)) {
		return null
	}
	return {
		searchId: value.searchId,
		actualIds: [...new Set(value.actualIds)],
		name: value.name.trim(),
	}
}

const resolvedStation = (
	resolve: EuropeanSleeperSellerProviderOptions['resolveStation'],
	station: SellerStationIdentity,
): EuropeanSleeperStationRecord | null => {
	try {
		return stationRecord(resolve(station))
	} catch {
		return null
	}
}

const supportedAge = (age: number | undefined): boolean =>
	age === undefined || (Number.isInteger(age) && age >= 12 && age <= 99)

const oneSupportedAdult = (request: SellerQuoteRequest): boolean => {
	if (request.travellers.length !== 1) {
		return false
	}
	const traveller = request.travellers[0]
	return traveller?.type === 'ERWACHSENER' && supportedAge(traveller.age) &&
		traveller.bahncard === null && traveller.deutschlandTicket !== true
}

/** Day, class, party and add-on limits that need no station lookup. */
const requestBlocker = (request: SellerQuoteRequest): SellerProviderBlocker['code'] | null => {
	if (!validIsoDay(request.isoDay)) {
		return 'day'
	}
	if (request.travelClass !== 'second') {
		return 'travel-class'
	}
	if (!oneSupportedAdult(request)) {
		return 'party'
	}
	return request.bikeCarriage ? 'add-on' : null
}

const legScheduleMatches = (leg: SellerItineraryLeg, isoDay: string): boolean => {
	if (!validInstant(leg.departure) || !validInstant(leg.arrival)) {
		return false
	}
	return Date.parse(leg.arrival) > Date.parse(leg.departure) && leg.departure.slice(0, 10) === isoDay
}

const legTrainKnown = (leg: SellerItineraryLeg): boolean =>
	stringValue(leg.trainCategory) !== null && stringValue(leg.trainNumber) !== null

const legStationsMatch = (leg: SellerItineraryLeg, request: SellerQuoteRequest): boolean =>
	sellerStationsMatch(leg.origin, request.origin) &&
	sellerStationsMatch(leg.destination, request.destination)

/** European Sleeper sells one direct night train; the selection must be exactly that leg. */
const singleLegMatches = (request: SellerQuoteRequest): boolean => {
	const leg = request.itinerary.legs[0]
	if (request.itinerary.legs.length !== 1 || leg?.mode !== 'rail') {
		return false
	}
	return legScheduleMatches(leg, request.isoDay) && legTrainKnown(leg) && legStationsMatch(leg, request)
}

const blocked = (
	code: SellerProviderBlocker['code'],
): { blocker: SellerProviderBlocker, prepared: null } => ({ blocker: { code, reason: null }, prepared: null })

/** Block unsupported requests before any network call and build the exact search body. */
export const prepareRequest = (
	request: SellerQuoteRequest,
	resolve: EuropeanSleeperSellerProviderOptions['resolveStation'],
): { blocker: SellerProviderBlocker | null, prepared: PreparedRequest | null } => {
	const blocker = requestBlocker(request)
	if (blocker) {
		return blocked(blocker)
	}
	const origin = resolvedStation(resolve, request.origin)
	const destination = resolvedStation(resolve, request.destination)
	if (!origin || !destination || origin.searchId === destination.searchId) {
		return blocked('route')
	}
	if (!singleLegMatches(request)) {
		return blocked('itinerary')
	}
	return {
		blocker: null,
		prepared: {
			origin,
			destination,
			search: {
				fromLocationId: origin.searchId,
				toLocationId: destination.searchId,
				departureDate: request.isoDay,
				passengerTypes: [72],
				bicycleCount: 0,
				petsCount: 0,
			},
		},
	}
}
