import type { SellerItinerary, SellerStationIdentity } from './seller-match.js'
import { sellerItinerariesMatch, sellerStationsMatch } from './seller-match.js'
import type { Traveller } from './types.js'

/** The exact requested carriage class. */
export type SellerTravelClass = 'first' | 'second'

/** A monetary party total with an explicit ISO 4217 currency. */
export interface SellerMoney {
	amount: number
	currency: string
}

/** The seller taking payment, distinct from the companies operating the trains. */
export interface SellerIdentity {
	id: string
	name: string
}

/** A company operating at least one rail leg of the quoted itinerary. */
export interface SellerOperatorIdentity {
	id: string
	name: string
}

/** The exact itinerary, endpoints, day, class and party a seller must quote. */
export interface SellerQuoteRequest {
	origin: SellerStationIdentity
	destination: SellerStationIdentity
	isoDay: string
	travelClass: SellerTravelClass
	travellers: readonly Traveller[]
	bikeCarriage: boolean
	itinerary: SellerItinerary
}

/** What the returned total actually covers. */
export interface SellerQuoteCompleteness {
	partyTotal: 'complete' | 'partial' | 'unknown'
	itinerary: 'complete' | 'partial' | 'unknown'
	requiredFees: 'included' | 'none' | 'excluded' | 'unknown'
	requiredAddOns: 'included' | 'none' | 'excluded' | 'unknown'
}

/** Whether the fare limits the traveller to the selected trains. */
export type SellerFareTrainBinding = 'bound' | 'unbound' | 'unknown'
/** The time scope within which the ticket is valid. */
export type SellerFareValidity =
	| { kind: 'itinerary' | 'day' | 'open' | 'unknown' }
	| { kind: 'period', days: number }
/** Whether and at what cost a fare may be refunded or exchanged. */
export type SellerFareChangeTerm = 'not-permitted' | 'permitted-free' | 'permitted-with-fee' | 'unknown'
/** Whether one named benefit is part of the fare. */
export type SellerFareInclusion = 'included' | 'not-included' | 'not-applicable' | 'unknown'

/** Normalized conditions needed to decide whether two fares offer the same utility. */
export interface SellerFareTerms {
	trainBinding: SellerFareTrainBinding
	validity: SellerFareValidity
	refund: SellerFareChangeTerm
	exchange: SellerFareChangeTerm
	seatReservation: SellerFareInclusion
	localTransit: SellerFareInclusion
}

/** How the seller handled one selected discount or travel pass. */
export type SellerDiscountTreatment =
	'applied' | 'not-applied' | 'not-supported' | 'not-applicable' | 'unknown'

/** Per-quote treatment of discounts and passes that can change out-of-pocket cost. */
export interface SellerDiscountTreatments {
	bahnCard: SellerDiscountTreatment
	deutschlandTicket: SellerDiscountTreatment
}

/** How precisely a seller link restores the quoted selection. */
export type SellerBookingPrecision =
	'fare' | 'itinerary' | 'route-time' | 'route-day' | 'route' | 'homepage'

/** Where checkout opens and how much the traveller still has to reselect. */
export interface SellerBookingLink {
	href: string
	precision: SellerBookingPrecision
}

/** The exact scope a seller says it priced. */
export interface SellerQuotedScope {
	origin: SellerStationIdentity
	destination: SellerStationIdentity
	isoDay: string
	travelClass: SellerTravelClass
}

/** One alternative seller's fare for an already selected rail itinerary. */
export interface SellerFareQuote {
	id: string
	providerId: string
	seller: SellerIdentity
	operators: readonly SellerOperatorIdentity[]
	fareName: string
	quotedFor: SellerQuotedScope
	itinerary: SellerItinerary
	total: SellerMoney
	completeness: SellerQuoteCompleteness
	terms: SellerFareTerms
	discounts: SellerDiscountTreatments
	booking: SellerBookingLink
}

/** A preflight incompatibility that should skip only this seller. */
export type SellerProviderBlockerCode =
	'route' | 'party' | 'travel-class' | 'day' | 'itinerary' |
	'bahncard' | 'deutschland-ticket' | 'add-on'

/** Why a provider cannot honestly price a request before making it. */
export interface SellerProviderBlocker {
	code: SellerProviderBlockerCode
	reason: string | null
}

/** A classified failure after a seller request was attempted. */
export type SellerProviderFailureCode =
	'network' | 'rate-limited' | 'challenge' | 'blocked' |
	'invalid-response' | 'incomplete-response' | 'unsupported-response'

/** A provider request failure, kept distinct from a valid empty result. */
export interface SellerProviderFailure {
	code: SellerProviderFailureCode
	retryable: boolean
	message: string | null
}

/** Seller quotes or an explicit request failure; an empty quote list is valid. */
export type SellerQuoteResult =
	| { kind: 'success', quotes: SellerFareQuote[] }
	| { kind: 'failure', failure: SellerProviderFailure }

/** A ticket seller that prices a selected itinerary, not a train operator registry entry. */
export interface SellerQuoteProvider {
	readonly id: string
	readonly name: string
	blocks (request: SellerQuoteRequest): SellerProviderBlocker | null
	quotes (request: SellerQuoteRequest): Promise<SellerQuoteResult>
}

