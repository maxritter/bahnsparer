import type { SellerItinerary } from './seller-match.js'
import type {
	SellerFareChangeTerm, SellerFareInclusion, SellerFareQuote, SellerFareTerms, SellerFareTrainBinding,
	SellerFareValidity, SellerQuoteRequest,
} from './seller-quotes.js'
import { automatedBookingMatches } from './seller-request-booking-match.js'
import type { SbbExactBookingContext, SbbExactBookingLink, SbbExactBookingResolver } from './seller-sbb.js'
import { SBB_SELLER_ID, SBB_SELLER_NAME } from './seller-sbb-values.js'

const FULL_FLEX = 'FULL_FLEX'

interface RawPrice {
	amount?: number
	currencyCode?: string
}

interface RawCondition {
	condition?: string
}

interface RawFareProduct {
	code?: string
	description?: string
	provider?: string
	trainBound?: boolean
	conditions?: RawCondition[]
}

interface RawAdmission {
	products?: RawFareProduct[]
	includedAccommodations?: unknown[]
}

interface RawAccommodation {
	classification?: string
}

export interface RawOffer {
	id?: string
	travelClass?: string
	flexibility?: string
	totalPrice?: RawPrice
	admissions?: RawAdmission[]
	accommodations?: RawAccommodation[]
}

interface RawTravelOffer {
	tripId?: string
	offers?: RawOffer[]
}

export interface RawOffersResponse {
	travelOffers?: RawTravelOffer[]
}

/** What the fare product's English condition texts state. */
interface ConditionFacts {
	noChanges: boolean
	noRefund: boolean
	mentionsExchange: boolean
	mentionsRefund: boolean
	cityTicket: boolean
	selectedTrains: boolean
}

const conditionFacts = (product: RawFareProduct): ConditionFacts => {
	const conditions = (product.conditions ?? []).map(item => item.condition ?? '').join(' ')
	return {
		noChanges: /no exchange\s*\/\s*no refund/i.test(conditions),
		noRefund: /no refund/i.test(conditions),
		mentionsExchange: /exchange possible/i.test(conditions),
		mentionsRefund: /refund possible/i.test(conditions),
		cityTicket: /city-ticket/i.test(conditions),
		selectedTrains: /restricted to the booked train|only valid on trains\/days selected/i.test(conditions),
	}
}

const trainBindingFrom = (
	facts: ConditionFacts,
	product: RawFareProduct,
	fullFlex: boolean,
): SellerFareTrainBinding => {
	if (facts.selectedTrains || product.trainBound === true) {
		return 'bound'
	}
	return fullFlex ? 'unbound' : 'unknown'
}

const validityFrom = (facts: ConditionFacts, fullFlex: boolean): SellerFareValidity => {
	if (facts.selectedTrains) {
		return { kind: 'itinerary' }
	}
	return fullFlex ? { kind: 'day' } : { kind: 'unknown' }
}

/** A refund or exchange term: forbidden, permitted (free only when fully flexible) or unstated. */
const changeTermFrom = (forbidden: boolean, permitted: boolean, fullFlex: boolean): SellerFareChangeTerm => {
	if (forbidden) {
		return 'not-permitted'
	}
	if (!permitted) {
		return 'unknown'
	}
	return fullFlex ? 'permitted-free' : 'permitted-with-fee'
}

const LOCAL_TRANSIT_EXCLUDED_CODES = new Set(['SSP', 'SPP'])

const localTransitFrom = (facts: ConditionFacts, product: RawFareProduct): SellerFareInclusion => {
	if (facts.cityTicket) {
		return 'included'
	}
	return LOCAL_TRANSIT_EXCLUDED_CODES.has(product.code ?? '') ? 'not-included' : 'unknown'
}

const seatReservationFrom = (offer: RawOffer): SellerFareInclusion =>
	(offer.admissions ?? []).some(admission => (admission.includedAccommodations?.length ?? 0) > 0)
		? 'included'
		: 'not-included'

