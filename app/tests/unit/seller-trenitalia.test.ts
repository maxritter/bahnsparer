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
	whitelist: object
	solutions: object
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
					description: string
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
		offer.description = `${offer.description} Seat reservation is included.`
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
		if (request.url.endsWith('/whitelist/enabled')) return response(200, FIXTURE.whitelist)
		if (request.url.endsWith('/ticket/solutions')) {
			return response(200, options.solutions ?? FIXTURE.solutions)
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

describe('Trenitalia seller quote', () => {
	it('uses only an exact non-indicative search total and never mutates a cart', async () => {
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
			'POST https://www.lefrecce.it/Channels.Website.BFF.WEB/website/whitelist/enabled',
			'POST https://www.lefrecce.it/Channels.Website.BFF.WEB/website/ticket/solutions',
		])
		expect(test.requests.some(request => /cart|reservation|payment/i.test(request.url))).toBe(false)
		expect(test.close).toHaveBeenCalledOnce()
	})

	it('ignores the indicative search headline and exposes only final reservation evidence', async () => {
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
		expect(serialized).not.toMatch(/csrf|cartId|solutionId|token|cookie/i)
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
		expect(test.requests.map(request => request.method)).toEqual(['POST', 'POST'])
		expect(test.close).toHaveBeenCalledOnce()
	})

	it('keeps an indicative search price unavailable without opening a cart', async () => {
		const test = harness()
		expect(await test.provider.quotes(REQUEST)).toEqual({ kind: 'success', quotes: [] })
		expect(test.exactBooking).not.toHaveBeenCalled()
		expect(test.requests.map(request => request.method)).toEqual(['POST', 'POST'])
		expect(test.close).toHaveBeenCalledOnce()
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
		expect(test.requests.map(request => request.method)).toEqual(['POST', 'POST'])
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
		expect(test.requests.map(request => request.method)).toEqual(['POST', 'POST'])
	})

	it('fails the quote when the isolated read-only session cannot close', async () => {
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
	it('blocks unsupported class, party, discounts, bicycles and walking legs before networking', async () => {
		const test = harness()
		expect(test.provider.blocks({ ...REQUEST, travelClass: 'first' })?.code).toBe('travel-class')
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

	it('classifies the whitelist challenge without attempting a cart', async () => {
		const test = harness({
			override: request => request.url.endsWith('/whitelist/enabled')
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