const isMoney = (money: SellerMoney): boolean =>
	Number.isFinite(money.amount) && money.amount >= 0 && /^[A-Z]{3}$/.test(money.currency)

const knownValidity = (validity: SellerFareValidity): boolean =>
	validity.kind !== 'unknown' &&
	(validity.kind !== 'period' || (Number.isInteger(validity.days) && validity.days > 0))

const termsAreKnown = (terms: SellerFareTerms): boolean =>
	knownValidity(terms.validity) &&
	[
		terms.trainBinding, terms.refund, terms.exchange, terms.seatReservation, terms.localTransit,
	].every(term => term !== 'unknown')

const settledCost = (term: SellerQuoteCompleteness['requiredFees']): boolean =>
	term === 'included' || term === 'none'

const completenessIsComplete = (completeness: SellerQuoteCompleteness): boolean =>
	completeness.partyTotal === 'complete' &&
	completeness.itinerary === 'complete' &&
	settledCost(completeness.requiredFees) &&
	settledCost(completeness.requiredAddOns)

const discountsAreKnown = (discounts: SellerDiscountTreatments): boolean =>
	discounts.bahnCard !== 'unknown' && discounts.deutschlandTicket !== 'unknown'

const fareFactsAreKnown = (quote: SellerFareQuote): boolean =>
	completenessIsComplete(quote.completeness) &&
	discountsAreKnown(quote.discounts) &&
	termsAreKnown(quote.terms)

const hasText = (value: string): boolean => value.trim().length > 0

/** Whether a quote contains a complete, actionable party total. */
export const isCompleteSellerFareQuote = (quote: SellerFareQuote): boolean =>
	isMoney(quote.total) &&
	hasText(quote.fareName) &&
	fareFactsAreKnown(quote) &&
	hasText(quote.booking.href)

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

/** Whether the quote is for the request's exact endpoints, day, class and itinerary. */
export const sellerQuoteMatchesRequest = (
	quote: SellerFareQuote,
	request: SellerQuoteRequest,
): boolean =>
	ISO_DAY.test(request.isoDay) &&
	quote.quotedFor.isoDay === request.isoDay &&
	quote.quotedFor.travelClass === request.travelClass &&
	sellerQuoteRouteMatches(quote, request)

const sellerQuoteRouteMatches = (quote: SellerFareQuote, request: SellerQuoteRequest): boolean =>
	sellerStationsMatch(quote.quotedFor.origin, request.origin) &&
	sellerStationsMatch(quote.quotedFor.destination, request.destination) &&
	sellerItinerariesMatch(quote.itinerary, request.itinerary)

const sameValidity = (left: SellerFareValidity, right: SellerFareValidity): boolean => {
	if (left.kind !== right.kind) {
		return false
	}
	return left.kind !== 'period' || (right.kind === 'period' && left.days === right.days)
}

const EQUIVALENT_TERM_KEYS = [
	'trainBinding', 'refund', 'exchange', 'seatReservation', 'localTransit',
] as const satisfies ReadonlyArray<keyof SellerFareTerms>

/** Fare terms are equivalent only when every relevant term is known and equal. */
export const sellerFareTermsEquivalent = (left: SellerFareTerms, right: SellerFareTerms): boolean =>
	termsAreKnown(left) &&
	termsAreKnown(right) &&
	sameValidity(left.validity, right.validity) &&
	EQUIVALENT_TERM_KEYS.every(key => left[key] === right[key])

const BINDING_QUALITY: ReadonlyMap<SellerFareTrainBinding, number> = new Map([
	['bound', 0], ['unbound', 1],
])

const bindingQuality = (term: SellerFareTrainBinding): number | null => BINDING_QUALITY.get(term) ?? null

const validityQuality = (term: SellerFareValidity): number | null => {
	if (term.kind === 'unknown') {
		return null
	}
	if (term.kind === 'itinerary') {
		return 0
	}
	if (term.kind === 'day') {
		return 1
	}
	if (term.kind === 'period') {
		return 1 + term.days
	}
	return Number.POSITIVE_INFINITY
}

const CHANGE_QUALITY: ReadonlyMap<SellerFareChangeTerm, number> = new Map([
	['not-permitted', 0], ['permitted-with-fee', 1], ['permitted-free', 2],
])

const changeQuality = (term: SellerFareChangeTerm): number | null => CHANGE_QUALITY.get(term) ?? null

const INCLUSION_QUALITY: ReadonlyMap<SellerFareInclusion, number> = new Map([
	['not-included', 0], ['not-applicable', 1], ['included', 2],
])

const inclusionQuality = (term: SellerFareInclusion): number | null => INCLUSION_QUALITY.get(term) ?? null

const atLeast = (reference: number | null, candidate: number | null): boolean =>
	reference !== null && candidate !== null && candidate >= reference

export type SellerFareTradeoffKind =
	'train-binding' | 'validity' | 'refund' | 'exchange' | 'seat-reservation' | 'local-transit'

