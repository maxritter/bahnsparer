import type { SellerStationIdentity } from './seller-match.js'
import type {
	SellerFareQuote, SellerFareTerms, SellerProviderFailure, SellerQuoteProvider, SellerQuoteRequest,
	SellerQuoteResult,
} from './seller-quotes.js'
import { parsedRoute, type ParsedBundle, type ParsedRoute, type ProductFamilyId } from './seller-snalltaget-parse.js'
import { searchOffer } from './seller-snalltaget-http.js'
import { prepareRequest, type PreparedRequest } from './seller-snalltaget-request.js'
import { INVALID_RESPONSE, SNALLTAGET_NAME, providerFailure } from './seller-snalltaget-values.js'
import type { Transport } from './types.js'

export { SNALLTAGET_RAIL_SERVICES } from './seller-snalltaget-parse.js'
export { SNALLTAGET_SEARCH_ENDPOINT, SNALLTAGET_TOKEN_ENDPOINT } from './seller-snalltaget-http.js'
export type { ProductFamilyId } from './seller-snalltaget-parse.js'

export const SNALLTAGET_SELLER_ID = 'snalltaget'

/** The official search value and exact UIC identity used by Snalltåget. */
export interface SnalltagetStationRecord {
	searchValue: string
	uicCode: string
	name: string
}

export interface SnalltagetExactBookingLink {
	href: string
	precision: 'fare'
	automation: 'same-origin-webview'
}

/** Public quote evidence needed to find the same fare in a fresh official search. */
export interface SnalltagetExactBookingContext {
	request: SellerQuoteRequest
	searchRequest: SnalltagetSearchRequest
	routeId: string
	legId: string
	trainNumber: string
	departureTime: string
	arrivalTime: string
	originUic: string
	destinationUic: string
	bundleId: string
	productFamilyId: ProductFamilyId
	flexibility: 'rebookable' | 'refundable'
	fareName: string
	totalSek: number
}

export type SnalltagetExactBookingResolver = (
	context: SnalltagetExactBookingContext,
) => Promise<SnalltagetExactBookingLink | null>

/** Dependencies for Snalltåget's anonymous quote flow. */
export interface SnalltagetSellerProviderOptions {
	transport: Transport
	resolveStation (station: SellerStationIdentity): SnalltagetStationRecord | null
	resolveExactBooking: SnalltagetExactBookingResolver
}

export interface SnalltagetSearchRequest {
	origin: string
	destination: string
	departure: string
	oppositedate: null
	passengers: Array<{ type: 'AD' }>
	travelWithpet: false
}

const failure = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
): SellerQuoteResult => ({ kind: 'failure', failure: providerFailure(code, retryable) })

const terms = (bundle: ParsedBundle): SellerFareTerms => bundle.flexibility === 'rebookable'
	? {
		trainBinding: 'bound', validity: { kind: 'itinerary' },
		refund: 'not-permitted', exchange: 'permitted-with-fee',
		seatReservation: 'included', localTransit: 'not-included',
	}
	: {
		trainBinding: 'bound', validity: { kind: 'itinerary' },
		refund: 'permitted-with-fee', exchange: 'not-permitted',
		seatReservation: 'included', localTransit: 'not-included',
	}

const QUOTE_NAMES: Readonly<Record<ProductFamilyId, string>> = {
	SPSF: 'Sitzplatz - umbuchbar',
	SPFF: 'Sitzplatz - erstattbar',
	FCSCSF: '1. Klasse Sitzplatz Abteil - umbuchbar',
	FCSCFF: '1. Klasse Sitzplatz Abteil - erstattbar',
}

const quoteName = (bundle: ParsedBundle): string => QUOTE_NAMES[bundle.productFamilyId]

/** Cheapest first; the refundable fare wins a price tie. */
const orderedBundles = (bundles: readonly ParsedBundle[]): ParsedBundle[] =>
	[...bundles].sort((left, right) => {
		if (left.totalSek !== right.totalSek) {
			return left.totalSek - right.totalSek
		}
		return left.flexibility === 'refundable' ? -1 : 1
	})

