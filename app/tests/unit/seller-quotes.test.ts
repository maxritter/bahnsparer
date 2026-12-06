import { describe, expect, it, vi } from 'vitest'
import type {
	SellerFareQuote, SellerFareTerms, SellerQuoteProvider, SellerQuoteRequest,
} from '../../src/lib/seller-quotes.js'
import {
	compareSellerQuotes, isCompleteSellerFareQuote, sellerFareTermsEquivalent,
	sellerFareTermTradeoffs, sellerFareTermsAtLeastAsGood, sellerMoneyIsComparable, sellerQuoteMatchesRequest,
	sellerQuotesAreComparable,
} from '../../src/lib/seller-quotes.js'
import type {
	SellerItinerary, SellerItineraryLeg, SellerStationIdentity,
} from '../../src/lib/seller-match.js'

const station = (identifier: string, aliases: readonly string[] = []): SellerStationIdentity => ({
	identifiers: [identifier, ...aliases],
})

const BERLIN = station('db:8011160', ['uic:80891160'])
const KOELN = station('db:8000207', ['uic:80800207'])

const leg = (over: Partial<SellerItineraryLeg> = {}): SellerItineraryLeg => ({
	mode: 'rail',
	origin: BERLIN,
	destination: KOELN,
	departure: '2026-09-10T08:00:00+02:00',
	arrival: '2026-09-10T12:00:00+02:00',
	trainCategory: 'ICE',
	trainNumber: '1050',
	...over,
})

const ITINERARY: SellerItinerary = { legs: [leg()] }

const TERMS: SellerFareTerms = {
	trainBinding: 'bound',
	validity: { kind: 'itinerary' },
	refund: 'not-permitted',
	exchange: 'not-permitted',
	seatReservation: 'not-included',
	localTransit: 'not-included',
}

const REQUEST: SellerQuoteRequest = {
	origin: BERLIN,
	destination: KOELN,
	isoDay: '2026-09-10',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: ITINERARY,
}

const quote = (over: Partial<SellerFareQuote> = {}): SellerFareQuote => ({
	id: 'quote-1',
	providerId: 'seller-api',
	seller: { id: 'seller', name: 'Ticket Seller' },
	operators: [{ id: 'db', name: 'DB Fernverkehr' }],
	fareName: 'Super Sparpreis Europa',
	quotedFor: {
		origin: BERLIN,
		destination: KOELN,
		isoDay: '2026-09-10',
		travelClass: 'second',
	},
	itinerary: ITINERARY,
	total: { amount: 49.99, currency: 'EUR' },
	completeness: {
		partyTotal: 'complete',
		itinerary: 'complete',
		requiredFees: 'included',
		requiredAddOns: 'none',
	},
	terms: TERMS,
	discounts: {
		bahnCard: 'not-applicable',
		deutschlandTicket: 'not-applicable',
	},
	booking: { href: 'https://seller.invalid/checkout', precision: 'itinerary' },
	...over,
})

