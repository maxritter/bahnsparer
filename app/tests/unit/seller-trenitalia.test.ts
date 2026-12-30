import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { SellerItinerary, SellerStationIdentity } from '../../src/lib/seller-match.js'
import {
	compareSellerQuotes, isCompleteSellerFareQuote, sellerQuoteMatchesRequest,
	type SellerFareQuote, type SellerQuoteRequest,
} from '../../src/lib/seller-quotes.js'
import { parseAutomatedSellerCheckoutLink } from '../../src/lib/seller-checkout-link.js'
import {
	createTrenitaliaAutomatedBookingResolver, createTrenitaliaCheckoutHandoffStore,
} from '../../src/lib/seller-trenitalia-checkout.js'
import {
	createTrenitaliaSellerProvider, type TrenitaliaCookieJar, type TrenitaliaCookieSession,
	type TrenitaliaExactBookingResolver, type TrenitaliaSellerProviderOptions,
	type TrenitaliaStationRecord,
} from '../../src/lib/seller-trenitalia.js'
import type { Transport, TransportRequest, TransportResponse } from '../../src/lib/types.js'

interface Fixture {
	solutions: object
	reservation: object
	cart: object
	partialFrankfurt: object
}

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = JSON.parse(readFileSync(
	join(HERE, '..', 'fixtures', 'seller-trenitalia-muenchen-verona.json'),
	'utf8',
)) as Fixture

const adultStandard = <T>(value: T): T => JSON.parse(JSON.stringify(value)
	.replaceAll('Sparschiene Adult', 'ADULT/STANDARD')
	.replaceAll('change and refund not allowed.', 'Standard adult fare.')
	.replaceAll('24.4', '113.8')) as T

const readOnlySolutions = (): object => {
	const data = JSON.parse(JSON.stringify(FIXTURE.solutions)) as {
		solutions: Array<{
			solution: { price: { amount: number, currency: string, indicative: boolean } }
			grids: Array<{
				selectedOfferId: number
				services: Array<{ offers: Array<{
					offerId: number
					price: { amount: number, currency: string, indicative: boolean }
				}> }>
			}>
		}>
	}
	for (const envelope of data.solutions) {
		const grid = envelope.grids[0]
		const offer = grid?.services.flatMap(service => service.offers)
			.find(candidate => candidate.offerId === grid.selectedOfferId)
		if (!offer) continue
		offer.price.indicative = false
		envelope.solution.price = { ...offer.price }
	}
	return data
}

const MUENCHEN: SellerStationIdentity = {
	identifiers: ['db:8000261', 'trenitalia:800020347'],
	displayName: 'Muenchen Hbf',
}
const VERONA: SellerStationIdentity = {
	identifiers: ['db:8302430', 'trenitalia:830002430'],
	displayName: 'Verona Porta Nuova',
}
const FRANKFURT: SellerStationIdentity = {
	identifiers: ['db:8000105', 'trenitalia:800011068'],
	displayName: 'Frankfurt (main) Hbf',
}
const ZUERICH: SellerStationIdentity = {
	identifiers: ['db:8503000', 'trenitalia:850003000'],
	displayName: 'Zuerich Hb',
}
const MILANO: SellerStationIdentity = {
	identifiers: ['db:8300046', 'trenitalia:830001700'],
	displayName: 'Milano Centrale',
}

const ITINERARY: SellerItinerary = {
	legs: [{
		mode: 'rail',
		origin: MUENCHEN,
		destination: VERONA,
		departure: '2026-10-13T11:23:00.000+02:00',
		arrival: '2026-10-13T16:59:00.000+02:00',
		trainCategory: 'RJ',
		trainNumber: '85',
	}],
}

const REQUEST: SellerQuoteRequest = {
	origin: MUENCHEN,
	destination: VERONA,
	isoDay: '2026-10-13',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: ITINERARY,
}

