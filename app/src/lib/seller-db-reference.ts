import type { SellerFareQuote, SellerFareTerms, SellerQuoteRequest } from './seller-quotes.js'
import type { Connection, FareOffer, FareOptions } from './types.js'
import { applyVoucher, type DbVoucher } from './voucher.js'

const PRICE_NOISE = 0.005

const termsFor = (offer: FareOffer): SellerFareTerms => {
	const name = offer.name.toLowerCase()
	if (name.includes('super sparpreis')) {
		return {
			trainBinding: 'bound',
			validity: { kind: 'itinerary' },
			refund: 'not-permitted',
			exchange: 'not-permitted',
			seatReservation: 'not-included',
			localTransit: 'not-included',
		}
	}
	if (name.includes('sparpreis')) {
		return {
			trainBinding: 'bound',
			validity: { kind: 'itinerary' },
			refund: 'permitted-with-fee',
			exchange: 'permitted-with-fee',
			seatReservation: 'not-included',
			localTransit: 'not-included',
		}
	}
	if (name.includes('flexpreis')) {
		return {
			trainBinding: 'unbound',
			validity: { kind: 'day' },
			refund: 'permitted-free',
			exchange: 'permitted-free',
			seatReservation: offer.firstClass ? 'included' : 'not-included',
			localTransit: offer.conditions.some(condition => /city-ticket/i.test(condition))
				? 'included' : 'not-included',
		}
	}
	return {
		trainBinding: 'unknown',
		validity: { kind: 'unknown' },
		refund: 'unknown',
		exchange: 'unknown',
		seatReservation: 'unknown',
		localTransit: 'unknown',
	}
}

/** Match DB recon's complete ticket to the selected connection price and class. */
export const dbReferenceFareOffer = (
	offers: readonly FareOffer[],
	connection: Connection,
	options: FareOptions,
): FareOffer | null => {
	if (connection.price === null || connection.hasPartialPrice) return null
	const firstClass = connection.firstClass ?? options.firstClass
	return offers.find(offer =>
		offer.firstClass === firstClass &&
		!offer.partial && !offer.requiresSecondClassTicket && !offer.isBahnCardOffer &&
		Math.abs(offer.price - (connection.price as number)) <= PRICE_NOISE) ?? null
}

/** Turn one exact DB recon fare into the reference used by seller comparisons. */
export const createDbSellerReference = ({
	request, offer, bookingHref, options, operatorNames, vouchers = [],
}: {
	request: SellerQuoteRequest
	offer: FareOffer
	bookingHref: string
	options: FareOptions
	operatorNames: readonly string[]
	/**
	 * The traveller's personal DB vouchers: the reference is what they would
	 * pay at bahn.de, and a shop has to beat THAT, not the list price.
	 */
	vouchers?: readonly DbVoucher[]
}): SellerFareQuote => ({
	id: `db-${offer.name}-${offer.firstClass ? 'first' : 'second'}-${offer.price}`,
	providerId: 'db',
	seller: { id: 'db', name: 'Deutsche Bahn' },
	operators: [...new Set(operatorNames.filter(name => name.trim().length > 0))]
		.map(name => ({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name })),
	fareName: offer.name,
	quotedFor: {
		origin: request.origin,
		destination: request.destination,
		isoDay: request.isoDay,
		travelClass: request.travelClass,
	},
	itinerary: request.itinerary,
	total: { amount: applyVoucher(offer.price, vouchers)?.price ?? offer.price, currency: 'EUR' },
	completeness: {
		partyTotal: 'complete',
		itinerary: 'complete',
		requiredFees: 'included',
		requiredAddOns: 'none',
	},
	terms: termsFor(offer),
	discounts: {
		bahnCard: options.travellers.some(traveller => traveller.bahncard !== null) ? 'applied' : 'not-applied',
		deutschlandTicket: options.travellers.some(traveller => traveller.deutschlandTicket === true)
			? 'applied' : 'not-applicable',
	},
	booking: { href: bookingHref, precision: 'itinerary' },
})
