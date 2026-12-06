import { describe, expect, it, vi } from 'vitest'
import { runSellerAudit } from '../../src/lib/seller-audit.js'
import type { SellerQuoteRegistry } from '../../src/lib/seller-registry.js'
import type { SellerFareQuote, SellerQuoteProvider } from '../../src/lib/seller-quotes.js'
import { defaultFareOptions, type Connection, type FareOffer, type Station } from '../../src/lib/types.js'

const origin: Station = { id: 'a', extId: 'a', name: 'A', lat: 0, lon: 0 }
const destination: Station = { id: 'b', extId: 'b', name: 'B', lat: 1, lon: 1 }

const connection = (over: Partial<Connection> = {}): Connection => ({
	departure: '2026-10-13T08:00:00+02:00',
	arrival: '2026-10-13T10:00:00+02:00',
	durationMs: 2 * 60 * 60_000,
	changes: 0,
	price: 100,
	refreshToken: 'recon',
	legs: [{
		line: 'EC 43', product: 'EC_IC', category: 'EC', number: '43',
		from: 'A', to: 'B', fromExtId: 'a', toExtId: 'b', fromUic: null, toUic: null,
		departure: '2026-10-13T08:00:00+02:00', arrival: '2026-10-13T10:00:00+02:00',
		fromPlatform: null, toPlatform: null, fromPlatformActual: null, toPlatformActual: null,
		departureRealtime: null, arrivalRealtime: null, samePlatformAfter: false,
		direction: null, amenities: [], occupancy: null, cancelled: false,
	}],
	stopovers: [],
	occupancy: null,
	departureRealtime: null,
	arrivalRealtime: null,
	disruption: null,
	notices: [],
	hasPartialPrice: false,
	cancelled: false,
	runsOn: null,
	...over,
})

const dbFare = (): FareOffer => ({
	name: 'Super Sparpreis Europa', firstClass: false, price: 100,
	conditions: ['Zugbindung'], partial: false, requiresSecondClassTicket: false,
	bahncardSaving: null, isBahnCardOffer: false,
})

const provider = (price: number, currency = 'EUR'): SellerQuoteProvider => ({
	id: 'pkp',
	name: 'PKP Intercity',
	blocks: () => null,
	quotes: vi.fn(async request => {
		const quote: SellerFareQuote = {
			id: 'pkp-exact', providerId: 'pkp', seller: { id: 'pkp', name: 'PKP Intercity' },
			operators: [{ id: 'pkp', name: 'PKP Intercity' }], fareName: 'Super Promo International',
			quotedFor: {
				origin: request.origin, destination: request.destination,
				isoDay: request.isoDay, travelClass: request.travelClass,
			},
			itinerary: request.itinerary,
			total: { amount: price, currency },
			completeness: {
				partyTotal: 'complete', itinerary: 'complete',
				requiredFees: 'included', requiredAddOns: 'none',
			},
			terms: {
				trainBinding: 'bound', validity: { kind: 'itinerary' },
				refund: 'not-permitted', exchange: 'not-permitted',
				seatReservation: 'included', localTransit: 'not-included',
			},
			discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
			booking: { href: 'https://ebilet.intercity.pl/exact', precision: 'fare' },
		}
		return { kind: 'success' as const, quotes: [quote] }
	}),
})

const registry = (seller: SellerQuoteProvider): SellerQuoteRegistry => ({
	providers: [seller],
	aliases: (extId, _name) => [`pkp:${extId}`],
	rates: {
		rates: async () => ({
			kind: 'success',
			table: {
				source: 'ECB', baseCurrency: 'EUR', observedOn: '2026-10-13',
				unitsPerEuro: { EUR: 1, PLN: 4 },
			},
		}),
		toApproximateEur: async () => null,
		savingAgainstEuro: async () => null,
	},
	checkout: null,
})

describe('automatic seller audit', () => {
	it('runs the applicable seller and ranks an exact better fare without user input', async () => {
		const seller = provider(320, 'PLN')
		const offers = vi.fn(async () => [dbFare()])
		const outcome = await runSellerAudit({
			connection: connection(), origin, destination, options: defaultFareOptions(),
			registry: registry(seller), loadDbFares: offers,
			dbBookingHref: 'https://int.bahn.de/exact', nowMs: Date.parse('2026-10-13T12:00:00Z'),
		})

		expect(seller.quotes).toHaveBeenCalledTimes(1)
		expect(offers).toHaveBeenCalledTimes(1)
		expect(outcome?.bestSaving).toMatchObject({
			savingEur: 20, percent: 20, approximate: true,
			quote: { seller: { name: 'PKP Intercity' }, total: { amount: 320, currency: 'PLN' } },
		})
		expect(outcome?.coverage).toEqual([])
	})

	it('returns exact provider coverage without claiming a saving when DB has no full fare', async () => {
		const offers = vi.fn(async () => [dbFare()])
		const outcome = await runSellerAudit({
			connection: connection({ price: null, refreshToken: undefined }),
			origin, destination, options: defaultFareOptions(), registry: registry(provider(80)),
			loadDbFares: offers, dbBookingHref: 'https://int.bahn.de/exact',
			nowMs: Date.parse('2026-10-13T12:00:00Z'),
		})

		expect(offers).not.toHaveBeenCalled()
		expect(outcome?.bestSaving).toBeNull()
		expect(outcome?.coverage[0]).toMatchObject({
			approximateEur: 80,
			quote: { seller: { name: 'PKP Intercity' } },
		})
	})

	it('keeps a seller failure visible without turning it into a false no-saving result', async () => {
		const failing: SellerQuoteProvider = {
			id: 'pkp', name: 'PKP Intercity', blocks: () => null,
			quotes: async () => ({
				kind: 'failure', failure: { code: 'network', retryable: true, message: null },
			}),
		}
		const outcome = await runSellerAudit({
			connection: connection(), origin, destination, options: defaultFareOptions(),
			registry: registry(failing), loadDbFares: async () => [dbFare()],
			dbBookingHref: 'https://int.bahn.de/exact', nowMs: Date.parse('2026-10-13T12:00:00Z'),
		})

		expect(outcome?.providerFailures).toEqual(['PKP Intercity'])
		expect(outcome?.bestSaving).toBeNull()
	})

	it('skips the audit entirely when no seller supports the selected connection', async () => {
		const blocked = provider(80)
		blocked.blocks = () => ({ code: 'route', reason: null })
		const outcome = await runSellerAudit({
			connection: connection(), origin, destination, options: defaultFareOptions(),
			registry: registry(blocked), loadDbFares: async () => [dbFare()],
			dbBookingHref: 'https://int.bahn.de/exact', nowMs: Date.parse('2026-10-13T12:00:00Z'),
		})

		expect(outcome).toBeNull()
		expect(blocked.quotes).not.toHaveBeenCalled()
	})
})