describe('isCompleteSellerFareQuote', () => {
	it('keeps the seller separate from the companies operating the itinerary', () => {
		const complete = quote({
			seller: { id: 'oebb-shop', name: 'OEBB Ticketshop' },
			operators: [
				{ id: 'db', name: 'DB Fernverkehr' },
				{ id: 'oebb', name: 'OEBB-Personenverkehr' },
			],
		})
		expect(complete.seller.name).toBe('OEBB Ticketshop')
		expect(complete.operators.map(operator => operator.name)).toEqual([
			'DB Fernverkehr', 'OEBB-Personenverkehr',
		])
		expect(isCompleteSellerFareQuote(complete)).toBe(true)
	})

	it.each([
		['included fees and no add-ons', 'included', 'none'],
		['no fees and included add-ons', 'none', 'included'],
	] as const)('accepts a complete party total with %s', (_label, requiredFees, requiredAddOns) => {
		expect(isCompleteSellerFareQuote(quote({
			completeness: {
				partyTotal: 'complete',
				itinerary: 'complete',
				requiredFees,
				requiredAddOns,
			},
		}))).toBe(true)
	})

	it.each([
		['partial party', { partyTotal: 'partial', itinerary: 'complete', requiredFees: 'included', requiredAddOns: 'none' }],
		['unknown party', { partyTotal: 'unknown', itinerary: 'complete', requiredFees: 'included', requiredAddOns: 'none' }],
		['partial itinerary', { partyTotal: 'complete', itinerary: 'partial', requiredFees: 'included', requiredAddOns: 'none' }],
		['excluded fee', { partyTotal: 'complete', itinerary: 'complete', requiredFees: 'excluded', requiredAddOns: 'none' }],
		['unknown fee', { partyTotal: 'complete', itinerary: 'complete', requiredFees: 'unknown', requiredAddOns: 'none' }],
		['excluded add-on', { partyTotal: 'complete', itinerary: 'complete', requiredFees: 'included', requiredAddOns: 'excluded' }],
		['unknown add-on', { partyTotal: 'complete', itinerary: 'complete', requiredFees: 'included', requiredAddOns: 'unknown' }],
	] satisfies Array<[string, SellerFareQuote['completeness']]>)('rejects a %s total', (_label, completeness) => {
		expect(isCompleteSellerFareQuote(quote({ completeness }))).toBe(false)
	})

	it('requires explicit currency, discount treatment, terms and checkout', () => {
		expect(isCompleteSellerFareQuote(quote({ fareName: ' ' }))).toBe(false)
		expect(isCompleteSellerFareQuote(quote({ total: { amount: 49.99, currency: 'eur' } }))).toBe(false)
		expect(isCompleteSellerFareQuote(quote({
			discounts: { bahnCard: 'unknown', deutschlandTicket: 'not-applicable' },
		}))).toBe(false)
		expect(isCompleteSellerFareQuote(quote({
			terms: { ...TERMS, refund: 'unknown' },
		}))).toBe(false)
		expect(isCompleteSellerFareQuote(quote({
			booking: { href: ' ', precision: 'homepage' },
		}))).toBe(false)
	})
})

describe('sellerQuoteMatchesRequest', () => {
	it('requires the exact requested endpoints, day, class and every rail leg', () => {
		expect(sellerQuoteMatchesRequest(quote(), REQUEST)).toBe(true)
		expect(sellerQuoteMatchesRequest(quote({
			quotedFor: { ...quote().quotedFor, isoDay: '2026-09-11' },
		}), REQUEST)).toBe(false)
		expect(sellerQuoteMatchesRequest(quote({
			quotedFor: { ...quote().quotedFor, travelClass: 'first' },
		}), REQUEST)).toBe(false)
		expect(sellerQuoteMatchesRequest(quote({
			itinerary: { legs: [leg({ trainNumber: '1052' })] },
		}), REQUEST)).toBe(false)
	})

	it('accepts only explicitly shared endpoint aliases', () => {
		const aliased = quote({
			quotedFor: {
				...quote().quotedFor,
				origin: station('oebb:BERLIN', ['uic:80891160']),
				destination: station('oebb:KOELN', ['uic:80800207']),
			},
		})
		expect(sellerQuoteMatchesRequest(aliased, REQUEST)).toBe(true)

		const uncertain = quote({
			quotedFor: {
				...quote().quotedFor,
				origin: { identifiers: ['seller:berlin'], displayName: 'Berlin Hbf' },
			},
		})
		expect(sellerQuoteMatchesRequest(uncertain, REQUEST)).toBe(false)
	})
})

describe('sellerFareTermsEquivalent', () => {
	it('accepts the same fully known fare terms', () => {
		expect(sellerFareTermsEquivalent(TERMS, { ...TERMS })).toBe(true)
	})

	it('rejects a functional difference and fails closed on matching unknowns', () => {
		expect(sellerFareTermsEquivalent(TERMS, { ...TERMS, trainBinding: 'unbound' })).toBe(false)
		const unknown = { ...TERMS, refund: 'unknown' as const }
		expect(sellerFareTermsEquivalent(unknown, unknown)).toBe(false)
	})

	it('supports an exact multi-day validity period', () => {
		const period = { ...TERMS, validity: { kind: 'period' as const, days: 2 } }
		expect(sellerFareTermsEquivalent(period, { ...period })).toBe(true)
		expect(sellerFareTermsEquivalent(period, {
			...period, validity: { kind: 'period', days: 3 },
		})).toBe(false)
		expect(sellerFareTermsEquivalent(
			{ ...period, validity: { kind: 'period', days: 0 } },
			{ ...period, validity: { kind: 'period', days: 0 } },
		)).toBe(false)
	})
})