const MULTI_LEG_MILAN_REQUEST: SellerQuoteRequest = {
	...REQUEST,
	origin: MUENCHEN,
	destination: MILANO,
	isoDay: '2027-01-14',
	itinerary: {
		legs: [{
			mode: 'rail', origin: MUENCHEN, destination: VERONA,
			departure: '2027-01-14T09:32:00.000+01:00',
			arrival: '2027-01-14T15:01:00.000+01:00',
			trainCategory: 'RJ', trainNumber: '83',
		}, {
			mode: 'rail', origin: VERONA, destination: MILANO,
			departure: '2027-01-14T16:02:00.000+01:00',
			arrival: '2027-01-14T17:16:00.000+01:00',
			trainCategory: 'FR', trainNumber: '9740',
		}],
	},
}

const PARTIAL_REQUEST: SellerQuoteRequest = {
	...REQUEST,
	origin: FRANKFURT,
	destination: MILANO,
	itinerary: {
		legs: [{
			mode: 'rail', origin: FRANKFURT, destination: ZUERICH,
			departure: '2026-10-13T06:50:00.000+02:00',
			arrival: '2026-10-13T11:03:00.000+02:00',
			trainCategory: 'ICE', trainNumber: '275',
		}, {
			mode: 'rail', origin: ZUERICH, destination: MILANO,
			departure: '2026-10-13T11:33:00.000+02:00',
			arrival: '2026-10-13T14:50:00.000+02:00',
			trainCategory: 'EC', trainNumber: '19',
		}],
	},
}

const ZUERICH_MILANO_REQUEST: SellerQuoteRequest = {
	...REQUEST,
	origin: ZUERICH,
	destination: MILANO,
	isoDay: '2027-01-14',
	itinerary: {
		legs: [{
			mode: 'rail', origin: ZUERICH, destination: MILANO,
			departure: '2027-01-14T10:33:00.000+01:00',
			arrival: '2027-01-14T14:51:00.000+01:00',
			trainCategory: 'EC', trainNumber: '21',
		}],
	},
}

const STATIONS: TrenitaliaStationRecord[] = [
	{ id: 800020347, name: 'Muenchen Hbf', identity: MUENCHEN },
	{ id: 830002430, name: 'Verona Porta Nuova', identity: VERONA },
	{ id: 800011068, name: 'Frankfurt (main) Hbf', identity: FRANKFURT },
	{ id: 850003000, name: 'Zuerich Hb', identity: ZUERICH },
	{ id: 830001700, name: 'Milano Centrale', identity: MILANO },
]

const resolveRequestStation: TrenitaliaSellerProviderOptions['resolveRequestStation'] = station => {
	const id = station.identifiers.find(identifier => identifier.startsWith('trenitalia:'))?.slice(11)
	return STATIONS.find(candidate => String(candidate.id) === id) ?? null
}

const resolveReturnedStation: TrenitaliaSellerProviderOptions['resolveReturnedStation'] = name =>
	STATIONS.find(candidate => candidate.name === name)?.identity ?? null

const response = (status: number, body: object | string): TransportResponse => ({
	status,
	body: typeof body === 'string' ? body : JSON.stringify(body),
})

interface HarnessOptions {
	solutions?: object
	reservation?: object
	cart?: object
	exactBooking?: TrenitaliaExactBookingResolver
	override?: (request: TransportRequest) => TransportResponse | null
	closeFails?: boolean
}

interface Harness {
	provider: ReturnType<typeof createTrenitaliaSellerProvider>
	requests: TransportRequest[]
	close: ReturnType<typeof vi.fn>
	createSession: ReturnType<typeof vi.fn>
	exactBooking: TrenitaliaExactBookingResolver
}

