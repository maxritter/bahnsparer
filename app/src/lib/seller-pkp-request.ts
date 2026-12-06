import { sellerStationsMatch } from './seller-match.js'
import type { SellerProviderBlocker, SellerQuoteRequest } from './seller-quotes.js'
import type { PkpSellerProviderOptions, PkpStationRecord } from './seller-pkp.js'
import { ISO_INSTANT, stringValue } from './seller-pkp-values.js'

const BOOKING_ENDPOINT = 'https://ebilet.intercity.pl/polaczenia-miedzynarodowe'
const ADULT_MIN_AGE = 27
const ADULT_MAX_AGE = 64

type PkpTraveller = SellerQuoteRequest['travellers'][number]
type RequestLeg = SellerQuoteRequest['itinerary']['legs'][number]
export type StationResolver = PkpSellerProviderOptions['resolveRequestStation']

const adultAge = (age: number | undefined): boolean =>
	age === undefined || (Number.isInteger(age) && age >= ADULT_MIN_AGE && age <= ADULT_MAX_AGE)

/** One full-fare adult without BahnCard or Deutschlandticket, as PKP's anonymous fare assumes. */
export const fullFareAdult = (traveller: PkpTraveller | undefined): boolean =>
	traveller?.type === 'ERWACHSENER' &&
	adultAge(traveller.age) &&
	traveller.bahncard === null &&
	traveller.deutschlandTicket !== true

const oneSupportedAdult = (request: SellerQuoteRequest): boolean =>
	request.travellers.length === 1 && fullFareAdult(request.travellers[0])

const knownInstant = (value: string | null): boolean => value !== null && ISO_INSTANT.test(value)

const legStationsResolve = (leg: RequestLeg, resolve: StationResolver): boolean =>
	leg.origin !== null && leg.destination !== null &&
	resolve(leg.origin) !== null && resolve(leg.destination) !== null

const legTrainKnown = (leg: RequestLeg): boolean =>
	knownInstant(leg.departure) && knownInstant(leg.arrival) &&
	stringValue(leg.trainCategory) !== null && stringValue(leg.trainNumber) !== null

const legIsComplete = (leg: RequestLeg, resolve: StationResolver): boolean =>
	leg.mode === 'rail' && legStationsResolve(leg, resolve) && legTrainKnown(leg)

const itineraryEndsMatch = (request: SellerQuoteRequest): boolean => {
	const first = request.itinerary.legs[0]
	const last = request.itinerary.legs.at(-1)
	if (!first || !last) {
		return false
	}
	return sellerStationsMatch(first.origin, request.origin) &&
		sellerStationsMatch(last.destination, request.destination)
}

const requestLegsAreComplete = (request: SellerQuoteRequest, resolve: StationResolver): boolean =>
	itineraryEndsMatch(request) && request.itinerary.legs.every(leg => legIsComplete(leg, resolve))

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

/** Ordered request checks; the first failing one names the blocker. */
const REQUEST_GATES: ReadonlyArray<readonly [
	SellerProviderBlocker['code'],
	(request: SellerQuoteRequest, resolve: StationResolver) => boolean,
]> = [
	['day', request => ISO_DAY.test(request.isoDay)],
	['travel-class', request => request.travelClass === 'second'],
	['party', oneSupportedAdult],
	['add-on', request => !request.bikeCarriage],
	['route', (request, resolve) => resolve(request.origin) !== null && resolve(request.destination) !== null],
	['itinerary', requestLegsAreComplete],
	['day', request => request.itinerary.legs[0]?.departure?.slice(0, 10) === request.isoDay],
]

/** The first reason PKP cannot price this exact request, or null. */
export const blocksRequest = (
	request: SellerQuoteRequest,
	resolve: StationResolver,
): SellerProviderBlocker | null => {
	const failed = REQUEST_GATES.find(([, passes]) => !passes(request, resolve))
	return failed ? { code: failed[0], reason: null } : null
}

/** PKP's own international search link for the request's first departure. */
export const bookingLink = (
	request: SellerQuoteRequest,
	origin: PkpStationRecord,
	destination: PkpStationRecord,
): string | null => {
	const departure = request.itinerary.legs[0]?.departure
	if (!departure || !ISO_INSTANT.test(departure)) {
		return null
	}
	const time = departure.slice(11, 16)
	if (!/^\d{2}:\d{2}$/.test(time)) {
		return null
	}
	return `${BOOKING_ENDPOINT}?dwyj=${encodeURIComponent(request.isoDay)}` +
		`&swyj=${origin.uicCode}&sprzy=${destination.uicCode}` +
		`&time=${encodeURIComponent(time)}&przy=0&sprzez=` +
		'&ticket100=1010&ticket50=&polbez=0'
}
