import { sellerItinerariesMatch, type SellerStationIdentity } from './seller-match.js'
import type {
	SellerBookingLink, SellerFareQuote, SellerFareTerms,
	SellerProviderBlocker, SellerQuoteProvider, SellerQuoteRequest, SellerQuoteResult,
} from './seller-quotes.js'
import type { Transport, TransportRequest, TransportResponse } from './types.js'
import { exactBooking } from './seller-trenitalia-booking.js'
import { selectFaresFrom, verifyFinalCart } from './seller-trenitalia-fare.js'
import {
	candidateFrom, nonEmpty, type Candidate, type FinalFare, type RawSolutionEnvelope,
} from './seller-trenitalia-parse.js'
import {
	failure, fetchSolutions, verifyIndicativeInCart, withSession,
	type RawSolutionsResponse, type ResolvedRoute,
} from './seller-trenitalia-request.js'
import { TRENITALIA_SELLER_ID } from './seller-trenitalia-values.js'

export { TRENITALIA_SELLER_ID } from './seller-trenitalia-values.js'

export interface TrenitaliaStationRecord {
	id: number
	name: string
	identity: SellerStationIdentity
}

/** One isolated cookie session owned by the injected platform implementation. */
export interface TrenitaliaCookieSession {
	request (transport: Transport, request: TransportRequest): Promise<TransportResponse>
	close (): Promise<void>
}

/** Creates an isolated cookie session so concurrent seller probes cannot share carts. */
export interface TrenitaliaCookieJar {
	createSession (): Promise<TrenitaliaCookieSession>
}

export interface TrenitaliaBookingTrain {
	originName: string
	destinationName: string
	departure: string
	arrival: string
	category: string
	number: string
}

export interface TrenitaliaBookingFareLeg {
	offerId: number
	serviceId: number
	offerName: string
	serviceName: string
	amount: number
	seatReservationIncluded: boolean
	defaultSelected: boolean
}

/** Non-secret evidence an exact same-session WebView can use to prepare checkout. */
export interface TrenitaliaExactBookingContext {
	request: SellerQuoteRequest
	origin: { id: number, name: string }
	destination: { id: number, name: string }
	departureTime: string
	trains: readonly TrenitaliaBookingTrain[]
	fare: {
		name: string
		serviceName: string
		amount: number
		currency: 'EUR'
		terms: SellerFareTerms
		seatReservationIncluded: boolean
		legs: readonly TrenitaliaBookingFareLeg[]
	}
}

export interface TrenitaliaExactBookingLink extends SellerBookingLink {
	precision: 'fare'
	automation: 'same-origin-webview'
}

export type TrenitaliaExactBookingResolver = (
	context: TrenitaliaExactBookingContext,
) => Promise<TrenitaliaExactBookingLink | null>

export interface TrenitaliaSellerProviderOptions {
	transport: Transport
	cookieJar: TrenitaliaCookieJar
	resolveRequestStation (station: SellerStationIdentity): TrenitaliaStationRecord | null
	resolveReturnedStation (name: string): SellerStationIdentity | null
	resolveExactBooking: TrenitaliaExactBookingResolver
}

const noQuotes = (): SellerQuoteResult => ({ kind: 'success', quotes: [] })

const standardAdultAge = (age: number | undefined): boolean =>
	age === undefined || (age >= 27 && age <= 64)

const oneSupportedAdult = (request: SellerQuoteRequest): boolean => {
	if (request.travellers.length !== 1) {
		return false
	}
	const traveller = request.travellers[0]
	if (traveller?.type !== 'ERWACHSENER' || !standardAdultAge(traveller.age)) {
		return false
	}
	return traveller.bahncard === null && traveller.deutschlandTicket !== true
}

const requestDeparture = (request: SellerQuoteRequest): string | null => {
	const railLegs = request.itinerary.legs.filter(leg => leg.mode === 'rail')
	if (railLegs.length === 0 || railLegs.length !== request.itinerary.legs.length) {
		return null
	}
	const departure = railLegs[0]?.departure
	if (departure?.slice(0, 10) !== request.isoDay) {
		return null
	}
	return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?[+-]\d{2}:\d{2}$/.test(departure)
		? `${departure.slice(0, 19)}.000`
		: null
}

