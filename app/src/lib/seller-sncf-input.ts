// Decides whether an SNCF quote may be requested at all, and with which
// exact stations. Anything outside the measured direct-train case is blocked.

import { sellerStationsMatch, type SellerItineraryLeg, type SellerStationIdentity } from './seller-match.js'
import type { SellerProviderBlocker, SellerQuoteRequest } from './seller-quotes.js'
import type { SncfSearchInput, SncfSellerProviderOptions, SncfStationRecord } from './seller-sncf.js'
import { boundedText, stringValue, validInstant } from './seller-sncf-json.js'
import { SNCF_STATION_ID } from './seller-sncf-values.js'
import type { Traveller } from './types.js'

type Resolve = SncfSellerProviderOptions['resolveRequestStation']
type BlockerCode = SellerProviderBlocker['code']
type LegWithStations = SellerItineraryLeg & { origin: SellerStationIdentity, destination: SellerStationIdentity }

export interface PreparedInput {
	blocker: SellerProviderBlocker | null
	input: SncfSearchInput | null
}

const validIsoDay = (value: string): boolean => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		return false
	}
	const parsed = Date.parse(`${value}T00:00:00Z`)
	return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

const stationRecord = (value: SncfStationRecord | null): SncfStationRecord | null => {
	if (!value || !SNCF_STATION_ID.test(value.id)) {
		return null
	}
	const searchLabel = boundedText(stringValue(value.searchLabel))
	const resultLabel = boundedText(stringValue(value.resultLabel))
	return searchLabel && resultLabel ? { id: value.id, searchLabel, resultLabel } : null
}

const resolvedStation = (resolve: Resolve, station: SellerStationIdentity): SncfStationRecord | null => {
	try {
		return stationRecord(resolve(station))
	} catch {
		return null
	}
}

const adultAgeSupported = (age: number | undefined): boolean => {
	if (age === undefined) {
		return true
	}
	return Number.isInteger(age) && age >= 30 && age <= 59
}

const travellerSupported = (traveller: Traveller | undefined): boolean => {
	if (traveller?.type !== 'ERWACHSENER' || !adultAgeSupported(traveller.age)) {
		return false
	}
	return traveller.bahncard === null && traveller.deutschlandTicket !== true
}

const oneSupportedAdult = (request: SellerQuoteRequest): boolean =>
	request.travellers.length === 1 && travellerSupported(request.travellers[0])

const requestBlocker = (request: SellerQuoteRequest): BlockerCode | null => {
	if (!validIsoDay(request.isoDay)) {
		return 'day'
	}
	if (!oneSupportedAdult(request)) {
		return 'party'
	}
	return request.bikeCarriage ? 'add-on' : null
}

const hasStations = (leg: SellerItineraryLeg): leg is LegWithStations =>
	leg.mode === 'rail' && Boolean(leg.origin) && Boolean(leg.destination)

/** Departure and arrival are valid, ordered and both on the requested day. */
const legTimesSupported = (leg: SellerItineraryLeg, isoDay: string): boolean => {
	const { departure, arrival } = leg
	if (!validInstant(departure) || !validInstant(arrival)) {
		return false
	}
	if (Date.parse(arrival) <= Date.parse(departure)) {
		return false
	}
	return departure.slice(0, 10) === isoDay && arrival.slice(0, 10) === isoDay
}

const legTrainNamed = (leg: SellerItineraryLeg): boolean =>
	stringValue(leg.trainCategory) !== null && stringValue(leg.trainNumber) !== null

const legMatchesRequest = (leg: LegWithStations, request: SellerQuoteRequest): boolean =>
	sellerStationsMatch(leg.origin, request.origin) && sellerStationsMatch(leg.destination, request.destination)

const legStationsResolve = (
	leg: LegWithStations,
	resolve: Resolve,
	origin: SncfStationRecord,
	destination: SncfStationRecord,
): boolean =>
	resolvedStation(resolve, leg.origin)?.id === origin.id &&
	resolvedStation(resolve, leg.destination)?.id === destination.id

const departureHourSupported = (departure: string | null): boolean => {
	const localHour = Number(departure?.slice(11, 13))
	return Number.isInteger(localHour) && localHour >= 4 && localHour <= 23
}

const legSupported = (
	request: SellerQuoteRequest,
	resolve: Resolve,
	origin: SncfStationRecord,
	destination: SncfStationRecord,
): boolean => {
	const leg = request.itinerary.legs.length === 1 ? request.itinerary.legs[0] : undefined
	if (!leg || !hasStations(leg)) {
		return false
	}
	if (!legTimesSupported(leg, request.isoDay) || !legTrainNamed(leg) || !legMatchesRequest(leg, request)) {
		return false
	}
	return legStationsResolve(leg, resolve, origin, destination) && departureHourSupported(leg.departure)
}

const blocked = (code: BlockerCode): PreparedInput => ({ blocker: { code, reason: null }, input: null })

export const preparedInput = (request: SellerQuoteRequest, resolve: Resolve): PreparedInput => {
	const blocker = requestBlocker(request)
	if (blocker) {
		return blocked(blocker)
	}
	const origin = resolvedStation(resolve, request.origin)
	const destination = resolvedStation(resolve, request.destination)
	if (!origin || !destination) {
		return blocked('route')
	}
	if (!legSupported(request, resolve, origin, destination)) {
		return blocked('itinerary')
	}
	return { blocker: null, input: { request, origin, destination } }
}