const termsFrom = (offer: RawOffer, product: RawFareProduct): SellerFareTerms => {
	const facts = conditionFacts(product)
	const fullFlex = offer.flexibility === FULL_FLEX
	return {
		trainBinding: trainBindingFrom(facts, product, fullFlex),
		validity: validityFrom(facts, fullFlex),
		refund: changeTermFrom(facts.noChanges || facts.noRefund, facts.mentionsRefund, fullFlex),
		exchange: changeTermFrom(facts.noChanges, facts.mentionsExchange, fullFlex),
		seatReservation: seatReservationFrom(offer),
		localTransit: localTransitFrom(facts, product),
	}
}

const exactBooking = (
	booking: SbbExactBookingLink | null,
	context: SbbExactBookingContext,
): booking is SbbExactBookingLink => automatedBookingMatches(booking, {
	sellerId: SBB_SELLER_ID,
	request: context.request,
	fareId: context.offerId,
})

/** The validated parts of one SBB offer that a quote needs. */
interface PricedOffer {
	id: string
	total: { amount: number, currency: string }
	product: RawFareProduct
	provider: string
	description: string
}

const offerTotal = (price: RawPrice | undefined): PricedOffer['total'] | null => {
	const amount = price?.amount
	const currency = price?.currencyCode
	if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 0 || !currency) {
		return null
	}
	return { amount: Number((amount / 100).toFixed(2)), currency }
}

const onlyFareProduct = (offer: RawOffer): RawFareProduct | null => {
	const products = (offer.admissions ?? []).flatMap(admission => admission.products ?? [])
	return products.length === 1 ? products[0] ?? null : null
}

const pricedOffer = (offer: RawOffer, request: SellerQuoteRequest): PricedOffer | null => {
	const expectedClass = request.travelClass === 'first' ? 'FIRST' : 'SECOND'
	if (offer.travelClass !== expectedClass || !offer.id) {
		return null
	}
	const total = offerTotal(offer.totalPrice)
	const product = onlyFareProduct(offer)
	if (!total || !product?.provider || !product.description) {
		return null
	}
	return { id: offer.id, total, product, provider: product.provider, description: product.description }
}

const mandatoryAccommodation = (offer: RawOffer): boolean =>
	(offer.accommodations ?? []).some(accommodation =>
		accommodation.classification !== undefined && accommodation.classification !== 'OPTIONAL')

const resolvedBooking = async (
	resolveExactBooking: SbbExactBookingResolver,
	context: SbbExactBookingContext,
): Promise<SbbExactBookingLink | null> => {
	try {
		return await resolveExactBooking(context)
	} catch {
		return null
	}
}

const operatorName = (provider: string): string => provider === 'DBA' ? 'DB Fernverkehr' : provider

/** The trip and itinerary every offer of one SBB answer is quoted for. */
export interface SbbQuoteContext {
	providerId: string
	request: SellerQuoteRequest
	tripId: string
	itinerary: SellerItinerary
	resolveExactBooking: SbbExactBookingResolver
}

/** One complete SBB quote with a verified exact booking link, or null. */
export const quoteFrom = async (offer: RawOffer, quote: SbbQuoteContext): Promise<SellerFareQuote | null> => {
	const { request } = quote
	const priced = pricedOffer(offer, request)
	if (!priced) {
		return null
	}
	const context: SbbExactBookingContext = {
		request,
		tripId: quote.tripId,
		offerId: priced.id,
		fareName: priced.description,
		flexibility: offer.flexibility ?? '',
		total: { ...priced.total },
	}
	const booking = await resolvedBooking(quote.resolveExactBooking, context)
	if (!exactBooking(booking, context)) {
		return null
	}
	return {
		id: priced.id,
		providerId: quote.providerId,
		seller: { id: SBB_SELLER_ID, name: SBB_SELLER_NAME },
		operators: [{ id: priced.provider, name: operatorName(priced.provider) }],
		fareName: priced.description,
		quotedFor: {
			origin: request.origin,
			destination: request.destination,
			isoDay: request.isoDay,
			travelClass: request.travelClass,
		},
		itinerary: quote.itinerary,
		total: { ...priced.total },
		completeness: {
			partyTotal: 'complete',
			itinerary: 'complete',
			requiredFees: 'included',
			requiredAddOns: mandatoryAccommodation(offer) ? 'excluded' : 'none',
		},
		terms: termsFrom(offer, priced.product),
		discounts: { bahnCard: 'not-applied', deutschlandTicket: 'not-applicable' },
		booking: { href: booking.href, precision: 'fare' },
	}
}
