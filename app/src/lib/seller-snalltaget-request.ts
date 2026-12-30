import { sellerStationsMatch, type SellerStationIdentity } from './seller-match.js'
import type { SellerProviderBlocker, SellerQuoteRequest } from './seller-quotes.js'
import type {
	SnalltagetSearchRequest, SnalltagetSellerProviderOptions, SnalltagetStationRecord,
} from './seller-snalltaget.js'
import { UIC, stringValue } from './seller-snalltaget-values.js'

const ISO_INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
const MAX_SEARCH_VALUE_LENGTH = 80
const MAX_STATION_NAME_LENGTH = 180
const MIN_ADULT_AGE = 26
const MAX_ADULT_AGE = 64
export const MAX_SNALLTAGET_PASSENGERS = 6

export interface PreparedRequest {
	origin: SnalltagetStationRecord
	destination: SnalltagetStationRecord
	search: SnalltagetSearchRequest
}

type ResolveStation = SnalltagetSellerProviderOptions['resolveStation']
type RequestedLeg = SellerQuoteRequest['itinerary']['legs'][number]

const validIsoDay = (value: string): boolean => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		return false
	}
	const parsed = Date.parse(`${value}T00:00:00Z`)
	return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

const validInstant = (value: string | null): value is string =>
	value !== null && ISO_INSTANT.test(value) && Number.isFinite(Date.parse(value))

const stationRecord = (value: SnalltagetStationRecord | null): SnalltagetStationRecord | null => {
	const searchValue = value && stringValue(value.searchValue)
	const name = value && stringValue(value.name)
	if (!value || !searchValue || !name || !UIC.test(value.uicCode)) {
		return null
	}
	return searchValue.length <= MAX_SEARCH_VALUE_LENGTH && name.length <= MAX_STATION_NAME_LENGTH
		? { searchValue, uicCode: value.uicCode, name }
		: null
}

const resolvedStation = (
	resolve: ResolveStation,
	station: SellerStationIdentity,
): SnalltagetStationRecord | null => {
	try {
		return stationRecord(resolve(station))
	} catch {
		return null
	}
}

export const supportedSnalltagetAdultAge = (age: number | undefined): boolean =>
	age === undefined || (Number.isInteger(age) && age >= MIN_ADULT_AGE && age <= MAX_ADULT_AGE)

const supportedAdults = (request: SellerQuoteRequest): boolean => {
	if (request.travellers.length < 1 || request.travellers.length > MAX_SNALLTAGET_PASSENGERS) {
		return false
	}
	return request.travellers.every(traveller =>
		traveller.type === 'ERWACHSENER' &&
		supportedSnalltagetAdultAge(traveller.age) &&
		traveller.bahncard === null &&
		traveller.deutschlandTicket !== true)
}

type BlockerCode = SellerProviderBlocker['code']

const REQUEST_BLOCKERS: readonly (readonly [(request: SellerQuoteRequest) => boolean, BlockerCode])[] = [
	[request => !validIsoDay(request.isoDay), 'day'],
	[request => request.travelClass !== 'second' && request.travelClass !== 'first', 'travel-class'],
	[request => !supportedAdults(request), 'party'],
	[request => request.bikeCarriage, 'add-on'],
]

const legTimesAreValid = ({ departure, arrival }: RequestedLeg, isoDay: string): boolean => {
	if (!validInstant(departure) || !validInstant(arrival)) {
		return false
	}
	return Date.parse(arrival) > Date.parse(departure) && departure.slice(0, 10) === isoDay
}

const legIsNamedRail = (leg: RequestedLeg): boolean =>
	leg.mode === 'rail' && stringValue(leg.trainCategory) !== null && stringValue(leg.trainNumber) !== null

interface StationScope {
	resolve: ResolveStation
	requested: SellerStationIdentity
	expected: SnalltagetStationRecord
}

const legStationMatches = (station: SellerStationIdentity | null, scope: StationScope): boolean =>
	station !== null && sellerStationsMatch(station, scope.requested) &&
	resolvedStation(scope.resolve, station)?.uicCode === scope.expected.uicCode

interface RouteStations {
	origin: SnalltagetStationRecord
	destination: SnalltagetStationRecord
}

const itineraryIsSupported = (
	request: SellerQuoteRequest,
	resolve: ResolveStation,
	{ origin, destination }: RouteStations,
): boolean => {
	const leg = request.itinerary.legs[0]
	if (request.itinerary.legs.length !== 1 || leg === undefined) {
		return false
	}
	return legIsNamedRail(leg) && legTimesAreValid(leg, request.isoDay) &&
		legStationMatches(leg.origin, { resolve, requested: request.origin, expected: origin }) &&
		legStationMatches(leg.destination, { resolve, requested: request.destination, expected: destination })
}

const blocked = (code: BlockerCode): { blocker: SellerProviderBlocker, prepared: null } =>
	({ blocker: { code, reason: null }, prepared: null })

/** Check the request against Snalltåget's supported scope and build its search body. */
export const prepareRequest = (
	request: SellerQuoteRequest,
	resolve: ResolveStation,
): { blocker: SellerProviderBlocker | null, prepared: PreparedRequest | null } => {
	const requestBlocker = REQUEST_BLOCKERS.find(([blocks]) => blocks(request))
	if (requestBlocker) {
		return blocked(requestBlocker[1])
	}
	const origin = resolvedStation(resolve, request.origin)
	const destination = resolvedStation(resolve, request.destination)
	if (!origin || !destination || origin.uicCode === destination.uicCode) {
		return blocked('route')
	}
	if (!itineraryIsSupported(request, resolve, { origin, destination })) {
		return blocked('itinerary')
	}
	return {
		blocker: null,
		prepared: {
			origin,
			destination,
			search: {
				origin: origin.searchValue,
				destination: destination.searchValue,
				departure: request.isoDay,
				oppositedate: null,
				passengers: request.travellers.map(() => ({ type: 'AD' as const })),
				travelWithpet: false,
			},
		},
	}
}
