import type { SellerItineraryLeg, SellerStationIdentity } from './seller-match.js'
import {
	parseAutomatedSellerCheckoutLink, type AutomatedSellerCheckoutLeg, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import type { SellerFareQuote, SellerFareTerms, SellerFareValidity, SellerQuoteRequest } from './seller-quotes.js'
import type {
	OebbExactFareContext, OebbExactFareEvidence, OebbExactLegEvidence, OebbReservationOnlyEvidence,
} from './seller-oebb.js'
import {
	CONNECTION_ID, FARE_ID, OEBB_NAME, OEBB_SELLER_ID, SAFE_TEXT, closeMoney, flexTerms, nonFlexTerms,
	normalizedTrain, sameEndpoints, sameScheduledTrain,
} from './seller-oebb-values.js'

type ScheduledTrain = Pick<SellerItineraryLeg, 'departure' | 'arrival' | 'trainCategory' | 'trainNumber'>

const TERM_FIELDS = ['trainBinding', 'refund', 'exchange', 'seatReservation', 'localTransit'] as const

const EXPECTED_TERMS = new Map<string, () => SellerFareTerms>([
	['NON-FLEX', nonFlexTerms],
	['FLEX', flexTerms],
])

const providerIdentifier = (station: SellerStationIdentity | null): string | null => {
	const value = station?.identifiers.find(identifier => identifier.startsWith(`${OEBB_SELLER_ID}:`))
		?.slice(`${OEBB_SELLER_ID}:`.length).trim()
	return value && /^\d{1,9}$/.test(value) ? value : null
}

const validityKey = (validity: SellerFareValidity): string =>
	validity.kind === 'period' ? `period:${validity.days}` : validity.kind

const termsMatch = (terms: SellerFareTerms, expected: SellerFareTerms): boolean =>
	TERM_FIELDS.every(field => terms[field] === expected[field]) &&
	validityKey(terms.validity) === validityKey(expected.validity)

const sameStateTrain = (stateLeg: AutomatedSellerCheckoutLeg, expected: ScheduledTrain): boolean =>
	normalizedTrain(stateLeg.trainCategory) === normalizedTrain(expected.trainCategory ?? '') &&
	stateLeg.trainNumber === expected.trainNumber

/** Whether a checkout leg reproduces the requested departure, arrival and train. */
export const sameStateSchedule = (stateLeg: AutomatedSellerCheckoutLeg, expected: ScheduledTrain): boolean =>
	stateLeg.departure === expected.departure && stateLeg.arrival === expected.arrival &&
	sameStateTrain(stateLeg, expected)

const sameRequestEnds = (state: AutomatedSellerCheckoutState, request: SellerQuoteRequest): boolean =>
	state.originId === providerIdentifier(request.origin) &&
	state.destinationId === providerIdentifier(request.destination) &&
	state.isoDay === request.isoDay

/** An OEBB second-class handoff for the requested ends and day, or null. */
export const oebbHandoffState = (
	href: string,
	request: SellerQuoteRequest,
): AutomatedSellerCheckoutState | null => {
	const state = parseAutomatedSellerCheckoutLink(href)
	if (state?.providerId !== OEBB_SELLER_ID || !state.handoffToken || state.travelClass !== 'second') {
		return null
	}
	return sameRequestEnds(state, request) ? state : null
}

const sameStateStops = (stateLeg: AutomatedSellerCheckoutLeg, requestLeg: SellerItineraryLeg | undefined): boolean =>
	stateLeg.originId === providerIdentifier(requestLeg?.origin ?? null) &&
	stateLeg.destinationId === providerIdentifier(requestLeg?.destination ?? null)

const automatedBookingMatches = (
	href: string,
	evidence: OebbExactFareEvidence,
	context: OebbExactFareContext,
): boolean => {
	const state = oebbHandoffState(href, context.request)
	if (state?.fareId !== evidence.fareId || state.fareName !== evidence.fareName) {
		return false
	}
	const stateLeg = state.legs.length === 1 ? state.legs[0] : undefined
	return stateLeg !== undefined &&
		sameStateStops(stateLeg, context.request.itinerary.legs[0]) &&
		sameStateSchedule(stateLeg, context.leg)
}

const validFareIdentity = (evidence: OebbExactFareEvidence): boolean =>
	CONNECTION_ID.test(evidence.connectionId) && FARE_ID.test(evidence.fareId) && SAFE_TEXT.test(evidence.fareName)

/** Whether the terms are exactly the measured terms of this OEBB fare flexibility. */
export const fareTermsKnown = (flexibility: string, terms: SellerFareTerms): boolean => {
	const expected = EXPECTED_TERMS.get(flexibility)
	return expected !== undefined && termsMatch(terms, expected())
}

const validTerms = (evidence: OebbExactFareEvidence): boolean =>
	fareTermsKnown(evidence.flexibility, evidence.terms)

const validTotal = ({ total }: OebbExactFareEvidence): boolean =>
	total.currency === 'EUR' && Number.isFinite(total.amount) && total.amount > 0 &&
	closeMoney(total.amount, Math.round(total.amount * 100) / 100)

/** A separately bookable second-class seat with a positive price. */
export const validReservationEvidence = (evidence: OebbReservationOnlyEvidence): boolean =>
	FARE_ID.test(evidence.offerId) && evidence.travelClass === 'second' &&
	Number.isFinite(evidence.amountEur) && evidence.amountEur > 0

const validSeatEvidence = (evidence: OebbExactFareEvidence): boolean => {
	const seatPrice = evidence.optionalSeatPriceEur
	const reservation = evidence.reservationOnly
	if (!Number.isFinite(seatPrice) || seatPrice < 0 || !FARE_ID.test(reservation.offerId)) {
		return false
	}
	return reservation.travelClass === 'second' && closeMoney(reservation.amountEur, seatPrice)
}

const validBooking = (evidence: OebbExactFareEvidence, context: OebbExactFareContext): boolean =>
	evidence.booking.precision === 'fare' && evidence.booking.automation === 'same-origin-webview' &&
	automatedBookingMatches(evidence.booking.href, evidence, context)

/** Whether one leg proves the context's ends, times and train. */
export const legMatchesContext = (
	leg: OebbExactLegEvidence,
	context: OebbExactFareContext,
	ends: { originEva: number, destinationEva: number },
): boolean => sameEndpoints(leg, ends.originEva, ends.destinationEva) && sameScheduledTrain(leg, context.leg)

const validEvidenceLeg = (evidence: OebbExactFareEvidence, context: OebbExactFareContext): boolean => {
	const leg = evidence.legs.length === 1 ? evidence.legs[0] : undefined
	return leg !== undefined && legMatchesContext(leg, context, {
		originEva: context.leg.origin.eva,
		destinationEva: context.leg.destination.eva,
	})
}

/** Every proof one resolved fare must carry before it may become a quote. */
const EVIDENCE_CHECKS: ReadonlyArray<(evidence: OebbExactFareEvidence, context: OebbExactFareContext) => boolean> = [
	validFareIdentity,
	validTotal,
	validSeatEvidence,
	validTerms,
	validEvidenceLeg,
	validBooking,
]

export const evidenceIsExact = (
	evidence: OebbExactFareEvidence,
	context: OebbExactFareContext,
): boolean => EVIDENCE_CHECKS.every(check => check(evidence, context))

export const quoteFrom = (
	evidence: OebbExactFareEvidence,
	context: OebbExactFareContext,
): SellerFareQuote => ({
	id: `${OEBB_SELLER_ID}-${evidence.connectionId}-${evidence.fareId}`,
	providerId: OEBB_SELLER_ID,
	seller: { id: OEBB_SELLER_ID, name: OEBB_NAME },
	operators: [],
	fareName: evidence.fareName,
	quotedFor: {
		origin: context.request.origin,
		destination: context.request.destination,
		isoDay: context.request.isoDay,
		travelClass: context.request.travelClass,
	},
	itinerary: context.request.itinerary,
	total: evidence.total,
	completeness: {
		partyTotal: 'complete', itinerary: 'complete',
		requiredFees: 'included', requiredAddOns: 'none',
	},
	terms: evidence.terms,
	discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
	booking: { href: evidence.booking.href, precision: 'fare' },
})
