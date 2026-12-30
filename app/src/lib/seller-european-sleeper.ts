import type { SellerStationIdentity } from './seller-match.js'
import { availabilityOffer, type AvailabilityOffer } from './seller-european-sleeper-availability.js'
import { parseTrip } from './seller-european-sleeper-parse.js'
import { prepareRequest } from './seller-european-sleeper-prepare.js'
import {
	EASY_NIGHT, type EuropeanSleeperPassengerType, type EuropeanSleeperPlaceGroupKey,
	type EuropeanSleeperPlaceTypeKey, type ParsedTrip, type PreparedRequest,
} from './seller-european-sleeper-shared.js'
import type {
	SellerFareQuote, SellerFareTerms, SellerProviderFailure,
	SellerQuoteProvider, SellerQuoteRequest, SellerQuoteResult,
} from './seller-quotes.js'
import type { Transport } from './types.js'

export const EUROPEAN_SLEEPER_SELLER_ID = 'european-sleeper'
export const EUROPEAN_SLEEPER_SEARCH_ENDPOINT =
	'https://europeansleeperprod-api.azurewebsites.net/api/search/trains'
export const EUROPEAN_SLEEPER_AVAILABILITY_ENDPOINT =
	'https://europeansleeperprod-api.azurewebsites.net/api/search/availability'

const BOOKING_ORIGIN = 'https://booking.europeansleeper.eu'
const BROWSER_USER_AGENT =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
	'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const SELLER_NAME = 'European Sleeper'
const CHALLENGE_PAGE = /captcha|access denied|verify you are human|challenge/i
const INVALID_RESPONSE = 'invalid-response'

/** A booking-search station plus every actual stop it may map to on the selected date. */
export interface EuropeanSleeperStationRecord {
	searchId: string
	actualIds: readonly string[]
	name: string
}

/** A verified fare-bound handoff prepared by the local European Sleeper flow. */
export interface EuropeanSleeperExactBookingLink {
	href: string
	precision: 'fare'
	automation: 'same-origin-webview'
}

/** Read-only quote evidence retained for a fresh exact handoff. */
export interface EuropeanSleeperExactBookingContext {
	request: SellerQuoteRequest
	searchRequest: EuropeanSleeperSearchRequest
	routeId: string
	trainNumber: string
	travelDate: string
	departureTime: string
	arrivalTime: string
	actualFromLocationId: string
	actualToLocationId: string
	placeTypeKey: EuropeanSleeperPlaceTypeKey
	placeTypeGroupKey?: EuropeanSleeperPlaceGroupKey
	fareId: 'easy-night'
	fareName: 'Easy Night'
	totalEur: number
}

export type EuropeanSleeperExactBookingResolver = (
	context: EuropeanSleeperExactBookingContext,
) => Promise<EuropeanSleeperExactBookingLink | null>

/** Dependencies for European Sleeper's anonymous read-only seller API. */
export interface EuropeanSleeperSellerProviderOptions {
	transport: Transport
	resolveStation (station: SellerStationIdentity): EuropeanSleeperStationRecord | null
	resolveExactBooking: EuropeanSleeperExactBookingResolver
}

export interface EuropeanSleeperSearchRequest {
	fromLocationId: string
	toLocationId: string
	departureDate: string
	passengerTypes: EuropeanSleeperPassengerType[]
	bicycleCount: 0 | 1
	petsCount: 0
}

type JsonResult =
	| { ok: true, data: unknown }
	| { ok: false, failure: SellerProviderFailure }

const noQuotes = (): SellerQuoteResult => ({ kind: 'success', quotes: [] })

const providerFailure = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
): SellerProviderFailure => ({ code, retryable, message: null })

const failure = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
): SellerQuoteResult => ({ kind: 'failure', failure: providerFailure(code, retryable) })

const responseFailureCode = (status: number, body: string): SellerProviderFailure['code'] => {
	if (status === 429) {
		return 'rate-limited'
	}
	if (status === 401 || status === 403) {
		return CHALLENGE_PAGE.test(body) ? 'challenge' : 'blocked'
	}
	return status >= 500 ? 'network' : INVALID_RESPONSE
}

const responseFailure = (status: number, body: string): SellerProviderFailure => {
	const code = responseFailureCode(status, body)
	return providerFailure(code, code === 'rate-limited' || code === 'network')
}

const requestJson = async (
	transport: Transport,
	url: string,
	body: object,
): Promise<JsonResult> => {
	let response
	try {
		response = await transport({
			url,
			method: 'POST',
			headers: {
				Accept: 'application/json',
				'Accept-Language': 'en-GB,en;q=0.9',
				'Content-Type': 'application/json',
				Origin: BOOKING_ORIGIN,
				Referer: `${BOOKING_ORIGIN}/`,
				'User-Agent': BROWSER_USER_AGENT,
			},
			body: JSON.stringify(body),
		})
	} catch {
		return { ok: false, failure: providerFailure('network', true) }
	}
	if (response.status !== 200) {
		return { ok: false, failure: responseFailure(response.status, response.body) }
	}
	try {
		return { ok: true, data: JSON.parse(response.body) as unknown }
	} catch {
		return { ok: false, failure: providerFailure(INVALID_RESPONSE, false) }
	}
}

