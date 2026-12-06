import { describe, expect, it, vi } from 'vitest'
import {
	createAutomatedSellerBookingLink, parseAutomatedSellerCheckoutLink,
} from '../../src/lib/seller-checkout-link.js'
import {
	createOebbCheckoutHandoffStore, createOebbExactBookingResolver,
	createOebbReservationBookingResolver,
} from '../../src/lib/seller-oebb-checkout.js'
import {
	createOebbDirectFareResolver, createOebbDirectReservationResolver,
	createOebbFallbackFareResolver, createOebbReservationProvider,
	createOebbReservationResolverFromFareResolver, createOebbSellerProvider,
	type OebbExactFareContext, type OebbExactFareEvidence, type OebbExactFareResolver,
	type OebbStationRecord,
} from '../../src/lib/seller-oebb.js'
import {
	isCompleteSellerFareQuote, sellerQuoteMatchesRequest, type SellerQuoteRequest,
} from '../../src/lib/seller-quotes.js'
import type { Transport, TransportRequest, TransportResponse } from '../../src/lib/types.js'
import type { ReservationRequest } from '../../src/lib/reservation-providers.js'
import { makeLeg } from '../support/factories.js'

const MUNICH = {
	identifiers: ['eva:8000261', 'db:8000261', 'oebb:8000261'],
	displayName: 'M\u00fcnchen Hbf',
}
const VIENNA = {
	identifiers: ['eva:8103000', 'db:8103000', 'oebb:1190100'],
	displayName: 'Wien Hbf',
}

const REQUEST: SellerQuoteRequest = {
	origin: MUNICH,
	destination: VIENNA,
	isoDay: '2026-10-13',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', age: 31, bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: { legs: [{
		mode: 'rail', origin: MUNICH, destination: VIENNA,
		departure: '2026-10-13T13:13:00+02:00',
		arrival: '2026-10-13T17:40:00+02:00',
		trainCategory: 'RJX', trainNumber: '67',
	}] },
}

const stations = new Map<string, OebbStationRecord>([
	['eva:8000261', {
		searchNumber: 8000261, eva: 8000261, name: 'M\u00fcnchen Hbf', meta: '',
		latitude: 48140232, longitude: 11558335,
	}],
	['eva:8103000', {
		searchNumber: 1190100, eva: 8103000, name: '', meta: 'Wien',
		latitude: 48208548, longitude: 16372132,
	}],
])

const OEBB_CONTEXT: OebbExactFareContext = {
	request: REQUEST,
	origin: stations.get('eva:8000261')!,
	destination: stations.get('eva:8103000')!,
	leg: {
		origin: stations.get('eva:8000261')!,
		destination: stations.get('eva:8103000')!,
		departure: '2026-10-13T13:13:00+02:00',
		arrival: '2026-10-13T17:40:00+02:00',
		trainCategory: 'RJX', trainNumber: '67',
	},
}

const resolveStation = (station: { identifiers: readonly string[] }): OebbStationRecord | null => {
	for (const identifier of station.identifiers) {
		const found = stations.get(identifier)
		if (found) return found
	}
	return null
}

const evidence = (
	overrides: Partial<OebbExactFareEvidence> = {},
): OebbExactFareEvidence => ({
	connectionId: 'a'.repeat(64),
	fareId: 'b'.repeat(32),
	fareName: 'Sparschiene',
	flexibility: 'NON-FLEX',
	total: { amount: 26.9, currency: 'EUR' },
	legs: [{
		originEva: 8000261, destinationEva: 8103000,
		departure: '2026-10-13T13:13:00.000', arrival: '2026-10-13T17:40:00.000',
		trainCategory: 'RJX', trainNumber: '67',
	}],
	terms: {
		trainBinding: 'bound', validity: { kind: 'itinerary' },
		refund: 'not-permitted', exchange: 'not-permitted',
		seatReservation: 'not-included', localTransit: 'not-included',
	},
	optionalSeatPriceEur: 3,
	reservationOnly: {
		offerId: 'd'.repeat(32), travelClass: 'second', amountEur: 3,
	},
	booking: {
		href: createAutomatedSellerBookingLink(
			'oebb', REQUEST, 'b'.repeat(32), 'Sparschiene', '01'.repeat(32),
		)?.href ?? '',
		precision: 'fare',
		automation: 'same-origin-webview',
	},
	...overrides,
})

const providerWith = (resolver: OebbExactFareResolver) => createOebbSellerProvider({
	resolveStation,
	resolveExactFares: resolver,
})

