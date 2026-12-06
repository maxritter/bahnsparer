// Price PKP Intercity candidates into bookable operator trips.

import type { EcbRateProvider } from './seller-fx.js'
import { PKP_SELLER_ID, type PkpStationRecord } from './seller-pkp.js'
import {
	isCompleteSellerFareQuote, sellerQuoteMatchesRequest,
	type SellerFareQuote, type SellerQuoteProvider, type SellerQuoteRequest,
} from './seller-quotes.js'
import type { PkpCandidate } from './operator-pkp-candidates.js'
import type { SellerOperatorRoute } from './operator-pkp-mav-route.js'
import type { OperatorTrip } from './operators.js'
import type { FareOptions, Transport } from './types.js'

const BOOKING_EXPIRY_SAFETY_MS = 30_000

export type PkpOperatorRoute = SellerOperatorRoute<PkpStationRecord>

export interface PkpOperatorTrip extends OperatorTrip {
	proposalExpiresAt: number
}

const quoteRequest = (
	route: PkpOperatorRoute,
	isoDay: string,
	options: FareOptions,
	candidate: PkpCandidate,
): SellerQuoteRequest => ({
	origin: route.originIdentity,
	destination: route.destinationIdentity,
	isoDay,
	travelClass: 'second',
	travellers: [{ ...options.travellers[0], bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: candidate.itinerary,
})

export interface PkpDayContext {
	transport: Transport
	rates: EcbRateProvider
	now: () => number
}

export interface PkpQuoteSearch {
	context: PkpDayContext
	seller: SellerQuoteProvider
	expiryByQuoteId: ReadonlyMap<string, number>
	route: PkpOperatorRoute
	isoDay: string
	fareOptions: FareOptions
}

export interface PkpCandidateResult {
	failure: string | null
	trips: PkpOperatorTrip[]
}

export const bookableUntil = (now: () => number, expiry: number | undefined): expiry is number =>
	expiry !== undefined && expiry > now() + BOOKING_EXPIRY_SAFETY_MS

const plnFare = (quote: SellerFareQuote): boolean =>
	quote.total.currency === 'PLN' && quote.booking.precision === 'fare'

const usableQuote = (quote: SellerFareQuote, request: SellerQuoteRequest): boolean =>
	plnFare(quote) && isCompleteSellerFareQuote(quote) && sellerQuoteMatchesRequest(quote, request)

const pricedTrip = async (
	search: PkpQuoteSearch,
	candidate: PkpCandidate,
	quote: SellerFareQuote,
	expiry: number,
): Promise<PkpOperatorTrip | null> => {
	const approximation = await search.context.rates.toApproximateEur(quote.total)
	if (!approximation || !bookableUntil(search.context.now, expiry)) {
		return null
	}
	const { route } = search
	return {
		id: quote.id,
		providerId: PKP_SELLER_ID,
		operator: 'PKP Intercity',
		departure: candidate.departure,
		arrival: candidate.arrival,
		durationMs: Date.parse(candidate.arrival) - Date.parse(candidate.departure),
		price: approximation.approximateEur,
		originalPrice: approximation.original,
		priceApproximation: {
			source: approximation.rate.source,
			observedOn: approximation.rate.observedOn,
			unitsPerEuro: approximation.rate.unitsPerEuro,
			cardOrIssuerFxFeesExcluded: approximation.cardOrIssuerFxFeesExcluded,
		},
		changes: candidate.itinerary.legs.length - 1,
		departureStation: route.origin.name,
		arrivalStation: route.destination.name,
		departureStopId: String(route.from.uicCode),
		arrivalStopId: String(route.to.uicCode),
		className: quote.fareName,
		booking: { href: quote.booking.href, precision: 'fare' },
		itinerary: candidate.itinerary,
		proposalExpiresAt: expiry,
	}
}

export const candidateResult = async (
	search: PkpQuoteSearch,
	candidate: PkpCandidate,
): Promise<PkpCandidateResult> => {
	const request = quoteRequest(search.route, search.isoDay, search.fareOptions, candidate)
	const result = await search.seller.quotes(request)
	if (result.kind === 'failure') {
		return { failure: result.failure.code, trips: [] }
	}
	const trips: PkpOperatorTrip[] = []
	for (const quote of result.quotes) {
		const expiry = search.expiryByQuoteId.get(quote.id)
		if (!usableQuote(quote, request) || !bookableUntil(search.context.now, expiry)) {
			continue
		}
		const trip = await pricedTrip(search, candidate, quote, expiry)
		if (trip) {
			trips.push(trip)
		}
	}
	return { failure: null, trips }
}