const harness = (options: HarnessOptions = {}): Harness => {
	const requests: TransportRequest[] = []
	const transport: Transport = vi.fn(async request => {
		requests.push(request)
		const replaced = options.override?.(request)
		if (replaced) return replaced
		if (request.url.endsWith('/ticket/solutions')) {
			return response(200, options.solutions ?? FIXTURE.solutions)
		}
		if (request.method === 'PUT' && request.url.includes('/cart/') && request.url.includes('/add?')) {
			return response(204, '')
		}
		if (request.method === 'POST' && request.url.includes('/reservation/create?')) {
			return response(200, options.reservation ?? FIXTURE.reservation)
		}
		if (request.method === 'GET' && request.url.includes('/cart?')) {
			return response(200, options.cart ?? FIXTURE.cart)
		}
		if (request.method === 'DELETE' && request.url.includes('/cart/')) {
			return response(204, '')
		}
		throw new Error(`Unexpected Trenitalia request ${request.method} ${request.url}`)
	})
	const close = vi.fn(async () => {
		if (options.closeFails) throw new Error('close failed')
	})
	const session: TrenitaliaCookieSession = {
		request: async (base, request) => base(request),
		close,
	}
	const createSession = vi.fn(async () => session)
	const cookieJar: TrenitaliaCookieJar = { createSession }
	const automatedBooking = createTrenitaliaAutomatedBookingResolver(
		createTrenitaliaCheckoutHandoffStore({
			randomBytes: () => new Uint8Array(32).fill(7),
		}),
	)
	const exactBooking = options.exactBooking ?? vi.fn(automatedBooking)
	return {
		requests,
		close,
		createSession,
		exactBooking,
		provider: createTrenitaliaSellerProvider({
			transport,
			cookieJar,
			resolveRequestStation,
			resolveReturnedStation,
			resolveExactBooking: exactBooking,
		}),
	}
}

const DB_QUOTE: SellerFareQuote = {
	id: 'db-rj85',
	providerId: 'db',
	seller: { id: 'db', name: 'DB' },
	operators: [{ id: 'db-fernverkehr', name: 'DB Fernverkehr' }],
	fareName: 'Super Sparpreis Europa',
	quotedFor: {
		origin: MUENCHEN, destination: VERONA, isoDay: '2026-10-13', travelClass: 'second',
	},
	itinerary: ITINERARY,
	total: { amount: 49.99, currency: 'EUR' },
	completeness: {
		partyTotal: 'complete', itinerary: 'complete', requiredFees: 'none', requiredAddOns: 'none',
	},
	terms: {
		trainBinding: 'bound', validity: { kind: 'itinerary' },
		refund: 'not-permitted', exchange: 'not-permitted',
		seatReservation: 'not-included', localTransit: 'not-included',
	},
	discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
	booking: { href: 'https://www.bahn.de/exact-rj85', precision: 'fare' },
}

const liveMultiLegMilanSolutions = () => ({
	cartId: 'cart-muc-mil',
	solutions: [{
		solution: {
			id: 'sol-muc-mil',
			origin: 'Muenchen Hbf',
			destination: 'Milano Centrale',
			departureTime: '2027-01-14T09:32:00.000+01:00',
			arrivalTime: '2027-01-14T17:16:00.000+01:00',
			status: 'SALEABLE',
			price: { currency: '\u20ac', amount: 49.5, indicative: true },
			trains: [
				{ description: 'DB AG 83', trainCategory: 'Rail jet', acronym: 'RJ', denomination: 'Rail jet DB AG', name: '83' },
				{ description: '9740', trainCategory: 'Frecciarossa', acronym: 'FR', denomination: 'FRECCIAROSSA', name: '9740' },
			],
			nodes: [
				{
					id: 'node-1', origin: 'Muenchen Hbf', destination: 'Verona Porta Nuova',
					departureTime: '2027-01-14T09:32:00.000+01:00', arrivalTime: '2027-01-14T15:01:00.000+01:00',
				},
				{
					id: 'node-2', origin: 'Verona Porta Nuova', destination: 'Milano Centrale',
					departureTime: '2027-01-14T16:02:00.000+01:00', arrivalTime: '2027-01-14T17:16:00.000+01:00',
				},
			],
		},
		grids: [
			{
				id: 'node-1', selectedOfferId: 123, selectedServiceId: 300009,
				services: [{
					id: 300009, name: '2\u00aa CLASSE',
					offers: [{
						offerId: 123, serviceId: 300009, serviceName: '2\u00aa CLASSE',
						name: 'Sparschiene Adult',
						description: 'Offer subject to limited availability, change and refund not allowed.',
						price: { currency: '\u20ac', amount: 36.6, indicative: true },
						status: 'SALEABLE', selected: true, selecteable: true,
						offerKeys: ['key-rj-2nd'],
					}],
				}],
			},
			{
				id: 'node-2', selectedOfferId: 1849, selectedServiceId: 30005,
				services: [{
					id: 30005, name: 'STANDARD',
					offers: [{
						offerId: 1849, serviceId: 30005, serviceName: 'STANDARD',
						name: 'FrecciaDAYS',
						description: 'Reservation change and refund not allowed. Limited seats',
						price: { currency: '\u20ac', amount: 12.9, indicative: false },
						status: 'SALEABLE', selected: true, selecteable: true,
						offerKeys: ['key-fr-std'],
					}],
				}],
			},
		],
	}],
})

