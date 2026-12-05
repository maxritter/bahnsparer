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

const termsAreKnown = (terms: SellerFareTerms): boolean =>
	terms.trainBinding !== 'unknown' &&
	terms.validity.kind !== 'unknown' &&
	(terms.validity.kind !== 'period' || (Number.isInteger(terms.validity.days) && terms.validity.days > 0)) &&
	terms.refund !== 'unknown' &&
	terms.exchange !== 'unknown' &&
	terms.seatReservation !== 'unknown' &&
	terms.localTransit !== 'unknown'

/** Whether a quote contains a complete, actionable party total. */
export const isCompleteSellerFareQuote = (quote: SellerFareQuote): boolean =>
	isMoney(quote.total) &&
	quote.fareName.trim().length > 0 &&
	quote.completeness.partyTotal === 'complete' &&
	quote.completeness.itinerary === 'complete' &&
	(quote.completeness.requiredFees === 'included' || quote.completeness.requiredFees === 'none') &&
	(quote.completeness.requiredAddOns === 'included' || quote.completeness.requiredAddOns === 'none') &&
	quote.discounts.bahnCard !== 'unknown' &&
	quote.discounts.deutschlandTicket !== 'unknown' &&
	termsAreKnown(quote.terms) &&
	quote.booking.href.trim().length > 0

/** Whether the quote is for the request's exact endpoints, day, class and itinerary. */
export const sellerQuoteMatchesRequest = (
	quote: SellerFareQuote,
	request: SellerQuoteRequest,
): boolean =>
	/^\d{4}-\d{2}-\d{2}$/.test(request.isoDay) &&
	quote.quotedFor.isoDay === request.isoDay &&
	quote.quotedFor.travelClass === request.travelClass &&
	sellerStationsMatch(quote.quotedFor.origin, request.origin) &&
	sellerStationsMatch(quote.quotedFor.destination, request.destination) &&
	sellerItinerariesMatch(quote.itinerary, request.itinerary)

/** Fare terms are equivalent only when every relevant term is known and equal. */
export const sellerFareTermsEquivalent = (left: SellerFareTerms, right: SellerFareTerms): boolean =>
	termsAreKnown(left) &&
	termsAreKnown(right) &&
	left.trainBinding === right.trainBinding &&
	left.validity.kind === right.validity.kind &&
	(left.validity.kind !== 'period' ||
		(right.validity.kind === 'period' && left.validity.days === right.validity.days)) &&
	left.refund === right.refund &&
	left.exchange === right.exchange &&
	left.seatReservation === right.seatReservation &&
	left.localTransit === right.localTransit

const bindingQuality = (term: SellerFareTrainBinding): number | null =>
	term === 'bound' ? 0 : term === 'unbound' ? 1 : null

const validityQuality = (term: SellerFareValidity): number | null => {
	if (term.kind === 'unknown') return null
	if (term.kind === 'itinerary') return 0
	if (term.kind === 'day') return 1
	if (term.kind === 'period') return 1 + term.days
	return Number.POSITIVE_INFINITY
}

const changeQuality = (term: SellerFareChangeTerm): number | null =>
	term === 'not-permitted' ? 0 :
		term === 'permitted-with-fee' ? 1 :
			term === 'permitted-free' ? 2 : null

const inclusionQuality = (term: SellerFareInclusion): number | null =>
	term === 'not-included' ? 0 : term === 'not-applicable' ? 1 : term === 'included' ? 2 : null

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

/** Return known disadvantages separately; null means the terms themselves are incomplete. */
export const sellerFareTermTradeoffs = (
	reference: SellerFareTerms,
	candidate: SellerFareTerms,
): SellerFareTradeoff[] | null => {
	if (!termsAreKnown(reference) || !termsAreKnown(candidate)) return null
	const dimensions: Array<{
		kind: SellerFareTradeoffKind
		referenceQuality: number | null
		candidateQuality: number | null
		reference: string
		candidate: string
	}> = [{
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
	return dimensions.flatMap(dimension =>
		dimension.referenceQuality !== null && dimension.candidateQuality !== null &&
			dimension.candidateQuality < dimension.referenceQuality
			? [{ kind: dimension.kind, reference: dimension.reference, candidate: dimension.candidate }]
			: [])
}

/** Whether the candidate preserves or improves every known part of the reference fare. */
export const sellerFareTermsAtLeastAsGood = (
	reference: SellerFareTerms,
	candidate: SellerFareTerms,
): boolean =>
	termsAreKnown(reference) &&
	termsAreKnown(candidate) &&
	atLeast(bindingQuality(reference.trainBinding), bindingQuality(candidate.trainBinding)) &&
	atLeast(validityQuality(reference.validity), validityQuality(candidate.validity)) &&
	atLeast(changeQuality(reference.refund), changeQuality(candidate.refund)) &&
	atLeast(changeQuality(reference.exchange), changeQuality(candidate.exchange)) &&
	atLeast(inclusionQuality(reference.seatReservation), inclusionQuality(candidate.seatReservation)) &&
	atLeast(inclusionQuality(reference.localTransit), inclusionQuality(candidate.localTransit))

/** Monetary values can be compared only when both are valid and use one currency. */
export const sellerMoneyIsComparable = (left: SellerMoney, right: SellerMoney): boolean =>
	isMoney(left) && isMoney(right) && left.currency === right.currency

/** Whether two complete quotes can support a same-itinerary price claim. */
export const sellerQuotesAreComparable = (
	request: SellerQuoteRequest,
	left: SellerFareQuote,
	right: SellerFareQuote,
): boolean =>
	isCompleteSellerFareQuote(left) &&
	isCompleteSellerFareQuote(right) &&
	sellerQuoteMatchesRequest(left, request) &&
	sellerQuoteMatchesRequest(right, request) &&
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

/** Compare complete equivalent quotes, returning null whenever proof is incomplete. */
export const compareSellerQuotes = (
	request: SellerQuoteRequest,
	reference: SellerFareQuote,
	candidate: SellerFareQuote,
): SellerQuoteComparison | null => {
	if (!sellerQuotesAreComparable(request, reference, candidate)) return null
	const amount = Number((reference.total.amount - candidate.total.amount).toFixed(2))
	const kind: SellerQuoteComparisonKind = amount > PRICE_NOISE
		? 'cheaper'
		: amount < -PRICE_NOISE ? 'dearer' : 'level'
	return { kind, saving: { amount, currency: reference.total.currency } }
}