describe('sellerFareTermsAtLeastAsGood', () => {
	it('accepts a candidate with broader validity, better changes and an included seat', () => {
		expect(sellerFareTermsAtLeastAsGood(TERMS, {
			...TERMS,
			trainBinding: 'unbound',
			validity: { kind: 'period', days: 2 },
			refund: 'permitted-with-fee',
			exchange: 'permitted-free',
			seatReservation: 'included',
		})).toBe(true)
	})

	it('rejects one worse term and every unknown candidate term', () => {
		const flexibleReference: SellerFareTerms = {
			...TERMS,
			refund: 'permitted-with-fee',
		}
		expect(sellerFareTermsAtLeastAsGood(flexibleReference, TERMS)).toBe(false)
		expect(sellerFareTermsAtLeastAsGood(TERMS, {
			...TERMS,
			localTransit: 'unknown',
		})).toBe(false)
	})
})

describe('sellerFareTermTradeoffs', () => {
	it('reports every known disadvantage without treating better dimensions as a problem', () => {
		const reference: SellerFareTerms = {
			...TERMS,
			trainBinding: 'unbound',
			validity: { kind: 'day' },
			refund: 'permitted-free',
			exchange: 'permitted-with-fee',
			seatReservation: 'included',
		}
		const candidate: SellerFareTerms = {
			...TERMS,
			localTransit: 'included',
		}
		expect(sellerFareTermTradeoffs(reference, candidate)).toEqual([
			{ kind: 'train-binding', reference: 'unbound', candidate: 'bound' },
			{ kind: 'validity', reference: 'day', candidate: 'itinerary' },
			{ kind: 'refund', reference: 'permitted-free', candidate: 'not-permitted' },
			{ kind: 'exchange', reference: 'permitted-with-fee', candidate: 'not-permitted' },
			{ kind: 'seat-reservation', reference: 'included', candidate: 'not-included' },
		])
	})

	it('fails closed when either side contains an unknown condition', () => {
		expect(sellerFareTermTradeoffs(TERMS, { ...TERMS, exchange: 'unknown' })).toBeNull()
	})
})

describe('seller quote comparison', () => {
	it('does not compare different or invalid currencies', () => {
		expect(sellerMoneyIsComparable(
			{ amount: 49.99, currency: 'EUR' },
			{ amount: 400, currency: 'CZK' },
		)).toBe(false)
		expect(sellerMoneyIsComparable(
			{ amount: Number.NaN, currency: 'EUR' },
			{ amount: 40, currency: 'EUR' },
		)).toBe(false)
		expect(sellerQuotesAreComparable(REQUEST, quote(), quote({
			total: { amount: 400, currency: 'CZK' },
		}))).toBe(false)
	})

	it('calculates a saving only for complete equivalent quotes', () => {
		const reference = quote({ id: 'db', total: { amount: 69.99, currency: 'EUR' } })
		const candidate = quote({ id: 'oebb', total: { amount: 49.99, currency: 'EUR' } })
		expect(compareSellerQuotes(REQUEST, reference, candidate)).toEqual({
			kind: 'cheaper',
			saving: { amount: 20, currency: 'EUR' },
		})
		expect(compareSellerQuotes(REQUEST, reference, quote({
			completeness: { ...quote().completeness, partyTotal: 'partial' },
		}))).toBeNull()
		expect(compareSellerQuotes(REQUEST, reference, quote({
			terms: { ...TERMS, exchange: 'permitted-with-fee' },
		}))).toEqual({ kind: 'cheaper', saving: { amount: 20, currency: 'EUR' } })
		expect(compareSellerQuotes(REQUEST, {
			...reference,
			terms: { ...TERMS, exchange: 'permitted-with-fee' },
		}, quote())).toBeNull()
	})
})

describe('SellerQuoteProvider', () => {
	it('keeps preflight blockers and request failures distinct from no quotes', async () => {
		const provider: SellerQuoteProvider = {
			id: 'seller-api',
			name: 'Seller API',
			blocks: () => ({ code: 'travel-class', reason: 'Second class only' }),
			quotes: vi.fn<SellerQuoteProvider['quotes']>(async () => ({
				kind: 'failure',
				failure: { code: 'challenge', retryable: false, message: null },
			})),
		}
		expect(provider.blocks(REQUEST)).toEqual({
			code: 'travel-class', reason: 'Second class only',
		})
		expect(await provider.quotes(REQUEST)).toEqual({
			kind: 'failure',
			failure: { code: 'challenge', retryable: false, message: null },
		})

		const noQuotes: SellerQuoteProvider = {
			...provider,
			blocks: () => null,
			quotes: vi.fn<SellerQuoteProvider['quotes']>(async () => ({ kind: 'success', quotes: [] })),
		}
		expect(await noQuotes.quotes(REQUEST)).toEqual({ kind: 'success', quotes: [] })
	})
})
