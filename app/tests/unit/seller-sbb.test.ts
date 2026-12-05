import { describe, expect, it, vi } from 'vitest'
import { isCompleteSellerFareQuote, sellerQuoteMatchesRequest, type SellerQuoteRequest } from '../../src/lib/seller-quotes.js'
import { createSbbSellerProvider, createWebCryptoSbbSigner, type SbbRequestSigner } from '../../src/lib/seller-sbb.js'
import {
	createSbbAutomatedBookingResolver, createSbbCheckoutHandoffStore,
} from '../../src/lib/seller-sbb-checkout.js'
import { parseAutomatedSellerCheckoutLink } from '../../src/lib/seller-checkout-link.js'
import type { SellerStationIdentity } from '../../src/lib/seller-match.js'
import type { Transport, TransportRequest, TransportResponse } from '../../src/lib/types.js'

const FRANKFURT: SellerStationIdentity = {
	identifiers: ['db:8000105', 'sbb:8011068'],
	displayName: 'Frankfurt (Main) Hbf',
}
const ZUERICH: SellerStationIdentity = {
	identifiers: ['db:8503000', 'sbb:8503000'],
	displayName: 'Zuerich HB',
}

const REQUEST: SellerQuoteRequest = {
	origin: FRANKFURT,
	destination: ZUERICH,
	isoDay: '2026-10-13',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: {
		legs: [{
			mode: 'rail',
			origin: FRANKFURT,
			destination: ZUERICH,
			departure: '2026-10-13T06:50:00+02:00',
			arrival: '2026-10-13T11:03:00+02:00',
			trainCategory: 'ICE',
			trainNumber: '275',
		}],
	},
}

const trips = (number = '275'): object => ({
	data: {
		trips: {
			trips: [{
				id: 'trip-275',
				valid: true,
				isBuyable: true,
				legs: [{
					__typename: 'PTRideLeg',
					start: { id: '8011068', name: 'Frankfurt (Main) Hbf' },
					end: { id: '8503000', name: 'Zuerich HB' },
					departure: { time: '2026-10-13T06:50:00+02:00' },
					arrival: { time: '2026-10-13T11:03:00+02:00' },
					serviceJourney: {
						serviceProducts: [{
							name: `ICE ${number}`,
							number,
							vehicleMode: 'TRAIN',
							vehicleSubModeShortName: 'ICE',
						}],
					},
				}],
			}],
		},
	},
})

const offer = (over: Record<string, unknown> = {}): object => ({
	id: 'offer-ssp',
	travelClass: 'SECOND',
	flexibility: 'NON_FLEX',
	totalPrice: { amount: 3800, currencyCode: 'CHF' },
	admissions: [{
		includedAccommodations: [],
		products: [{
			code: 'SSP',
			description: 'Super Sparpreis Europa',
			provider: 'DBA',
			trainBound: true,
			conditions: [
				{ condition: 'Valid until 3am on the last printed validity date, restricted to the booked train connection' },
				{ condition: 'Only valid on trains/days selected. The number of saver tickets is limited.' },
				{ condition: 'No exchange / no refund' },
			],
		}],
	}],
	accommodations: [{ classification: 'OPTIONAL' }],
	...over,
})

const offers = (one = offer()): object => ({
	notifications: [],
	travelOffers: [{ tripId: 'trip-275', offers: [one] }],
})

const signer = (): SbbRequestSigner => {
	let next = 0
	return {
		randomId: () => `id-${++next}`,
		dynamicKey: vi.fn(async requestId => `signed-${requestId}`),
	}
}

const stationFromRequest = (station: SellerStationIdentity) => {
	const id = station.identifiers.find(identifier => identifier.startsWith('sbb:'))?.slice(4)
	return id ? { id, name: station.displayName ?? id } : null
}

const stationFromResponse = (id: string, name: string): SellerStationIdentity | null => {
	if (id === '8011068') return { ...FRANKFURT, displayName: name }
	if (id === '8503000') return { ...ZUERICH, displayName: name }
	return null
}

const response = (status: number, body: object | string): TransportResponse => ({
	status,
	body: typeof body === 'string' ? body : JSON.stringify(body),
})

const transportFor = (
	requests: TransportRequest[],
	tripBody: object = trips(),
	offerBody: object = offers(),
): Transport => async request => {
	requests.push(request)
	if (request.url === 'https://graphql.www.sbb.ch/') return response(200, tripBody)
	if (request.url.endsWith('/api-keys.json')) {
		return response(200, { webshopOffersApiKey: '12345678901234567890123456789012' })
	}
	if (request.url.endsWith('/anonymous/ip/trip-offers')) return response(200, offerBody)
	throw new Error(`Unexpected SBB request ${request.url}`)
}

const providerFor = (transport: Transport, testSigner = signer()) => {
	const store = createSbbCheckoutHandoffStore({
		randomBytes: () => new Uint8Array(32).fill(3),
	})
	return createSbbSellerProvider({
		transport,
		resolveRequestStation: stationFromRequest,
		resolveReturnedStation: stationFromResponse,
		signer: testSigner,
		resolveExactBooking: createSbbAutomatedBookingResolver(store),
	})
}