const bookingContext = (
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
	route: ParsedRoute,
	bundle: ParsedBundle,
): SnalltagetExactBookingContext => ({
	request,
	searchRequest: prepared.search,
	routeId: route.routeId,
	legId: route.legId,
	trainNumber: route.trainNumber,
	departureTime: route.departureTime,
	arrivalTime: route.arrivalTime,
	originUic: route.originUic,
	destinationUic: route.destinationUic,
	bundleId: bundle.bundleId,
	productFamilyId: bundle.productFamilyId,
	flexibility: bundle.flexibility,
	fareName: quoteName(bundle),
	totalSek: bundle.totalSek,
})

/** The exact automatic booking for a fare, or null when the resolver cannot provide one. */
const exactBooking = async (
	resolve: SnalltagetExactBookingResolver,
	context: SnalltagetExactBookingContext,
): Promise<SnalltagetExactBookingLink | null> => {
	let booking: SnalltagetExactBookingLink | null
	try {
		booking = await resolve(context)
	} catch {
		booking = null
	}
	return booking?.precision === 'fare' && booking.automation === 'same-origin-webview' ? booking : null
}

const fareQuote = (
	request: SellerQuoteRequest,
	route: ParsedRoute,
	bundle: ParsedBundle,
	booking: SnalltagetExactBookingLink,
): SellerFareQuote => ({
	id: `${SNALLTAGET_SELLER_ID}:${route.routeId}:${bundle.productFamilyId}`,
	providerId: SNALLTAGET_SELLER_ID,
	seller: { id: SNALLTAGET_SELLER_ID, name: SNALLTAGET_NAME },
	operators: [{ id: SNALLTAGET_SELLER_ID, name: SNALLTAGET_NAME }],
	fareName: quoteName(bundle),
	quotedFor: {
		origin: request.origin,
		destination: request.destination,
		isoDay: request.isoDay,
		travelClass: request.travelClass,
	},
	itinerary: request.itinerary,
	total: { amount: bundle.totalSek, currency: 'SEK' },
	completeness: {
		partyTotal: 'complete', itinerary: 'complete',
		requiredFees: 'included', requiredAddOns: 'included',
	},
	terms: terms(bundle),
	discounts: { bahnCard: 'not-applied', deutschlandTicket: 'not-applied' },
	booking,
})

const routeQuotes = async (
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
	route: ParsedRoute,
	resolve: SnalltagetExactBookingResolver,
): Promise<SellerFareQuote[]> => {
	const result: SellerFareQuote[] = []
	for (const bundle of orderedBundles(route.bundles)) {
		const booking = await exactBooking(resolve, bookingContext(request, prepared, route, bundle))
		if (booking) {
			result.push(fareQuote(request, route, bundle, booking))
		}
	}
	return result
}

const quotes = async (
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
	options: SnalltagetSellerProviderOptions,
): Promise<SellerQuoteResult> => {
	const search = await searchOffer(options.transport, prepared.search)
	if (!search.ok) {
		return { kind: 'failure', failure: search.failure }
	}
	const parsed = parsedRoute(search.data, request, prepared)
	if (!parsed.valid) {
		return failure(INVALID_RESPONSE, false)
	}
	const fareQuotes = parsed.route
		? await routeQuotes(request, prepared, parsed.route, options.resolveExactBooking)
		: []
	return { kind: 'success', quotes: fareQuotes }
}

/** Create Snalltåget's direct read-only seller provider. */
export const createSnalltagetSellerProvider = (
	options: SnalltagetSellerProviderOptions,
): SellerQuoteProvider => {
	const prepare = (request: SellerQuoteRequest) => prepareRequest(request, options.resolveStation)
	return {
		id: SNALLTAGET_SELLER_ID,
		name: SNALLTAGET_NAME,
		blocks: request => prepare(request).blocker,
		quotes: async request => {
			const { prepared } = prepare(request)
			return prepared ? quotes(request, prepared, options) : failure('unsupported-response', false)
		},
	}
}