const liveMultiLegMilanCart = () => ({
	status: 'TICKETS_ONLY',
	totalPrice: { currency: '\u20ac', amount: 49.5, indicative: false },
	solutionContainers: [{
		id: 'sol-muc-mil',
		totalPrice: { currency: '\u20ac', amount: 49.5, indicative: false },
		solutionSummary: {
			originId: 800020347, destinationId: 830001700,
			departureTime: '2027-01-14T09:32:00.000+01:00',
			arrivalTime: '2027-01-14T17:16:00.000+01:00',
			adults: 1, children: 0,
			totalPrice: { currency: '\u20ac', amount: 49.5, indicative: false },
		},
		otherServices: { additionalFees: [] },
		nodeSummaries: [
			{
				nodeView: {
					origin: 'Muenchen Hbf', destination: 'Verona Porta Nuova',
					departureTime: '2027-01-14T09:32:00.000+01:00', arrivalTime: '2027-01-14T15:01:00.000+01:00',
					train: { acronym: 'RJ', name: '83' },
				},
				price: { currency: '\u20ac', amount: 36.6, indicative: false },
				offerContainerSummaryViews: [{ offerSummaryViews: [{
					serviceId: 300009, serviceName: '2\u00aa CLASSE',
					offerId: 123, offerName: 'Sparschiene Adult',
					price: { currency: '\u20ac', amount: 36.6, indicative: false },
					seatInfo: [{ wagon: '24', seat: '67' }],
				}] }],
			},
			{
				nodeView: {
					origin: 'Verona Porta Nuova', destination: 'Milano Centrale',
					departureTime: '2027-01-14T16:02:00.000+01:00', arrivalTime: '2027-01-14T17:16:00.000+01:00',
					train: { acronym: 'FR', name: '9740' },
				},
				price: { currency: '\u20ac', amount: 12.9, indicative: false },
				offerContainerSummaryViews: [{ offerSummaryViews: [{
					serviceId: 30005, serviceName: 'STANDARD',
					offerId: 1849, offerName: 'FrecciaDAYS',
					price: { currency: '\u20ac', amount: 12.9, indicative: false },
					seatInfo: [{ wagon: '6', seat: '10D' }],
				}] }],
			},
		],
	}],
})