describe('SBB seller quotes', () => {
	it('loads the exact trip and complete anonymous offer without a browser', async () => {
		const requests: TransportRequest[] = []
		const result = await providerFor(transportFor(requests)).quotes(REQUEST)
		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(1)
		const quote = result.quotes[0]
		expect(quote).toMatchObject({
			fareName: 'Super Sparpreis Europa',
			total: { amount: 38, currency: 'CHF' },
			terms: {
				trainBinding: 'bound',
				validity: { kind: 'itinerary' },
				refund: 'not-permitted',
				exchange: 'not-permitted',
				seatReservation: 'not-included',
				localTransit: 'not-included',
			},
			booking: {
				href: expect.stringContaining('bahnsparer-seller://open?state='),
				precision: 'fare',
			},
		})
		expect(parseAutomatedSellerCheckoutLink(quote?.booking.href ?? '')).toMatchObject({
			providerId: 'sbb', fareId: 'offer-ssp', handoffToken: '03'.repeat(32),
		})
		expect(quote && isCompleteSellerFareQuote(quote)).toBe(true)
		expect(quote && sellerQuoteMatchesRequest(quote, REQUEST)).toBe(true)
		expect(requests.map(request => request.url)).toEqual([
			'https://graphql.www.sbb.ch/',
			'https://shop.sbb.ch/offers/assets/keys/api-keys.json',
			'https://shop.sbb.ch/zvs/offers/ir/api/anonymous/ip/trip-offers',
		])
		const tripPayload = JSON.parse(requests[0]?.body ?? '{}') as {
			variables?: { input?: { time?: { time?: string } } }
		}
		expect(tripPayload.variables?.input?.time?.time).toBe('06:50')
		const offerPayload = JSON.parse(requests[2]?.body ?? '{}') as {
			trips?: Array<{ tripId?: string }>
			travelers?: Array<{ dateOfBirth?: string }>
		}
		expect(offerPayload.trips?.[0]?.tripId).toBe('trip-275')
		expect(offerPayload.travelers?.[0]?.dateOfBirth).toBe('1996-01-01T00:00:00.000Z')
		expect(requests[2]?.headers['X-Dynamic-Key']).toMatch(/^signed-/)
	})

	it('fails closed when the returned train is not the selected itinerary', async () => {
		const result = await providerFor(transportFor([], trips('277'))).quotes(REQUEST)
		expect(result).toEqual({ kind: 'success', quotes: [] })
	})

	it('marks a mandatory supplement outside the total as incomplete', async () => {
		const result = await providerFor(transportFor([], trips(), offers(offer({
			accommodations: [{ classification: 'MANDATORY' }],
		})))).quotes(REQUEST)
		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes[0]?.completeness.requiredAddOns).toBe('excluded')
		expect(result.quotes[0] && isCompleteSellerFareQuote(result.quotes[0])).toBe(false)
	})

	it('classifies a challenged read-only offer request independently from empty offers', async () => {
		const requests: TransportRequest[] = []
		const base = transportFor(requests)
		const challenged: Transport = async request => request.url.endsWith('/anonymous/ip/trip-offers')
			? response(403, '')
			: base(request)
		expect(await providerFor(challenged).quotes(REQUEST)).toEqual({
			kind: 'failure',
			failure: { code: 'blocked', retryable: false, message: null },
		})
	})

	it('blocks unsupported parties, discounts, bicycles and unresolved routes before networking', async () => {
		const transport = vi.fn<Transport>()
		const provider = providerFor(transport)
		expect(provider.blocks({
			...REQUEST,
			travellers: [...REQUEST.travellers, ...REQUEST.travellers],
		})?.code).toBe('party')
		expect(provider.blocks({
			...REQUEST,
			travellers: [{ ...REQUEST.travellers[0]!, bahncard: { kind: 25, firstClass: false } }],
		})?.code).toBe('party')
		expect(provider.blocks({ ...REQUEST, bikeCarriage: true })?.code).toBe('add-on')
		expect(provider.blocks({
			...REQUEST,
			origin: { identifiers: ['db:8000105'] },
		})?.code).toBe('route')
		expect(provider.blocks({
			...REQUEST,
			itinerary: {
				legs: [{ ...REQUEST.itinerary.legs[0]!, departure: '2026-10-14T06:50:00+02:00' }],
			},
		})?.code).toBe('itinerary')
		expect(transport).not.toHaveBeenCalled()
	})
})

describe('SBB request signature', () => {
	it('creates UUID request ids and an AES-GCM base64 envelope', async () => {
		const testSigner = createWebCryptoSbbSigner()
		const requestId = testSigner.randomId()
		expect(requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
		const signature = await testSigner.dynamicKey(requestId)
		expect(signature).toMatch(/^[A-Za-z0-9+/]+={0,2}$/)
		expect(signature.length).toBe(56)
	})
})
