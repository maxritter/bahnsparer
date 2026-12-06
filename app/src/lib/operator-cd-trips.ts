// Turning priced CD candidates into operator trips: the opened-day list with
// fare proof and an exact checkout handoff, and the price-only background scan.

import type { CdDiscoveredCandidate, CdPricedCandidate } from './operator-cd-discovery.js'
import {
	allEqual, cdError, CD_OPERATOR_ID, normalizedTrain, providerId,
} from './operator-cd-values.js'
import type { OperatorRoute, OperatorTrip } from './operators.js'
import type {
	CdExactBookingContext, CdExactBookingLink, CdExactBookingResolver, CdFareEvidence,
	CdFareEvidenceContext, CdFareEvidenceResolver, CdSellerRoute,
} from './seller-cd-types.js'
import { parseAutomatedSellerCheckoutLink, type AutomatedSellerCheckoutState } from './seller-checkout-link.js'
import { cdConfirmedRoute } from './seller-cd-stations.js'
import type { EcbRateProvider, SellerEuroApproximation, SellerFxAppliedRate } from './seller-fx.js'
import { isCompleteSellerFareQuote, type SellerFareQuote, type SellerQuoteRequest } from './seller-quotes.js'
import type { FareOptions, Station } from './types.js'

export const CD_NAME = '\u010cD'

export interface CdOperatorRoute extends OperatorRoute {
	origin: Station
	destination: Station
	cd: CdSellerRoute
}

/** What one opened day's trips are built for. */
export interface CdDayQuery {
	route: CdOperatorRoute
	isoDay: string
	fareOptions: FareOptions
	sessionId: string
}

export interface CdFareResolvers {
	rates: EcbRateProvider
	resolveFareEvidence: CdFareEvidenceResolver
	resolveExactBooking: CdExactBookingResolver
}

type ItineraryLeg = SellerQuoteRequest['itinerary']['legs'][number]
type CheckoutLeg = AutomatedSellerCheckoutState['legs'][number]

const validRate = (rate: SellerFxAppliedRate): boolean => allEqual([
	[rate.source, 'ECB'],
	[rate.currency, 'CZK'],
	[Number.isFinite(rate.unitsPerEuro) && rate.unitsPerEuro > 0, true],
])

/** A positive ECB conversion of a CZK amount. */
const usableConversion = (
	conversion: SellerEuroApproximation | null,
): conversion is SellerEuroApproximation => {
	if (conversion?.original.currency !== 'CZK') {
		return false
	}
	return Number.isFinite(conversion.approximateEur) && conversion.approximateEur > 0.005 && validRate(conversion.rate)
}

const czkConversion = (
	rates: EcbRateProvider,
	candidate: CdPricedCandidate,
): Promise<SellerEuroApproximation | null> =>
	rates.toApproximateEur({ amount: candidate.priceHellers / 100, currency: 'CZK' })

const linkMatches = (
	state: AutomatedSellerCheckoutState,
	context: CdExactBookingContext,
	originId: string,
	destinationId: string,
): boolean => allEqual([
	[state.providerId, CD_OPERATOR_ID],
	[state.originId, originId],
	[state.destinationId, destinationId],
	[state.isoDay, context.request.isoDay],
	[state.travelClass, context.request.travelClass],
	[state.fareId, context.fare.fareId],
	[state.fareName, context.fare.fareName],
	[state.legs.length, context.request.itinerary.legs.length],
])

const linkLegMatches = (stateLeg: CheckoutLeg, leg: ItineraryLeg | undefined): boolean => {
	if (!leg?.origin || !leg.destination) {
		return false
	}
	return Boolean(leg.departure && leg.arrival) && allEqual([
		[stateLeg.originId, providerId(leg.origin.identifiers)],
		[stateLeg.destinationId, providerId(leg.destination.identifiers)],
		[stateLeg.departure, leg.departure],
		[stateLeg.arrival, leg.arrival],
		[normalizedTrain(stateLeg.trainCategory), normalizedTrain(leg.trainCategory ?? '')],
		[stateLeg.trainNumber, leg.trainNumber],
	])
}

