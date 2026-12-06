import type {
	SellerProviderBlocker, SellerQuoteProvider, SellerQuoteRequest, SellerQuoteResult,
} from './seller-quotes.js'
import type { SellerStationIdentity } from './seller-match.js'
import type { Transport } from './types.js'
import { quoteFrom, type RawOffer, type RawOffersResponse, type SbbQuoteContext } from './seller-sbb-offers.js'
import { graphHeaders, matchingTrip, tripsBody, type MatchingTrip, type RawTripsResponse } from './seller-sbb-trips.js'
import {
	createApiKeyLoader, failure, noQuotes, offersRequest, parsedResponse, stop, type Step,
} from './seller-sbb-http.js'

import { SBB_SELLER_ID, SBB_SELLER_NAME } from './seller-sbb-values.js'

export { createWebCryptoSbbSigner } from './seller-sbb-signer.js'
export { SBB_SELLER_ID } from './seller-sbb-values.js'

const GRAPHQL_ENDPOINT = 'https://graphql.www.sbb.ch/'
const ADULT_MIN_AGE = 27
const ADULT_MAX_AGE = 64

export interface SbbStationRecord {
	id: string
	name: string
}

export interface SbbExactBookingLink {
	href: string
	precision: 'fare'
	automation: 'same-origin-webview'
}

export interface SbbExactBookingContext {
	request: SellerQuoteRequest
	tripId: string
	offerId: string
	fareName: string
	flexibility: string
	total: { amount: number, currency: string }
}

export type SbbExactBookingResolver = (
	context: SbbExactBookingContext,
) => Promise<SbbExactBookingLink | null>

export interface SbbRequestSigner {
	randomId (): string
	dynamicKey (requestId: string, serverOffsetMs?: number): Promise<string>
}

export interface SbbSellerProviderOptions {
	transport: Transport
	/** Resolve a requested canonical station to SBB's current place id. */
	resolveRequestStation (station: SellerStationIdentity): SbbStationRecord | null
	/** Add explicit cross-system aliases to every station returned by SBB. */
	resolveReturnedStation (id: string, name: string): SellerStationIdentity | null
	signer: SbbRequestSigner
	resolveExactBooking: SbbExactBookingResolver
}

type SbbTraveller = SellerQuoteRequest['travellers'][number]

const adultAge = (age: number | undefined): boolean =>
	age === undefined || (age >= ADULT_MIN_AGE && age <= ADULT_MAX_AGE)

const fullFareAdult = (traveller: SbbTraveller | undefined): boolean =>
	traveller?.type === 'ERWACHSENER' &&
	adultAge(traveller.age) &&
	traveller.bahncard === null &&
	traveller.deutschlandTicket !== true

const oneSupportedAdult = (request: SellerQuoteRequest): boolean =>
	request.travellers.length === 1 && fullFareAdult(request.travellers[0])

const requestDepartureTime = (request: SellerQuoteRequest): string | null => {
	const departure = request.itinerary.legs.find(leg => leg.mode === 'rail')?.departure
	if (departure?.slice(0, 10) !== request.isoDay) {
		return null
	}
	const time = departure.slice(11, 16)
	return /^\d{2}:\d{2}$/.test(time) ? time : null
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

type RequestStationResolver = SbbSellerProviderOptions['resolveRequestStation']

/** Ordered request checks; the first failing one names the blocker. */
const REQUEST_GATES: ReadonlyArray<readonly [
	SellerProviderBlocker['code'],
	(request: SellerQuoteRequest, resolve: RequestStationResolver) => boolean,
]> = [
	['day', request => ISO_DAY.test(request.isoDay)],
	['route', (request, resolve) => resolve(request.origin) !== null && resolve(request.destination) !== null],
	['party', oneSupportedAdult],
	['add-on', request => !request.bikeCarriage],
	['itinerary', request => requestDepartureTime(request) !== null],
]

const findTrip = async (
	request: SellerQuoteRequest,
	options: SbbSellerProviderOptions,
): Promise<Step<MatchingTrip>> => {
	const from = options.resolveRequestStation(request.origin)
	const to = options.resolveRequestStation(request.destination)
	const time = requestDepartureTime(request)
	if (!from || !to || time === null) {
		return stop(noQuotes())
	}
	const response = await options.transport({
		url: GRAPHQL_ENDPOINT,
		method: 'POST',
		headers: graphHeaders(),
		body: tripsBody(request, from, to, time),
	})
	const parsed = parsedResponse<RawTripsResponse>(response)
	if (!parsed.ok) {
		return parsed
	}
	const trip = matchingTrip(parsed.value, request, options.resolveReturnedStation)
	return trip ? { ok: true, value: trip } : stop(noQuotes())
}

const quotesForOffers = async (offers: readonly RawOffer[], context: SbbQuoteContext): Promise<SellerQuoteResult> => {
	const quotes = []
	for (const offer of offers) {
		const quote = await quoteFrom(offer, context)
		if (quote) {
			quotes.push(quote)
		}
	}
	return { kind: 'success', quotes }
}

const priceTrip = async (
	request: SellerQuoteRequest,
	trip: MatchingTrip,
	apiKey: string | null,
	options: SbbSellerProviderOptions,
): Promise<SellerQuoteResult> => {
	if (!apiKey) {
		return failure('incomplete-response', true)
	}
	const response = await options.transport(await offersRequest(apiKey, trip, request, options.signer))
	const parsed = parsedResponse<RawOffersResponse>(response)
	if (!parsed.ok) {
		return parsed.result
	}
	const travelOffer = (parsed.value.travelOffers ?? []).find(item => item.tripId === trip.tripId)
	if (!travelOffer) {
		return noQuotes()
	}
	return quotesForOffers(travelOffer.offers ?? [], {
		providerId: SBB_SELLER_ID,
		request,
		tripId: trip.tripId,
		itinerary: trip.itinerary,
		resolveExactBooking: options.resolveExactBooking,
	})
}

/** SBB's exact-trip, anonymous international ticket seller. */
export const createSbbSellerProvider = (options: SbbSellerProviderOptions): SellerQuoteProvider => {
	const loadApiKey = createApiKeyLoader(options.transport)

	const blocks = (request: SellerQuoteRequest): SellerProviderBlocker | null => {
		const failed = REQUEST_GATES.find(([, passes]) => !passes(request, options.resolveRequestStation))
		return failed ? { code: failed[0], reason: null } : null
	}

	return {
		id: SBB_SELLER_ID,
		name: SBB_SELLER_NAME,
		blocks,
		async quotes (request): Promise<SellerQuoteResult> {
			if (blocks(request)) {
				return noQuotes()
			}
			try {
				const trip = await findTrip(request, options)
				return trip.ok
					? await priceTrip(request, trip.value, await loadApiKey(), options)
					: trip.result
			} catch (error) {
				return failure('network', true, error instanceof Error ? error.message : null)
			}
		},
	}
}
