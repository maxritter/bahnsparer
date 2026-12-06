import { describe, expect, it, vi } from 'vitest'
import { createSplitSellerResolver, refreshSplitSellerBooking } from '../../src/lib/split-seller.js'
import { sellerQuoteRequestForConnection } from '../../src/lib/seller-request.js'
import { defaultFareOptions, type Connection, type Leg } from '../../src/lib/types.js'
import type { SellerFareQuote, SellerQuoteProvider } from '../../src/lib/seller-quotes.js'
import type { SellerQuoteRegistry } from '../../src/lib/seller-registry.js'
import type { EcbRateProvider } from '../../src/lib/seller-fx.js'
import { makeEcbRateProvider } from '../support/factories.js'

const origin = { id: 'berlin', extId: '8011160', name: 'Berlin Hbf' }
const destination = { id: 'breclav', extId: '5400202', name: 'B\u0159eclav' }
const options = defaultFareOptions()
const connection = {
	departure: '2026-09-17T11:28:00+02:00', arrival: '2026-09-17T18:47:00+02:00',
	price: null, changes: 0, cancelled: false,
	legs: [{
		from: origin.name, to: destination.name, fromExtId: origin.extId, toExtId: destination.extId,
		departure: '2026-09-17T11:28:00+02:00', arrival: '2026-09-17T18:47:00+02:00',
		product: 'EC_IC', category: 'RJ', number: '175',
	} as Leg],
} as Connection
const context = { connection, origin, destination, options }
const request = sellerQuoteRequestForConnection(connection, origin, destination, options)!
const quote = (id = 'cd', amount = 1722, currency = 'CZK'): SellerFareQuote => ({
	id, providerId: id, seller: { id, name: id }, operators: [{ id: 'cd', name: '\u010cD' }],
	fareName: 'Vazany', quotedFor: { ...request }, itinerary: request.itinerary,
	total: { amount, currency }, booking: { href: `https://${id}.example/exact`, precision: 'fare' },
	completeness: { partyTotal: 'complete', itinerary: 'complete', requiredFees: 'included', requiredAddOns: 'none' },
	terms: { trainBinding: 'bound', validity: { kind: 'itinerary' }, refund: 'not-permitted', exchange: 'not-permitted', seatReservation: 'not-included', localTransit: 'not-included' },
	discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
})
const provider = (id: string, fares: SellerFareQuote[]): SellerQuoteProvider => ({
	id, name: id, blocks: () => null,
	quotes: vi.fn<SellerQuoteProvider['quotes']>(async () => ({ kind: 'success', quotes: fares })),
})
const registry = (providers: SellerQuoteProvider[]): SellerQuoteRegistry => ({
	providers, aliases: () => [], checkout: null,
	rates: makeEcbRateProvider({ rates: vi.fn<EcbRateProvider['rates']>(async () => ({ kind: 'success', table: {
		source: 'ECB', baseCurrency: 'EUR', observedOn: '2026-09-17', unitsPerEuro: { EUR: 1, CZK: 24 },
	} })) }),
})
const now = () => Date.parse('2026-09-17T08:00:00Z')

describe('exact split-segment seller quotes', () => {
	it('asks every eligible registry provider and keeps the complete cheapest fare with currency and terms', async () => {
		const cd = provider('cd', [quote()])
		const other = provider('other', [quote('other', 80, 'EUR')])
		const resolved = await createSplitSellerResolver(registry([cd, other]), now)(context)
		expect(cd.quotes).toHaveBeenCalledWith(request)
		expect(other.quotes).toHaveBeenCalledWith(request)
		expect(resolved.offer).toMatchObject({ price: 71.75, approximate: true, quote: { total: { amount: 1722, currency: 'CZK' }, terms: { refund: 'not-permitted' } } })
	})
	it.each(['train', 'time', 'endpoint', 'partial', 'terms', 'booking'] as const)('rejects %s mismatch or incomplete evidence', async kind => {
		const fare = quote()
		if (kind === 'train') fare.itinerary = { legs: [{ ...request.itinerary.legs[0], trainNumber: '257' }] }
		if (kind === 'time') fare.itinerary = { legs: [{ ...request.itinerary.legs[0], arrival: '2026-09-17T19:47:00+02:00' }] }
		if (kind === 'endpoint') fare.quotedFor = { ...fare.quotedFor, destination: { identifiers: ['eva:other'] } }
		if (kind === 'partial') fare.completeness = { ...fare.completeness, partyTotal: 'partial' }
		if (kind === 'terms') fare.terms = { ...fare.terms, refund: 'unknown' }
		if (kind === 'booking') fare.booking = { ...fare.booking, precision: 'route' }
		expect((await createSplitSellerResolver(registry([provider('cd', [fare])]), now)(context)).offer).toBeNull()
	})
	it('does not call unsupported parties and reports a provider failure independently', async () => {
		const blocked = provider('blocked', [quote('blocked')])
		blocked.blocks = () => ({ code: 'party', reason: null })
		const failed = provider('failed', [])
		failed.quotes = async () => { throw new Error('offline') }
		const result = await createSplitSellerResolver(registry([blocked, failed, provider('cd', [quote()])]), now)(context)
		expect(blocked.quotes).not.toHaveBeenCalled()
		expect(result.failures).toEqual(['failed'])
		expect(result.offer?.price).toBe(71.75)
	})
	it('rejects stale exchange rates', async () => {
		const result = await createSplitSellerResolver(registry([provider('cd', [quote()])]), () => now() + 30 * 86400_000)(context)
		expect(result.offer).toBeNull()
	})
	it.each(['trainBinding', 'refund', 'exchange'] as const)('never admits an unknown %s condition into the split UI', async term => {
		const fare = quote()
		fare.terms = { ...fare.terms, [term]: 'unknown' }
		expect((await createSplitSellerResolver(registry([provider('cd', [fare])]), now)(context)).offer).toBeNull()
	})
	it('refreshes only the same provider fare and refuses a changed native-currency price', async () => {
		const selected = quote()
		const catalogue = registry([provider('cd', [selected])])
		const offer = (await createSplitSellerResolver(catalogue, now)(context)).offer!
		expect(await refreshSplitSellerBooking(catalogue, offer)).toBe(selected.booking.href)
		catalogue.providers[0].quotes = async () => ({ kind: 'success', quotes: [quote('cd', 1800)] })
		expect(await refreshSplitSellerBooking(catalogue, offer)).toBeNull()
	})
})