const exactBooking = (
	booking: CdExactBookingLink | null,
	context: CdExactBookingContext,
): booking is CdExactBookingLink => {
	if (booking?.precision !== 'fare' || booking.automation !== 'same-origin-webview') {
		return false
	}
	const state = parseAutomatedSellerCheckoutLink(booking.href)
	const originId = providerId(context.request.origin.identifiers)
	const destinationId = providerId(context.request.destination.identifiers)
	if (!state?.handoffToken || !originId || !destinationId) {
		return false
	}
	return linkMatches(state, context, originId, destinationId) &&
		state.legs.every((stateLeg, index) => linkLegMatches(stateLeg, context.request.itinerary.legs[index]))
}

const quotedFor = (request: SellerQuoteRequest): SellerFareQuote['quotedFor'] => ({
	origin: request.origin,
	destination: request.destination,
	isoDay: request.isoDay,
	travelClass: request.travelClass,
})

const completeQuote = (
	context: CdExactBookingContext,
	booking: CdExactBookingLink,
): SellerFareQuote => {
	const { fare } = context
	return {
		id: `${CD_OPERATOR_ID}-${context.connectionId}-${fare.fareId}`,
		providerId: CD_OPERATOR_ID,
		seller: { id: CD_OPERATOR_ID, name: CD_NAME },
		operators: [...fare.operators],
		fareName: fare.fareName,
		quotedFor: quotedFor(context.request),
		itinerary: context.itinerary,
		total: { amount: context.priceHellers / 100, currency: 'CZK' },
		completeness: {
			partyTotal: 'complete',
			itinerary: 'complete',
			requiredFees: fare.requiredFees,
			requiredAddOns: fare.requiredAddOns,
		},
		terms: fare.terms,
		discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
		booking,
	}
}

const usableQuote = (quote: SellerFareQuote): boolean =>
	isCompleteSellerFareQuote(quote) && quote.operators.length > 0 &&
	quote.operators.every(operator => Boolean(operator.id.trim() && operator.name.trim()))