const unsupportedTravelClass = (request: SellerQuoteRequest): boolean => {
	if (request.travelClass === 'second') {
		return false
	}
	if (request.travelClass === 'first') {
		// Multi-leg custom 1st-class selection is not supported by PUT cart/add.
		const railLegs = request.itinerary.legs.filter(leg => leg.mode === 'rail')
		return railLegs.length > 1
	}
	return true
}

const quoteFrom = (
	request: SellerQuoteRequest,
	candidate: Candidate,
	fare: FinalFare,
	booking: TrenitaliaExactBookingLink,
): SellerFareQuote => ({
	id: `${TRENITALIA_SELLER_ID}-${request.isoDay}-${request.travelClass}-${candidate.trains.map(train => train.number).join('-')}`,
	providerId: TRENITALIA_SELLER_ID,
	seller: { id: TRENITALIA_SELLER_ID, name: 'Trenitalia' },
	operators: candidate.operators,
	fareName: fare.name,
	quotedFor: {
		origin: request.origin,
		destination: request.destination,
		isoDay: request.isoDay,
		travelClass: request.travelClass,
	},
	itinerary: candidate.itinerary,
	total: { amount: fare.amount, currency: 'EUR' },
	completeness: {
		partyTotal: 'complete', itinerary: 'complete',
		requiredFees: 'none', requiredAddOns: 'included',
	},
	terms: fare.terms,
	discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
	booking,
})

const bookingContextFor = (
	request: SellerQuoteRequest,
	route: ResolvedRoute,
	candidate: Candidate,
	fare: FinalFare,
): TrenitaliaExactBookingContext => ({
	request,
	origin: { id: route.origin.id, name: route.origin.name },
	destination: { id: route.destination.id, name: route.destination.name },
	departureTime: route.departureTime,
	trains: candidate.trains,
	fare: {
		name: fare.name,
		serviceName: fare.serviceName,
		amount: fare.amount,
		currency: 'EUR',
		terms: fare.terms,
		seatReservationIncluded: fare.terms.seatReservation === 'included',
		legs: fare.selected.map(item => ({
			offerId: item.offerId,
			serviceId: item.serviceId,
			offerName: item.offerName,
			serviceName: item.serviceName,
			amount: item.amount,
			seatReservationIncluded: item.terms.seatReservation === 'included',
			defaultSelected: item.defaultSelected,
		})),
	},
})

const exactCandidates = (
	parsed: RawSolutionsResponse,
	request: SellerQuoteRequest,
	resolve: TrenitaliaSellerProviderOptions['resolveReturnedStation'],
): { envelope: RawSolutionEnvelope, candidate: Candidate }[] => (parsed.solutions ?? []).flatMap(envelope => {
	const candidate = candidateFrom(envelope, resolve)
	return candidate && sellerItinerariesMatch(candidate.itinerary, request.itinerary)
		? [{ envelope, candidate }]
		: []
})

const verifyIfIndicative = async (
	session: TrenitaliaCookieSession,
	parsed: RawSolutionsResponse,
	candidate: Candidate,
	fare: FinalFare,
	route: ResolvedRoute,
	options: TrenitaliaSellerProviderOptions,
): Promise<{ ok: true } | { ok: false, fatal: boolean, result: SellerQuoteResult }> => {
	if (!fare.indicative) {
		return { ok: true }
	}
	const cartId = nonEmpty(parsed.cartId)
	if (!cartId) {
		return { ok: false, fatal: false, result: noQuotes() }
	}
	const offerKey = fare.selected.length === 1 && !fare.selected[0]?.defaultSelected
		? (fare.selected[0]?.offerKey ?? null)
		: null
	const proof = await verifyIndicativeInCart(
		session, options.transport, cartId, candidate.solutionId, offerKey,
	)
	if (proof.kind === 'failure') {
		return { ok: false, fatal: true, result: proof.result }
	}
	if (proof.kind !== 'verified') {
		return { ok: false, fatal: false, result: noQuotes() }
	}
	const valid = verifyFinalCart(
		proof.proof.cart, proof.proof.reservation, candidate, fare,
		route.origin.id, route.destination.id,
	)
	return valid ? { ok: true } : { ok: false, fatal: false, result: noQuotes() }
}