const directApi = ({
	splitSections = false,
	duplicateActions = false,
	flexFare = false,
}: { splitSections?: boolean, duplicateActions?: boolean, flexFare?: boolean } = {}): {
	transport: Transport, requests: TransportRequest[]
} => {
	const requests: TransportRequest[] = []
	const passengerId = 1787597194
	const ticketPrice = flexFare ? 120.2 : 26.9
	const reply = (body: unknown, status = 200): TransportResponse => ({
		status,
		body: typeof body === 'string' ? body : JSON.stringify(body),
	})
	const transport: Transport = vi.fn(async request => {
		requests.push(request)
		if (request.url.endsWith('/api/domain/v1/anonymousToken')) {
			return reply({ access_token: 'token.'.padEnd(200, 'x') })
		}
		if (request.url.endsWith('/api/domain/v1/initUserData')) return reply({})
		if (request.url.endsWith('/api/offer/v2/travelActions')) return reply({
			travelActions: [{
				id: 'c'.repeat(32), type: 'timetable', entrypoint: { id: 'timetable' },
				from: { number: 8000261 }, to: { number: 1190100 },
			}, ...(duplicateActions ? [{
				id: 'e'.repeat(32), type: 'timetable', entrypoint: { id: 'timetable' },
				from: { number: 8000261 }, to: { number: 1190100 },
			}] : [])],
		})
		const returnedLeg = {
			from: { esn: 8000261, departure: '2026-10-13T13:13:00.000' },
			to: { esn: 8103000, arrival: '2026-10-13T17:40:00.000' },
			category: { name: 'RJX', number: '67', train: true },
			type: 'journey',
		}
		const returnedSections = splitSections ? [{
			...returnedLeg,
			to: { esn: 8100002, arrival: '2026-10-13T14:50:00.000' },
		}, {
			...returnedLeg,
			from: { esn: 8100002, departure: '2026-10-13T15:00:00.000' },
		}] : [returnedLeg]
		if (request.url.endsWith('/api/hafas/v4/timetable')) return reply({
			connections: [{
				id: 'a'.repeat(64), switches: 0,
				from: { esn: 8000261, departure: '2026-10-13T13:13:00.000' },
				to: { esn: 8103000, arrival: '2026-10-13T17:40:00.000' },
				sections: returnedSections,
			}],
		})
		if (request.url.includes('/api/offer/v1/prices?')) return reply({
				offers: [{
					connectionId: 'a'.repeat(64), firstClass: false, offerError: false, price: ticketPrice,
			}],
		})
		if (request.url.endsWith('/api/offer/v6/offers')) return reply({
			offerError: false,
			connection: {
				from: { name: 'M\u00fcnchen Hbf' },
				to: { name: 'Wien Hbf' },
				sections: returnedSections,
			},
			offerSections: [{
				id: '0',
				from: { departure: '2026-10-13T13:13:00.000' },
				to: { arrival: '2026-10-13T17:40:00.000' },
				rideNames: 'RJX 67',
				reservationOnly: {
					isSelected: false,
					offers: [{
						class: '2', id: 'd'.repeat(32), isSelected: false, price: 3,
						relevantReductions: [], vehicleSpaces: [],
						properties: [
							{ type: 'VALIDITY', text: { en: 'Valid Tue, 13 Oct. 13:13 - 17:40.' } },
							{ type: 'RIDES', text: { en: 'Reservation possible on these transports: RJX 67' } },
							{ type: 'NOTE', text: { en: 'Valid only in combination with a ticket.' } },
						],
					}],
				},
				travelClasses: [{
					class: '2', isSelected: true,
					offers: [{
						flexibility: flexFare ? 'FLEX' : { en: 'NON-FLEX' },
						id: 'b'.repeat(32), price: ticketPrice,
						registrationRequired: false,
						relevantReductions: [],
						products: [{
							name: { de: flexFare ? 'Standard-Ticket' : 'Sparschiene' },
							price: ticketPrice, class: '2', trafficType: 'ONEWAY',
							passengerIds: [passengerId], relevantReductions: [],
							scopes: [{ stationFrom: 'M\u00fcnchen Hbf', stationTo: 'Wien Hbf' }],
							passengerPriceDetails: [{
								price: ticketPrice, passengerId, ticketState: 'NONE',
							}],
							owners: [{ nameShort: '\u00d6BB' }],
							properties: [
								{ type: 'CANCELABILITY', title: { en: flexFare
									? 'Cancellation free of charge until Mon, 12 Oct.'
									: 'Cancellation not possible' } },
								{
									type: 'VALIDITY',
									title: { en: flexFare ? 'Dep. date and time can be selected:'
										: 'Dep. date and time cannot be changed:' },
									text: { en: flexFare ? 'Valid from 13. Oct. 00:00 to 14. Oct. 23:59.'
										: 'Valid Tue, 13 Oct. 13:13 - 17:40.' },
								},
								{ type: 'RIDES', ...(flexFare ? {
									title: { en: 'Transports can be selected:' },
									text: { en: 'Free choice of the means of transport.' },
								} : { text: { en: 'RJX 67' } }) },
							],
						}],
						reservation: {
							price: 3, isSelected: false, isChangeable: true,
							details: [{ class: '2', price: 3, passengerIds: [passengerId] }],
						},
					}],
				}],
			}],
		})
		return reply({}, 404)
	})
	return { transport, requests }
}