const requestFor = (
	route: CdOperatorRoute,
	isoDay: string,
	options: FareOptions,
	candidate: CdDiscoveredCandidate,
): SellerQuoteRequest => ({
	origin: route.cd.origin.identity,
	destination: route.cd.destination.identity,
	isoDay,
	travelClass: 'second',
	travellers: [{ ...options.travellers[0], bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: candidate.itinerary,
})

const evidenceContextFor = (query: CdDayQuery, candidate: CdPricedCandidate): CdFareEvidenceContext => ({
	sessionId: query.sessionId,
	handle: candidate.handle,
	connectionId: candidate.connectionId,
	connectionFlags: candidate.connectionFlags,
	priceFlags: candidate.priceFlags,
	priceHellers: candidate.priceHellers,
	itinerary: candidate.itinerary,
	rawConnection: candidate.rawConnection,
	rawPrice: candidate.rawPrice,
	request: requestFor(query.route, query.isoDay, query.fareOptions, candidate),
	// The fare check needs CD's own key for each end, which only this
	// connection's answer carries; the seller comparison pins it the same way.
	route: cdConfirmedRoute(query.route.cd, candidate.rawConnection),
})

const fareEvidence = async (
	resolve: CdFareEvidenceResolver,
	context: CdFareEvidenceContext,
): Promise<CdFareEvidence | null> => {
	try {
		return await resolve(context)
	} catch {
		throw cdError('network:fare-evidence')
	}
}

/** The checkout link, when it targets exactly this fare and itinerary. */
const exactBookingLink = async (
	resolve: CdExactBookingResolver,
	context: CdExactBookingContext,
): Promise<CdExactBookingLink | null> => {
	let booking: CdExactBookingLink | null
	try {
		booking = await resolve(context)
	} catch {
		throw cdError('network:checkout')
	}
	return exactBooking(booking, context) ? booking : null
}

const stopFields = (route: CdOperatorRoute): Pick<
	OperatorTrip, 'departureStation' | 'arrivalStation' | 'departureStopId' | 'arrivalStopId'
> => ({
	departureStation: route.origin.name,
	arrivalStation: route.destination.name,
	departureStopId: providerId(route.cd.origin.identity.identifiers) ?? '',
	arrivalStopId: providerId(route.cd.destination.identity.identifiers) ?? '',
})

const quoteTrip = (
	quote: SellerFareQuote,
	conversion: SellerEuroApproximation,
	route: CdOperatorRoute,
	booking: CdExactBookingLink,
): OperatorTrip | null => {
	const first = quote.itinerary.legs[0]
	const last = quote.itinerary.legs.at(-1)
	if (!first?.departure || !last?.arrival) {
		return null
	}
	return {
		id: quote.id,
		providerId: CD_OPERATOR_ID,
		operator: quote.operators.map(operator => operator.name).join(' + '),
		departure: first.departure,
		arrival: last.arrival,
		durationMs: Date.parse(last.arrival) - Date.parse(first.departure),
		price: conversion.approximateEur,
		originalPrice: { amount: quote.total.amount, currency: 'CZK' },
		priceApproximation: {
			source: 'ECB',
			observedOn: conversion.rate.observedOn,
			unitsPerEuro: conversion.rate.unitsPerEuro,
			cardOrIssuerFxFeesExcluded: true,
		},
		changes: quote.itinerary.legs.length - 1,
		...stopFields(route),
		className: quote.fareName,
		booking: { href: booking.href, precision: 'fare' },
		itinerary: quote.itinerary,
	}
}

/** One opened-day trip with proven fare and exact checkout, or null when any proof is missing. */
export const quotedTrip = async (
	resolvers: CdFareResolvers,
	query: CdDayQuery,
	candidate: CdPricedCandidate,
): Promise<OperatorTrip | null> => {
	const evidenceContext = evidenceContextFor(query, candidate)
	const fare = await fareEvidence(resolvers.resolveFareEvidence, evidenceContext)
	if (!fare) {
		return null
	}
	const conversion = await czkConversion(resolvers.rates, candidate)
	if (!usableConversion(conversion)) {
		return null
	}
	const bookingContext: CdExactBookingContext = { ...evidenceContext, fare }
	const booking = await exactBookingLink(resolvers.resolveExactBooking, bookingContext)
	const quote = booking ? completeQuote(bookingContext, booking) : null
	return booking && quote && usableQuote(quote) ? quoteTrip(quote, conversion, query.route, booking) : null
}

/** The rail window of an itinerary, when it moves forward in time. */
const railWindow = (rail: ItineraryLeg[]): { departure: string, arrival: string } | null => {
	const departure = rail[0]?.departure
	const arrival = rail.at(-1)?.arrival
	if (!departure || !arrival) {
		return null
	}
	const start = Date.parse(departure)
	const end = Date.parse(arrival)
	return Number.isFinite(start) && Number.isFinite(end) && end > start ? { departure, arrival } : null
}

/** One price-only background trip, or null without a usable conversion or rail window. */
export const scannedTrip = async (
	rates: EcbRateProvider,
	route: CdOperatorRoute,
	candidate: CdPricedCandidate,
): Promise<OperatorTrip | null> => {
	const conversion = await czkConversion(rates, candidate)
	if (!usableConversion(conversion)) {
		return null
	}
	const rail = candidate.itinerary.legs.filter(leg => leg.mode === 'rail')
	const window = railWindow(rail)
	if (!window) {
		return null
	}
	return {
		id: `${CD_OPERATOR_ID}:scan:${candidate.connectionId}:${window.departure}`,
		providerId: CD_OPERATOR_ID,
		operator: CD_NAME,
		departure: window.departure,
		arrival: window.arrival,
		durationMs: Date.parse(window.arrival) - Date.parse(window.departure),
		price: conversion.approximateEur,
		originalPrice: conversion.original,
		priceApproximation: {
			source: 'ECB',
			observedOn: conversion.rate.observedOn,
			unitsPerEuro: conversion.rate.unitsPerEuro,
			cardOrIssuerFxFeesExcluded: conversion.cardOrIssuerFxFeesExcluded,
		},
		changes: Math.max(0, rail.length - 1),
		...stopFields(route),
		itinerary: candidate.itinerary,
	}
}

/** Sorts the trips in place by departure and returns them. */
export const byDeparture = (trips: OperatorTrip[]): OperatorTrip[] => {
	trips.sort((left, right) => Date.parse(left.departure) - Date.parse(right.departure))
	return trips
}