const liveZuerichMilanoSolutions = () => ({
	cartId: 'cart-zrh-mil',
	solutions: [{
		solution: {
			id: 'sol-ec21',
			origin: 'Zuerich Hb',
			destination: 'Milano Centrale',
			departureTime: '2027-01-14T10:33:00.000+01:00',
			arrivalTime: '2027-01-14T14:51:00.000+01:00',
			status: 'SALEABLE',
			price: { currency: '\u20ac', amount: 57.5, indicative: false },
			trains: [{ description: '21', trainCategory: 'EuroCity', acronym: 'EC', denomination: 'EuroCity', name: '21' }],
			nodes: [{
				id: 'node-ec21', origin: 'Zuerich Hb', destination: 'Milano Centrale',
				departureTime: '2027-01-14T10:33:00.000+01:00', arrivalTime: '2027-01-14T14:51:00.000+01:00',
			}],
		},
		grids: [{
			id: 'node-ec21', selectedOfferId: 1490, selectedServiceId: 323005,
			services: [
				{
					id: 323005, name: '2\u00aa Classe',
					offers: [
						{
							offerId: 999, serviceId: 323005, serviceName: '2\u00aa Classe', name: 'YOUNG',
							description: 'Youth discount offer.',
							price: { currency: '\u20ac', amount: 29, indicative: false },
							status: 'SALEABLE', selected: false, selecteable: true, offerKeys: ['key-young'],
						},
						{
							offerId: 1490, serviceId: 323005, serviceName: '2\u00aa Classe', name: 'Smart',
							description: 'Offer with several price levels. No change and no refund permitted.',
							price: { currency: '\u20ac', amount: 57.5, indicative: false },
							status: 'SALEABLE', selected: true, selecteable: true, offerKeys: ['key-smart-2'],
						},
					],
				},
				{
					id: 323002, name: '1\u00aa Classe',
					offers: [{
						offerId: 1490, serviceId: 323002, serviceName: '1\u00aa Classe', name: 'Smart',
						description: 'Offer with several price levels. No change and no refund permitted.',
						price: { currency: '\u20ac', amount: 98.5, indicative: false },
						status: 'SALEABLE', selected: false, selecteable: true, offerKeys: ['key-smart-1'],
					}],
				},
			],
		}],
	}],
})