describe('OEBB exact seller', () => {
	it('publishes the complete exact non-flex fare with an automatic handoff', async () => {
		const resolver = vi.fn<OebbExactFareResolver>(async () => ({
			kind: 'success', fares: [evidence()],
		}))
		const provider = providerWith(resolver)

		const result = await provider.quotes(REQUEST)

		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(1)
		expect(result.quotes[0]).toMatchObject({
			providerId: 'oebb',
			seller: { id: 'oebb', name: '\u00d6BB' },
			fareName: 'Sparschiene',
			total: { amount: 26.9, currency: 'EUR' },
			completeness: {
				partyTotal: 'complete', itinerary: 'complete',
				requiredFees: 'included', requiredAddOns: 'none',
			},
			terms: {
				trainBinding: 'bound', validity: { kind: 'itinerary' },
				refund: 'not-permitted', exchange: 'not-permitted',
				seatReservation: 'not-included', localTransit: 'not-included',
			},
			booking: { precision: 'fare' },
		})
		expect(isCompleteSellerFareQuote(result.quotes[0]!)).toBe(true)
		expect(sellerQuoteMatchesRequest(result.quotes[0]!, REQUEST)).toBe(true)
		expect(resolver).toHaveBeenCalledWith(expect.objectContaining({
			origin: expect.objectContaining({ searchNumber: 8000261, eva: 8000261 }),
			destination: expect.objectContaining({ searchNumber: 1190100, eva: 8103000 }),
			leg: expect.objectContaining({ trainCategory: 'RJX', trainNumber: '67' }),
		}))
	})

	it.each([
		['wrong endpoint', () => evidence({ legs: [{
			...evidence().legs[0]!, destinationEva: 8100002,
		}] })],
		['wrong train', () => evidence({ legs: [{
			...evidence().legs[0]!, trainNumber: '69',
		}] })],
		['unknown terms', () => evidence({ terms: {
			...evidence().terms, exchange: 'unknown',
		} })],
		['manual link', () => evidence({ booking: {
			href: 'https://shop.oebbtickets.at/en/ticket',
			precision: 'fare', automation: 'same-origin-webview',
		} })],
	])('fails closed for %s', async (_label, makeEvidence) => {
		const result = await providerWith(async () => ({
			kind: 'success', fares: [makeEvidence()],
		})).quotes(REQUEST)
		expect(result).toMatchObject({
			kind: 'failure', failure: { code: 'incomplete-response', retryable: false },
		})
	})

	it.each([
		['first class', { ...REQUEST, travelClass: 'first' as const }],
		['discount', { ...REQUEST, travellers: [{
			...REQUEST.travellers[0], bahncard: 'BC25_2' as const,
		}] }],
		['bike', { ...REQUEST, bikeCarriage: true }],
		['transfer', { ...REQUEST, itinerary: { legs: [
			{ ...REQUEST.itinerary.legs[0], destination: MUNICH },
			{ ...REQUEST.itinerary.legs[0], origin: MUNICH },
		] } }],
	] satisfies [string, SellerQuoteRequest][])('blocks %s without opening the resolver', async (_label, request) => {
		const resolver = vi.fn<OebbExactFareResolver>()
		const provider = providerWith(resolver)
		expect(provider.blocks(request)).not.toBeNull()
		await expect(provider.quotes(request)).resolves.toEqual({ kind: 'success', quotes: [] })
		expect(resolver).not.toHaveBeenCalled()
	})

	it.each([
		['empty category', { trainCategory: '' }],
		['empty number', { trainNumber: '' }],
		['missing category', { trainCategory: undefined }],
		['missing number', { trainNumber: undefined }],
		['zero number', { trainNumber: 0 }],
		['false category', { trainCategory: false }],
	])('blocks a leg with a falsy train field (%s) without opening the resolver', async (_label, override) => {
		const request = { ...REQUEST, itinerary: { legs: [
			{ ...REQUEST.itinerary.legs[0], ...override },
		] } } as unknown as SellerQuoteRequest
		const resolver = vi.fn<OebbExactFareResolver>()
		const provider = providerWith(resolver)
		expect(provider.blocks(request)).toMatchObject({ code: 'itinerary' })
		await expect(provider.quotes(request)).resolves.toEqual({ kind: 'success', quotes: [] })
		expect(resolver).not.toHaveBeenCalled()
	})

	it('keeps a blocked WebView response distinct from no offer', async () => {
		const provider = providerWith(async () => ({
			kind: 'failure',
			failure: { code: 'challenge', retryable: false, message: null },
		}))
		await expect(provider.quotes(REQUEST)).resolves.toMatchObject({
			kind: 'failure', failure: { code: 'challenge' },
		})
	})

	it('uses the six-step direct native API before the WebView checkout handoff', async () => {
		const { transport, requests } = directApi()
		const store = createOebbCheckoutHandoffStore({
			randomBytes: length => new Uint8Array(length).fill(9),
		})
		const direct = createOebbDirectFareResolver({
			transport,
			resolveExactBooking: createOebbExactBookingResolver(store),
			randomPassengerId: () => 1787597194,
		})
		const result = await providerWith(direct).quotes(REQUEST)
		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(1)
		expect(result.quotes[0]).toMatchObject({
			total: { amount: 26.9, currency: 'EUR' },
			fareName: 'Sparschiene',
			booking: { precision: 'fare' },
		})
		expect(requests.map(request => new URL(request.url).pathname)).toEqual([
			'/api/domain/v1/anonymousToken',
			'/api/domain/v1/initUserData',
			'/api/offer/v2/travelActions',
			'/api/hafas/v4/timetable',
			'/api/offer/v1/prices',
			'/api/offer/v6/offers',
		])
		expect(requests[0]?.headers).not.toHaveProperty('AccessToken')
		for (const request of requests.slice(1)) {
			expect(request.headers.AccessToken).toHaveLength(200)
			expect(request.url).not.toMatch(/shoppingCart|\/api\/order|\/api\/payment/i)
		}
	})

	it('deduplicates equivalent timetable actions and one through-train split into sections', async () => {
		const { transport, requests } = directApi({ splitSections: true, duplicateActions: true })
		const store = createOebbCheckoutHandoffStore({
			randomBytes: length => new Uint8Array(length).fill(7),
		})
		const result = await providerWith(createOebbDirectFareResolver({
			transport,
			resolveExactBooking: createOebbExactBookingResolver(store),
			randomPassengerId: () => 1787597194,
		})).quotes(REQUEST)
		expect(result).toMatchObject({
			kind: 'success', quotes: [{ total: { amount: 26.9, currency: 'EUR' } }],
		})
		expect(requests.filter(request => new URL(request.url).pathname === '/api/hafas/v4/timetable'))
			.toHaveLength(2)
	})

	it('normalizes the current string-valued flexible Standard-Ticket with better terms', async () => {
		const { transport } = directApi({ flexFare: true })
		const store = createOebbCheckoutHandoffStore({
			randomBytes: length => new Uint8Array(length).fill(6),
		})
		const result = await providerWith(createOebbDirectFareResolver({
			transport,
			resolveExactBooking: createOebbExactBookingResolver(store),
			randomPassengerId: () => 1787597194,
		})).quotes(REQUEST)
		expect(result).toMatchObject({
			kind: 'success',
			quotes: [{
				fareName: 'Standard-Ticket', total: { amount: 120.2, currency: 'EUR' },
				terms: {
					trainBinding: 'unbound', validity: { kind: 'period', days: 2 },
					refund: 'permitted-free', exchange: 'permitted-free',
				},
				booking: { precision: 'fare' },
			}],
		})
	})

	it('reads reservation-only evidence directly without creating a ticket handoff', async () => {
		const { transport, requests } = directApi()
		const result = await createOebbDirectReservationResolver({
			transport, randomPassengerId: () => 1787597194,
		})(OEBB_CONTEXT)
		expect(result).toEqual({
			kind: 'success',
			reservation: {
				connectionId: 'a'.repeat(64),
				leg: {
					originEva: 8000261, destinationEva: 8103000,
					departure: '2026-10-13T13:13:00.000', arrival: '2026-10-13T17:40:00.000',
					trainCategory: 'RJX', trainNumber: '67',
				},
				evidence: { offerId: 'd'.repeat(32), travelClass: 'second', amountEur: 3 },
			},
		})
		expect(requests).toHaveLength(6)
		expect(requests.every(request =>
			!request.url.match(/shoppingCart|\/api\/order|\/api\/payment/i))).toBe(true)
	})

	it('exposes the exact Austrian EUR 3 reservation through the provider-neutral registry contract', async () => {
		const request: ReservationRequest = {
			firstClass: false,
			seats: 1,
			train: makeLeg({
				line: 'RJX 765', product: 'EC_IC', category: 'RJX', number: '765',
				from: 'Wien Hbf', to: 'Salzburg Hbf', fromExtId: '8103000', toExtId: '8100002',
				departure: '2026-10-13T13:28:00+02:00', arrival: '2026-10-13T15:53:00+02:00',
			}),
		}
		const records: Record<string, OebbStationRecord> = {
			'8103000': {
				searchNumber: 1190100, eva: 8103000, name: '', meta: 'Wien',
				latitude: 48208548, longitude: 16372132,
			},
			'8100002': {
				searchNumber: 8100002, eva: 8100002, name: 'Salzburg Hbf', meta: '',
				latitude: 47812933, longitude: 13045694,
			},
		}
		const resolver: OebbExactFareResolver = async context => {
			const fareId = 'b'.repeat(32)
			const booking = createAutomatedSellerBookingLink(
				'oebb', context.request, fareId, 'Sparschiene', '11'.repeat(32),
			)
			if (!booking) throw new Error('ticket fixture link missing')
			return { kind: 'success', fares: [{
				connectionId: 'a'.repeat(64), fareId, fareName: 'Sparschiene',
				flexibility: 'NON-FLEX', total: { amount: 19.9, currency: 'EUR' },
				legs: [{
					originEva: 8103000, destinationEva: 8100002,
					departure: '2026-10-13T13:28:00.000', arrival: '2026-10-13T15:53:00.000',
					trainCategory: 'RJX', trainNumber: '765',
				}],
				terms: {
					trainBinding: 'bound', validity: { kind: 'itinerary' },
					refund: 'not-permitted', exchange: 'not-permitted',
					seatReservation: 'not-included', localTransit: 'not-included',
				},
				optionalSeatPriceEur: 3,
				reservationOnly: {
					offerId: 'd'.repeat(32), travelClass: 'second', amountEur: 3,
				},
				booking: { ...booking, precision: 'fare', automation: 'same-origin-webview' },
			}] }
		}
		const store = createOebbCheckoutHandoffStore({
			randomBytes: length => new Uint8Array(length).fill(12),
		})
		const provider = createOebbReservationProvider({
			resolveStation: extId => records[extId] ?? null,
			resolveExactReservation: createOebbReservationResolverFromFareResolver(resolver),
			resolveExactBooking: createOebbReservationBookingResolver(store),
		})

		expect(provider.supports(request)).toBe(true)
		const result = await provider.quote(request)
		expect(result).toMatchObject({
			kind: 'available', price: { amount: 3, currency: 'EUR' },
			booking: { precision: 'fare', automation: 'same-origin-webview' },
		})
		if (result.kind !== 'available') return
		expect(parseAutomatedSellerCheckoutLink(result.booking.url)).toMatchObject({
			providerId: 'oebb', originId: '1190100', destinationId: '8100002',
			fareId: 'd'.repeat(32), fareName: 'Seat reservation',
		})
		expect(provider.supports({ ...request, firstClass: true })).toBe(false)
		expect(provider.supports({
			...request,
			train: { ...request.train, fromExtId: '8000261' },
		})).toBe(false)
	})

	it('falls back only for a platform access boundary, never for rate limiting', async () => {
		const fallback = vi.fn<OebbExactFareResolver>(async () => ({ kind: 'success', fares: [] }))
		const blocked = createOebbFallbackFareResolver(
			async () => ({
				kind: 'failure', failure: { code: 'challenge', retryable: false, message: null },
			}),
			fallback,
		)
		await expect(blocked(OEBB_CONTEXT))
			.resolves.toEqual({ kind: 'success', fares: [] })
		expect(fallback).toHaveBeenCalledOnce()

		fallback.mockClear()
		const limited = createOebbFallbackFareResolver(
			async () => ({
				kind: 'failure', failure: { code: 'rate-limited', retryable: true, message: null },
			}),
			fallback,
		)
		await expect(limited(OEBB_CONTEXT)).resolves.toMatchObject({
			kind: 'failure', failure: { code: 'rate-limited' },
		})
		expect(fallback).not.toHaveBeenCalled()
	})
})