const quoteFromSolutions = async (
	session: TrenitaliaCookieSession,
	parsed: RawSolutionsResponse,
	request: SellerQuoteRequest,
	route: ResolvedRoute,
	options: TrenitaliaSellerProviderOptions,
): Promise<SellerQuoteResult> => {
	const exact = exactCandidates(parsed, request, options.resolveReturnedStation)
	if (exact.length === 0) {
		return noQuotes()
	}
	const only = exact.length === 1 ? exact[0] : undefined
	if (!only) {
		return failure('unsupported-response', false)
	}
	const fares = selectFaresFrom(only.envelope, only.candidate, request.travelClass)
	for (const fare of fares) {
		const verified = await verifyIfIndicative(session, parsed, only.candidate, fare, route, options)
		if (!verified.ok) {
			if (verified.fatal) {
				return verified.result
			}
			continue
		}
		const bookingContext = bookingContextFor(request, route, only.candidate, fare)
		const booking = await options.resolveExactBooking(bookingContext)
		return exactBooking(booking, bookingContext)
			? { kind: 'success', quotes: [quoteFrom(request, only.candidate, fare, booking)] }
			: failure(
				'unsupported-response', false,
				'Trenitalia konnte diese Verbindung nicht automatisch zur Buchung \u00f6ffnen.',
			)
	}
	return noQuotes()
}

const quoteInSession = async (
	session: TrenitaliaCookieSession,
	request: SellerQuoteRequest,
	route: ResolvedRoute,
	options: TrenitaliaSellerProviderOptions,
): Promise<SellerQuoteResult> => {
	const solutions = await fetchSolutions(session, options.transport, route)
	if (!solutions.ok) {
		return solutions.result
	}
	return quoteFromSolutions(session, solutions.value, request, route, options)
}

type BlockCheck = readonly [SellerProviderBlocker['code'], (request: SellerQuoteRequest) => boolean]

/** Trenitalia's exact-itinerary seller flow with final partner reservation pricing. */
export const createTrenitaliaSellerProvider = (
	options: TrenitaliaSellerProviderOptions,
): SellerQuoteProvider => {
	// Checked in order; the first that applies names the blocker.
	const blockChecks: readonly BlockCheck[] = [
		['day', request => !/^\d{4}-\d{2}-\d{2}$/.test(request.isoDay)],
		['route', request => !options.resolveRequestStation(request.origin) ||
			!options.resolveRequestStation(request.destination)],
		['travel-class', unsupportedTravelClass],
		['party', request => !oneSupportedAdult(request)],
		['add-on', request => Boolean(request.bikeCarriage)],
		['itinerary', request => requestDeparture(request) === null],
	]
	const blocks = (request: SellerQuoteRequest): SellerProviderBlocker | null => {
		const blocked = blockChecks.find(([, applies]) => applies(request))
		return blocked ? { code: blocked[0], reason: null } : null
	}

	return {
		id: TRENITALIA_SELLER_ID,
		name: 'Trenitalia',
		blocks,
		async quotes (request): Promise<SellerQuoteResult> {
			if (blocks(request)) {
				return noQuotes()
			}
			const origin = options.resolveRequestStation(request.origin)
			const destination = options.resolveRequestStation(request.destination)
			const departureTime = requestDeparture(request)
			if (!origin || !destination || !departureTime) {
				return noQuotes()
			}
			const route: ResolvedRoute = { origin, destination, departureTime }
			return withSession(options.cookieJar, session => quoteInSession(session, request, route, options))
		},
	}
}