/** One fully known fare condition where the cheaper candidate gives up utility. */
export interface SellerFareTradeoff {
	kind: SellerFareTradeoffKind
	reference: string
	candidate: string
}

const validityValue = (value: SellerFareValidity): string =>
	value.kind === 'period' ? `period:${value.days}` : value.kind

interface SellerFareTermDimension {
	kind: SellerFareTradeoffKind
	referenceQuality: number | null
	candidateQuality: number | null
	reference: string
	candidate: string
}

const termDimensions = (
	reference: SellerFareTerms,
	candidate: SellerFareTerms,
): SellerFareTermDimension[] => [{
	kind: 'train-binding',
	referenceQuality: bindingQuality(reference.trainBinding),
	candidateQuality: bindingQuality(candidate.trainBinding),
	reference: reference.trainBinding,
	candidate: candidate.trainBinding,
}, {
	kind: 'validity',
	referenceQuality: validityQuality(reference.validity),
	candidateQuality: validityQuality(candidate.validity),
	reference: validityValue(reference.validity),
	candidate: validityValue(candidate.validity),
}, {
	kind: 'refund',
	referenceQuality: changeQuality(reference.refund),
	candidateQuality: changeQuality(candidate.refund),
	reference: reference.refund,
	candidate: candidate.refund,
}, {
	kind: 'exchange',
	referenceQuality: changeQuality(reference.exchange),
	candidateQuality: changeQuality(candidate.exchange),
	reference: reference.exchange,
	candidate: candidate.exchange,
}, {
	kind: 'seat-reservation',
	referenceQuality: inclusionQuality(reference.seatReservation),
	candidateQuality: inclusionQuality(candidate.seatReservation),
	reference: reference.seatReservation,
	candidate: candidate.seatReservation,
}, {
	kind: 'local-transit',
	referenceQuality: inclusionQuality(reference.localTransit),
	candidateQuality: inclusionQuality(candidate.localTransit),
	reference: reference.localTransit,
	candidate: candidate.localTransit,
}]

const isTradeoff = ({ referenceQuality, candidateQuality }: SellerFareTermDimension): boolean =>
	referenceQuality !== null && candidateQuality !== null && candidateQuality < referenceQuality

/** Return known disadvantages separately; null means the terms themselves are incomplete. */
export const sellerFareTermTradeoffs = (
	reference: SellerFareTerms,
	candidate: SellerFareTerms,
): SellerFareTradeoff[] | null => {
	if (!termsAreKnown(reference) || !termsAreKnown(candidate)) {
		return null
	}
	return termDimensions(reference, candidate)
		.filter(isTradeoff)
		.map(dimension => ({ kind: dimension.kind, reference: dimension.reference, candidate: dimension.candidate }))
}

/** Whether the candidate preserves or improves every known part of the reference fare. */
export const sellerFareTermsAtLeastAsGood = (
	reference: SellerFareTerms,
	candidate: SellerFareTerms,
): boolean =>
	termsAreKnown(reference) &&
	termsAreKnown(candidate) &&
	termDimensions(reference, candidate)
		.every(dimension => atLeast(dimension.referenceQuality, dimension.candidateQuality))

/** Monetary values can be compared only when both are valid and use one currency. */
export const sellerMoneyIsComparable = (left: SellerMoney, right: SellerMoney): boolean =>
	isMoney(left) && isMoney(right) && left.currency === right.currency

const completeQuoteForRequest = (request: SellerQuoteRequest, quote: SellerFareQuote): boolean =>
	isCompleteSellerFareQuote(quote) && sellerQuoteMatchesRequest(quote, request)

/** Whether two complete quotes can support a same-itinerary price claim. */
export const sellerQuotesAreComparable = (
	request: SellerQuoteRequest,
	left: SellerFareQuote,
	right: SellerFareQuote,
): boolean =>
	completeQuoteForRequest(request, left) &&
	completeQuoteForRequest(request, right) &&
	sellerMoneyIsComparable(left.total, right.total) &&
	sellerFareTermsAtLeastAsGood(left.terms, right.terms)

/** The candidate's price position relative to the reference seller. */
export type SellerQuoteComparisonKind = 'cheaper' | 'level' | 'dearer'

/** A signed alternative-seller saving against the reference quote. */
export interface SellerQuoteComparison {
	kind: SellerQuoteComparisonKind
	saving: SellerMoney
}

const PRICE_NOISE = 0.01

const comparisonKind = (amount: number): SellerQuoteComparisonKind => {
	if (amount > PRICE_NOISE) {
		return 'cheaper'
	}
	return amount < -PRICE_NOISE ? 'dearer' : 'level'
}

/** Compare complete equivalent quotes, returning null whenever proof is incomplete. */
export const compareSellerQuotes = (
	request: SellerQuoteRequest,
	reference: SellerFareQuote,
	candidate: SellerFareQuote,
): SellerQuoteComparison | null => {
	if (!sellerQuotesAreComparable(request, reference, candidate)) {
		return null
	}
	const amount = Number((reference.total.amount - candidate.total.amount).toFixed(2))
	return { kind: comparisonKind(amount), saving: { amount, currency: reference.total.currency } }
}