const fareTerms = (): SellerFareTerms => ({
	trainBinding: 'bound',
	validity: { kind: 'itinerary' },
	refund: 'not-permitted',
	exchange: 'not-permitted',
	seatReservation: 'included',
	localTransit: 'not-included',
})

const exactBooking = async (
	options: EuropeanSleeperSellerProviderOptions,
	context: EuropeanSleeperExactBookingContext,
): Promise<EuropeanSleeperExactBookingLink | null> => {
	let booking: EuropeanSleeperExactBookingLink | null
	try {
		booking = await options.resolveExactBooking(context)
	} catch {
		booking = null
	}
	return booking?.precision === 'fare' && booking.automation === 'same-origin-webview' ? booking : null
}

const bookingContext = (
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
	trip: ParsedTrip,
	offer: AvailabilityOffer,
): EuropeanSleeperExactBookingContext => ({
	request,
	searchRequest: prepared.search,
	routeId: trip.routeId,
	trainNumber: trip.trainNumber,
	travelDate: trip.travelDate,
	departureTime: trip.departureTime,
	arrivalTime: trip.arrivalTime,
	actualFromLocationId: trip.actualFromLocationId,
	actualToLocationId: trip.actualToLocationId,
	placeTypeKey: offer.placeTypeKey,
	placeTypeGroupKey: offer.placeTypeGroupKey,
	fareId: EASY_NIGHT,
	fareName: 'Easy Night',
	totalEur: offer.totalEur,
})

const fareQuote = (
	request: SellerQuoteRequest,
	trip: ParsedTrip,
	offer: AvailabilityOffer,
	booking: EuropeanSleeperExactBookingLink,
): SellerFareQuote => ({
	id: `${EUROPEAN_SLEEPER_SELLER_ID}:${trip.routeId}:${offer.placeTypeKey}:${EASY_NIGHT}`,
	providerId: EUROPEAN_SLEEPER_SELLER_ID,
	seller: { id: EUROPEAN_SLEEPER_SELLER_ID, name: SELLER_NAME },
	operators: [{ id: EUROPEAN_SLEEPER_SELLER_ID, name: SELLER_NAME }],
	fareName: `Easy Night - ${offer.accommodationLabel}`,
	quotedFor: {
		origin: request.origin,
		destination: request.destination,
		isoDay: request.isoDay,
		travelClass: request.travelClass,
	},
	itinerary: request.itinerary,
	total: { amount: offer.totalEur, currency: 'EUR' },
	completeness: {
		partyTotal: 'complete',
		itinerary: 'complete',
		requiredFees: 'included',
		requiredAddOns: 'included',
	},
	terms: fareTerms(),
	discounts: { bahnCard: 'not-applied', deutschlandTicket: 'not-applied' },
	booking,
})

const tripQuotes = async (
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
	trip: ParsedTrip,
	options: EuropeanSleeperSellerProviderOptions,
): Promise<SellerQuoteResult> => {
	const availabilityRequest = {
		trainRouteId: trip.routeId,
		fromLocationId: prepared.search.fromLocationId,
		toLocationId: prepared.search.toLocationId,
		passengerTypes: prepared.search.passengerTypes,
		trainNumber: trip.trainNumber,
		travelDate: trip.travelDate,
		bicycleCount: prepared.search.bicycleCount,
	}
	const availability = await requestJson(
		options.transport,
		EUROPEAN_SLEEPER_AVAILABILITY_ENDPOINT,
		availabilityRequest,
	)
	if (!availability.ok) {
		return { kind: 'failure', failure: availability.failure }
	}
	const offer = availabilityOffer(availability.data, prepared, trip)
	if (offer === null) {
		return noQuotes()
	}
	const booking = await exactBooking(options, bookingContext(request, prepared, trip, offer))
	return booking ? { kind: 'success', quotes: [fareQuote(request, trip, offer, booking)] } : noQuotes()
}

const quotes = async (
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
	options: EuropeanSleeperSellerProviderOptions,
): Promise<SellerQuoteResult> => {
	const search = await requestJson(options.transport, EUROPEAN_SLEEPER_SEARCH_ENDPOINT, prepared.search)
	if (!search.ok) {
		return { kind: 'failure', failure: search.failure }
	}
	const parsed = parseTrip(search.data, request.itinerary.legs[0], request.isoDay, prepared)
	if (!parsed.valid) {
		return failure(INVALID_RESPONSE, false)
	}
	return parsed.trip ? tripQuotes(request, prepared, parsed.trip, options) : noQuotes()
}

const preparedQuotes = async (
	request: SellerQuoteRequest,
	options: EuropeanSleeperSellerProviderOptions,
): Promise<SellerQuoteResult> => {
	const { prepared } = prepareRequest(request, options.resolveStation)
	return prepared ? quotes(request, prepared, options) : failure('unsupported-response', false)
}

/** Create European Sleeper's read-only exact-fare quote provider. */
export const createEuropeanSleeperSellerProvider = (
	options: EuropeanSleeperSellerProviderOptions,
): SellerQuoteProvider => ({
	id: EUROPEAN_SLEEPER_SELLER_ID,
	name: SELLER_NAME,
	blocks: request => prepareRequest(request, options.resolveStation).blocker,
	quotes: request => preparedQuotes(request, options),
})