describe('Trenitalia seller quote', () => {
	it('uses a non-indicative search total directly without whitelist/enabled or cart calls', async () => {
		const test = harness({ solutions: readOnlySolutions() })
		const result = await test.provider.quotes(REQUEST)

		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(1)
		const quote = result.quotes[0]
		expect(quote).toMatchObject({
			providerId: 'trenitalia',
			seller: { id: 'trenitalia', name: 'Trenitalia' },
			fareName: 'Sparschiene Adult',
			total: { amount: 24.4, currency: 'EUR' },
			terms: {
				trainBinding: 'bound', validity: { kind: 'itinerary' },
				refund: 'not-permitted', exchange: 'not-permitted',
				seatReservation: 'included', localTransit: 'not-included',
			},
			booking: {
				href: expect.stringContaining('bahnsparer-seller://open?state='),
				precision: 'fare', automation: 'same-origin-webview',
			},
		})
		expect(parseAutomatedSellerCheckoutLink(quote?.booking.href ?? '')).toMatchObject({
			providerId: 'trenitalia', originId: '800020347', destinationId: '830002430',
			handoffToken: '07'.repeat(32),
		})
		expect(quote && isCompleteSellerFareQuote(quote)).toBe(true)
		expect(quote && sellerQuoteMatchesRequest(quote, REQUEST)).toBe(true)
		expect(quote && compareSellerQuotes(REQUEST, DB_QUOTE, quote)).toEqual({
			kind: 'cheaper', saving: { amount: 25.59, currency: 'EUR' },
		})
		expect(test.requests.map(request => `${request.method} ${request.url}`)).toEqual([
			'POST https://www.lefrecce.it/Channels.Website.BFF.WEB/website/ticket/solutions',
		])
		expect(test.requests.some(request => /whitelist|cart|reservation|payment/i.test(request.url))).toBe(false)
		expect(test.close).toHaveBeenCalledOnce()
	})

	it('verifies an indicative DE-IT Railjet fare via reservation + cart and deletes the cart', async () => {
		const test = harness()
		const result = await test.provider.quotes(REQUEST)
		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(1)
		expect(result.quotes[0]).toMatchObject({
			fareName: 'Sparschiene Adult',
			total: { amount: 24.4, currency: 'EUR' },
			booking: { precision: 'fare', automation: 'same-origin-webview' },
		})
		expect(test.requests.map(request => `${request.method} ${new URL(request.url).pathname}`)).toEqual([
			'POST /Channels.Website.BFF.WEB/website/ticket/solutions',
			'PUT /Channels.Website.BFF.WEB/website/cart/cart-rj85/add',
			'POST /Channels.Website.BFF.WEB/website/reservation/create',
			'GET /Channels.Website.BFF.WEB/website/cart',
			'DELETE /Channels.Website.BFF.WEB/website/cart/cart-rj85',
		])
		expect(test.close).toHaveBeenCalledOnce()
	})

	it('rejects an unbookable indicative Railjet fare when reservation/create fails and cleans up the cart', async () => {
		const test = harness({
			override: request => request.url.includes('/reservation/create?')
				? response(400, { type: 'ERROR', originalCode: '999', message: 'Service not available' })
				: null,
		})
		expect(await test.provider.quotes(REQUEST)).toEqual({ kind: 'success', quotes: [] })
		expect(test.exactBooking).not.toHaveBeenCalled()
		expect(test.requests.some(request => request.method === 'DELETE' && request.url.includes('/cart/cart-rj85'))).toBe(true)
		expect(test.close).toHaveBeenCalledOnce()
	})

	it('rejects an indicative fare whose cart stays indicative or has additional fees', async () => {
		const badCart = JSON.parse(JSON.stringify(FIXTURE.cart)) as {
			solutionContainers: Array<{ otherServices: { additionalFees: unknown[] } }>
		}
		badCart.solutionContainers[0]!.otherServices = { additionalFees: [{ amount: 5 }] }
		const test = harness({ cart: badCart })
		expect(await test.provider.quotes(REQUEST)).toEqual({ kind: 'success', quotes: [] })
		expect(test.exactBooking).not.toHaveBeenCalled()
	})

	it('quotes a live-verified 2-leg Muenchen -> Milano (RJ + FR) chain with combined terms', async () => {
		const test = harness({
			solutions: liveMultiLegMilanSolutions(),
			reservation: {
				solutions: [{ id: 'sol-muc-mil', price: { currency: '\u20ac', amount: 49.5, indicative: false } }],
			},
			cart: liveMultiLegMilanCart(),
		})
		const result = await test.provider.quotes(MULTI_LEG_MILAN_REQUEST)
		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(1)
		expect(result.quotes[0]).toMatchObject({
			fareName: 'Sparschiene Adult + FrecciaDAYS',
			total: { amount: 49.5, currency: 'EUR' },
			operators: [
				{ id: 'db-fernverkehr', name: 'DB Fernverkehr' },
				{ id: 'trenitalia-operating', name: 'Trenitalia' },
			],
			terms: {
				trainBinding: 'bound', validity: { kind: 'itinerary' },
				refund: 'not-permitted', exchange: 'not-permitted',
				seatReservation: 'included', localTransit: 'not-included',
			},
		})
	})

	it('ignores restricted YOUNG offers and quotes both 2nd-class and 1st-class Zuerich -> Milano EC fares', async () => {
		const test2nd = harness({ solutions: liveZuerichMilanoSolutions() })
		const second = await test2nd.provider.quotes(ZUERICH_MILANO_REQUEST)
		expect(second).toMatchObject({
			kind: 'success',
			quotes: [{
				fareName: 'Smart',
				total: { amount: 57.5, currency: 'EUR' },
				quotedFor: { travelClass: 'second' },
			}],
		})
		// Non-indicative EC quote needs zero cart calls.
		expect(test2nd.requests).toHaveLength(1)

		const test1st = harness({ solutions: liveZuerichMilanoSolutions() })
		const first = await test1st.provider.quotes({ ...ZUERICH_MILANO_REQUEST, travelClass: 'first' })
		expect(first).toMatchObject({
			kind: 'success',
			quotes: [{
				fareName: 'Smart',
				total: { amount: 98.5, currency: 'EUR' },
				quotedFor: { travelClass: 'first' },
			}],
		})
		expect(test1st.requests).toHaveLength(1)
	})

	it('supports SEMI FLEX and passes offerId on non-default 1st-class indicative cart verification', async () => {
		const solutions = JSON.parse(JSON.stringify(FIXTURE.solutions)) as {
			solutions: Array<{
				solution: { price: { amount: number, currency: string, indicative: boolean } }
				grids: Array<{
					selectedOfferId: number
					selectedServiceId: number
					services: Array<{
						id: number
						name: string
						offers: Array<Record<string, unknown>>
					}>
				}>
			}>
		}
		solutions.solutions[0]!.grids[0]!.services.push({
			id: 300001,
			name: '1\u00aa CLASSE',
			offers: [{
				offerId: 1958, serviceId: 300001, serviceName: '1\u00aa CLASSE',
				name: 'SEMI FLEX',
				description: 'Offer subject to limited availability. Refund allowed with deductions up to 1 day before train departure.',
				price: { currency: '\u20ac', amount: 50.4, indicative: true },
				status: 'SALEABLE', selected: false, selecteable: true,
				offerKeys: ['key-1st-semiflex'],
			}],
		})
		const reservation = {
			solutions: [{ id: 'solution-rj85', price: { currency: '\u20ac', amount: 50.4, indicative: false } }],
		}
		const cart = JSON.parse(JSON.stringify(FIXTURE.cart))
		cart.totalPrice.amount = 50.4
		cart.solutionContainers[0].totalPrice.amount = 50.4
		cart.solutionContainers[0].solutionSummary.totalPrice.amount = 50.4
		cart.solutionContainers[0].nodeSummaries[0].price.amount = 50.4
		const ov = cart.solutionContainers[0].nodeSummaries[0].offerContainerSummaryViews[0].offerSummaryViews[0]
		ov.serviceId = 300001
		ov.serviceName = '1\u00aa CLASSE'
		ov.offerId = 1958
		ov.offerName = 'SEMI FLEX'
		ov.price.amount = 50.4

		const test = harness({ solutions, reservation, cart })
		const result = await test.provider.quotes({ ...REQUEST, travelClass: 'first' })
		expect(result).toMatchObject({
			kind: 'success',
			quotes: [{
				fareName: 'SEMI FLEX',
				total: { amount: 50.4, currency: 'EUR' },
				quotedFor: { travelClass: 'first' },
				terms: { refund: 'permitted-with-fee', exchange: 'not-permitted', seatReservation: 'included' },
			}],
		})
		const addRequest = test.requests.find(request => request.method === 'PUT')
		expect(addRequest?.url).toContain('offerId=key-1st-semiflex')
	})

	it('normalizes the official Railjet Adult/Standard refund conditions', async () => {
		const result = await harness({
			solutions: adultStandard(readOnlySolutions()),
		}).provider.quotes(REQUEST)
		expect(result.kind, JSON.stringify(result)).toBe('success')
		expect(result).toMatchObject({
			kind: 'success',
			quotes: [{
				fareName: 'ADULT/STANDARD', total: { amount: 113.8, currency: 'EUR' },
				terms: {
					trainBinding: 'bound', validity: { kind: 'itinerary' },
					refund: 'permitted-free', exchange: 'not-permitted',
					seatReservation: 'included', localTransit: 'not-included',
				},
				booking: { precision: 'fare' },
			}],
		})
	})

	it('treats an indicative partial itinerary as unavailable without exposing it', async () => {
		const exactBooking = vi.fn<TrenitaliaExactBookingResolver>()
		const test = harness({ solutions: FIXTURE.partialFrankfurt, exactBooking })
		expect(await test.provider.quotes(PARTIAL_REQUEST)).toEqual({ kind: 'success', quotes: [] })
		expect(exactBooking).not.toHaveBeenCalled()
		expect(test.requests.map(request => request.method)).toEqual(['POST'])
		expect(test.close).toHaveBeenCalledOnce()
	})

	it('exposes only non-secret evidence to the exact booking resolver', async () => {
		const automatedBooking = createTrenitaliaAutomatedBookingResolver(
			createTrenitaliaCheckoutHandoffStore({
				randomBytes: () => new Uint8Array(32).fill(8),
			}),
		)
		const exactBooking = vi.fn<TrenitaliaExactBookingResolver>(automatedBooking)
		const result = await harness({ solutions: readOnlySolutions(), exactBooking }).provider.quotes(REQUEST)
		expect(result).toMatchObject({ kind: 'success', quotes: [{ total: { amount: 24.4 } }] })
		expect(exactBooking).toHaveBeenCalledOnce()
		const context = exactBooking.mock.calls[0]?.[0]
		expect(context).toMatchObject({
			origin: { id: 800020347, name: 'Muenchen Hbf' },
			destination: { id: 830002430, name: 'Verona Porta Nuova' },
			departureTime: '2026-10-13T11:23:00.000',
			trains: [{ category: 'RJ', number: '85' }],
			fare: {
				name: 'Sparschiene Adult', amount: 24.4, currency: 'EUR',
				seatReservationIncluded: true,
			},
		})
		const serialized = JSON.stringify(context)
		expect(serialized).not.toMatch(/csrf|cartId|solutionId|token|cookie|offerKey/i)
	})

	it('requires the exact booking resolver for an otherwise valid read-only fare', async () => {
		const test = harness({
			solutions: readOnlySolutions(),
			exactBooking: vi.fn(async () => null),
		})
		expect(await test.provider.quotes(REQUEST)).toEqual({
			kind: 'failure',
			failure: {
				code: 'unsupported-response', retryable: false,
				message: 'Trenitalia konnte diese Verbindung nicht automatisch zur Buchung \u00f6ffnen.',
			},
		})
	})

	it('rejects a nominally exact external link that cannot restore the verified WebView state', async () => {
		const test = harness({
			solutions: readOnlySolutions(),
			exactBooking: vi.fn(async () => ({
				href: 'https://www.lefrecce.it/Channels.Website.WEB/?cid=app&lang=en',
				precision: 'fare' as const,
				automation: 'same-origin-webview' as const,
			})),
		})
		expect(await test.provider.quotes(REQUEST)).toMatchObject({
			kind: 'failure', failure: { code: 'unsupported-response', retryable: false },
		})
	})

	it('fails the quote when the isolated session cannot close', async () => {
		expect(await harness({ closeFails: true }).provider.quotes(REQUEST)).toEqual({
			kind: 'failure',
			failure: {
				code: 'network', retryable: true,
				message: 'Trenitalia konnte die Sitzung nicht schlie\u00dfen.',
			},
		})
	})
})

