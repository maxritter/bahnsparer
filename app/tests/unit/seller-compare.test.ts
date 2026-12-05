import { describe, expect, it, vi } from 'vitest'
import {
	quoteSellerProviders, rankSellerCoverage, rankSellerSavings, sellerSavingEvidence,
} from '../../src/lib/seller-compare.js'
import type {
	SellerFareQuote, SellerFareTerms, SellerQuoteProvider, SellerQuoteRequest,
} from '../../src/lib/seller-quotes.js'

const A = { identifiers: ['station:a'] }
const B = { identifiers: ['station:b'] }
const ITINERARY = {
	legs: [{
		mode: 'rail' as const,
		origin: A,
		destination: B,
		departure: '2026-10-13T08:00:00+02:00',
		arrival: '2026-10-13T10:00:00+02:00',
		trainCategory: 'EC',
		trainNumber: '43',
	}],
}
const REQUEST: SellerQuoteRequest = {
	origin: A,
	destination: B,
	isoDay: '2026-10-13',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', bahncard: null }],
	bikeCarriage: false,
	itinerary: ITINERARY,
}
const TERMS: SellerFareTerms = {
	trainBinding: 'bound',
	validity: { kind: 'itinerary' },
	refund: 'not-permitted',
	exchange: 'not-permitted',
	seatReservation: 'not-included',
	localTransit: 'not-included',
}
const quote = (
	id: string,
	amount: number,
	currency = 'EUR',
	terms: SellerFareTerms = TERMS,
	precision: SellerFareQuote['booking']['precision'] = 'fare',
): SellerFareQuote => ({
	id,
	providerId: id,
	seller: { id, name: id.toUpperCase() },
	operators: [{ id: 'operator', name: 'Operator' }],
	fareName: 'Saver',
	quotedFor: { origin: A, destination: B, isoDay: '2026-10-13', travelClass: 'second' },
	itinerary: ITINERARY,
	total: { amount, currency },
	completeness: {
		partyTotal: 'complete', itinerary: 'complete', requiredFees: 'included', requiredAddOns: 'none',
	},
	terms,
	discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
	booking: { href: `https://${id}.invalid/exact`, precision },
})

const RATES = {
	source: 'ECB' as const,
	baseCurrency: 'EUR' as const,
	observedOn: '2026-10-13',
	unitsPerEuro: { EUR: 1, PLN: 4, CHF: 0.94 },
}
const NOW = Date.parse('2026-10-13T12:00:00Z')

describe('seller provider orchestration', () => {
	it('keeps failures independent and skips blocked providers without calling them', async () => {
		const blockedQuotes = vi.fn(async () => ({ kind: 'success' as const, quotes: [] }))
		const providers: SellerQuoteProvider[] = [{
			id: 'blocked', name: 'Blocked',
			blocks: () => ({ code: 'party', reason: null }),
			quotes: blockedQuotes,
		}, {
			id: 'good', name: 'Good', blocks: () => null,
			quotes: async () => ({ kind: 'success', quotes: [quote('good', 40)] }),
		}, {
			id: 'failed', name: 'Failed', blocks: () => null,
			quotes: async () => { throw new Error('offline') },
		}]
		const results = await quoteSellerProviders(providers, REQUEST)

		expect(blockedQuotes).not.toHaveBeenCalled()
		expect(results).toMatchObject([
			{ providerId: 'blocked', result: { kind: 'success', quotes: [] } },
			{ providerId: 'good', result: { kind: 'success' } },
			{ providerId: 'failed', result: { kind: 'failure', failure: { code: 'network' } } },
		])
	})
})

describe('seller saving evidence', () => {
	it('compares exact EUR and ECB-normalized foreign offers', () => {
		const db = quote('db', 100)
		expect(sellerSavingEvidence(REQUEST, db, quote('sncf', 80), RATES, NOW)).toMatchObject({
			savingEur: 20, percent: 20, approximate: false, rate: null,
		})
		expect(sellerSavingEvidence(REQUEST, db, quote('pkp', 320, 'PLN'), RATES, NOW)).toMatchObject({
			savingEur: 20, percent: 20, approximate: true,
			rate: { source: 'ECB', currency: 'PLN', unitsPerEuro: 4 },
			cardOrIssuerFxFeesExcluded: true,
		})
	})

	it('accepts known disadvantages but still rejects incomplete or non-actionable proof', () => {
		const referenceTerms: SellerFareTerms = { ...TERMS, refund: 'permitted-with-fee' }
		const better = { ...TERMS, refund: 'permitted-free' as const }
		const db = quote('db', 100, 'EUR', referenceTerms)
		expect(sellerSavingEvidence(REQUEST, db, quote('better', 80, 'EUR', better), RATES, NOW)).not.toBeNull()
		expect(sellerSavingEvidence(REQUEST, db, quote('worse', 70), RATES, NOW)).toMatchObject({
			tradeoffs: [{
				kind: 'refund', reference: 'permitted-with-fee', candidate: 'not-permitted',
			}],
		})
		expect(sellerSavingEvidence(REQUEST, db, quote('unknown', 60, 'EUR', {
			...better, exchange: 'unknown',
		}), RATES, NOW)).toBeNull()
		expect(sellerSavingEvidence(REQUEST, db, quote('missing-rate', 200, 'SEK'), RATES, NOW)).toBeNull()
		expect(sellerSavingEvidence(
			REQUEST, db, quote('manual-fare', 50, 'EUR', TERMS, 'itinerary'), RATES, NOW,
		)).toBeNull()
	})

	it('ranks only positive proof by euro saving', () => {
		const results = [{
			providerId: 'mixed', providerName: 'Mixed',
			result: {
				kind: 'success' as const,
				quotes: [quote('small', 95), quote('large', 300, 'PLN'), quote('dearer', 101)],
			},
		}]
		expect(rankSellerSavings(REQUEST, quote('db', 100), results, RATES, NOW)
			.map(result => result.quote.id)).toEqual(['large', 'small'])
	})
})

describe('seller fallback coverage', () => {
	it('ranks complete priced fallbacks without claiming a saving', () => {
		const results = [{
			providerId: 'coverage', providerName: 'Coverage',
			result: {
				kind: 'success' as const,
				quotes: [quote('chf', 94, 'CHF'), quote('eur', 105)],
			},
		}]
		const coverage = rankSellerCoverage(REQUEST, results, RATES, NOW)
		expect(coverage.map(result => result.quote.id)).toEqual(['chf', 'eur'])
		expect(coverage[0]).toMatchObject({
			approximateEur: 100,
			cardOrIssuerFxFeesExcluded: true,
		})
	})

	it('does not expose coverage that still needs a manual fare selection', () => {
		const results = [{
			providerId: 'manual', providerName: 'Manual',
			result: {
				kind: 'success' as const,
				quotes: [quote('manual', 49, 'EUR', TERMS, 'itinerary')],
			},
		}]
		expect(rankSellerCoverage(REQUEST, results, RATES, NOW)).toEqual([])
	})
})