describe('Trenitalia preflight and failures', () => {
	it('allows 1-leg 1st class and blocks multi-leg 1st class, unsupported party, discounts, bicycles and walking legs', async () => {
		const test = harness()
		expect(test.provider.blocks({ ...REQUEST, travelClass: 'first' })).toBeNull()
		expect(test.provider.blocks({ ...MULTI_LEG_MILAN_REQUEST, travelClass: 'first' })?.code).toBe('travel-class')
		expect(test.provider.blocks({
			...REQUEST, travellers: [...REQUEST.travellers, ...REQUEST.travellers],
		})?.code).toBe('party')
		expect(test.provider.blocks({
			...REQUEST,
			travellers: [{ ...REQUEST.travellers[0]!, bahncard: 'BC25_2' }],
		})?.code).toBe('party')
		expect(test.provider.blocks({ ...REQUEST, bikeCarriage: true })?.code).toBe('add-on')
		expect(test.provider.blocks({
			...REQUEST,
			itinerary: { legs: [{ ...REQUEST.itinerary.legs[0]!, mode: 'walking' }] },
		})?.code).toBe('itinerary')
		expect(test.provider.blocks({
			...REQUEST, origin: { identifiers: ['db:8000261'] },
		})?.code).toBe('route')
		expect(test.createSession).not.toHaveBeenCalled()
	})

	it('classifies a 403 challenge on ticket/solutions without attempting a cart', async () => {
		const test = harness({
			override: request => request.url.endsWith('/ticket/solutions')
				? response(403, '<title>Just a moment...</title> Verify you are human')
				: null,
		})
		expect(await test.provider.quotes(REQUEST)).toEqual({
			kind: 'failure', failure: { code: 'challenge', retryable: false, message: null },
		})
		expect(test.requests).toHaveLength(1)
		expect(test.close).toHaveBeenCalledOnce()
	})
})
