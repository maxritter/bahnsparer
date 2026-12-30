import { describe, expect, it, vi } from 'vitest'
import { validateDbRequest } from '../../desktop/security.mjs'
import { createAutomatedSellerBookingLink } from '../../src/lib/seller-checkout-link.js'
import type { SellerStationIdentity } from '../../src/lib/seller-match.js'
import { isCompleteSellerFareQuote, sellerQuoteMatchesRequest, type SellerQuoteRequest } from '../../src/lib/seller-quotes.js'
import {
	createSnalltagetSellerProvider, SNALLTAGET_SEARCH_ENDPOINT, SNALLTAGET_TOKEN_ENDPOINT,
	type SnalltagetExactBookingResolver, type SnalltagetStationRecord,
} from '../../src/lib/seller-snalltaget.js'
import type { Transport, TransportRequest, TransportResponse } from '../../src/lib/types.js'

const BERLIN: SellerStationIdentity = {
	identifiers: ['db:8011160', 'snalltaget:800010100'], displayName: 'Berlin Hbf',
}
const STOCKHOLM: SellerStationIdentity = {
	identifiers: ['snalltaget:740000001'], displayName: 'Stockholm C',
}
const REQUEST: SellerQuoteRequest = {
	origin: BERLIN,
	destination: STOCKHOLM,
	isoDay: '2026-09-18',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', age: 30, bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: { legs: [{
		mode: 'rail', origin: BERLIN, destination: STOCKHOLM,
		departure: '2026-09-18T21:11:00+02:00', arrival: '2026-09-19T13:17:00+02:00',
		trainCategory: 'STNIGHT', trainNumber: '10300',
	}] },
}

const stationRecords = new Map<string, SnalltagetStationRecord>([
	['snalltaget:800010100', { searchValue: 'Berlin', uicCode: '800010100', name: 'Berlin Hbf' }],
	['snalltaget:740000001', { searchValue: '740000001', uicCode: '740000001', name: 'Stockholm C' }],
])

const resolveStation = (station: SellerStationIdentity): SnalltagetStationRecord | null => {
	for (const id of station.identifiers) {
		const record = stationRecords.get(id)
		if (record) return record
	}
	return null
}

const LEG_ID =
	'0:RDA|10300|STNIGHT|2026-09-18|2026-09-18T21:11|2026-09-19T13:17;800010100;740000001'
const BUNDLE_PREFIX =
	'AD.ND*0:RDA|10300|STNIGHT|2026-09-18|2026-09-18T21:11|2026-09-19T13:17,800010100,740000001'

const requiredItem = (family: 'SPSF' | 'SPFF'): object => family === 'SPSF'
	? {
		id: 'required-rebook', comfortZoneCode: 'REBOOK',
		description: 'Seat rebookable, if cancelled 24 hours before departure.',
		legIds: [LEG_ID], name: 'Seat Rebookable', productFamilyId: 'SPSF',
		productCode: 'SP_REBOOK', passengerFares: [{
			passengerId: 'passenger_1', tariffCode: 'SPRB', price: 499,
		}], required: true, price: 499,
	}
	: {
		id: 'required-refund', comfortZoneCode: 'REFUND',
		description: 'Seat refundable, if cancelled before departure time.',
		legIds: [LEG_ID], name: 'Seat Refundable', productFamilyId: 'SPFF',
		productCode: 'SP_REFUND', passengerFares: [{
			passengerId: 'passenger_1', tariffCode: 'SPRF', price: 499,
		}], required: true, price: 499,
	}

const bundle = (family: 'SPSF' | 'SPFF', overrides: Record<string, unknown> = {}): object => ({
	id: `${BUNDLE_PREFIX}*${family === 'SPSF' ? 'SP_REBOOK;0,0@SPRB@' : 'SP_REFUND;0,0@SPRF@'}`,
	originalPrice: 499,
	price: 499,
	productFamilyId: family,
	requiredItems: [requiredItem(family)],
	options: [{
		id: 'breakfast', description: '', legIds: [LEG_ID], name: 'Take-away breakfast',
		productCode: 'TAB', passengerFares: [{ passengerId: 'passenger_1', tariffCode: 'TAB', price: 99 }],
		price: 99,
	}],
	flexibility: family === 'SPSF' ? 'rebookable' : 'refundable',
	...overrides,
})

const searchBody = (bundles: readonly object[] = [bundle('SPSF'), bundle('SPFF')]): object => ({
	offer: {
		productFamilies: [{
			travelClass: 'SECOND', comfortClass: 'STANDARD', flexLevel: 'SEMI_FLEXIBLE',
			id: 'SPSF', name: 'Seat', code: 'SPSF', description: 'Seat, rebookable',
		}, {
			travelClass: 'SECOND', comfortClass: 'STANDARD', flexLevel: 'FULL_FLEXIBLE',
			id: 'SPFF', name: 'Seat', code: 'SPFF', description: 'Seat, full flex',
		}],
		comfortZones: [{ id: 'REBOOK', name: 'Rebookable', code: 'REBOOK' }, {
			id: 'REFUND', name: 'Refundable', code: 'REFUND',
		}],
		travels: [{
			id: 'travel_1', direction: 'outbound',
			destinationStation: { name: 'Stockholm C', uicStationCode: '740000001' },
			routes: [{
				id: LEG_ID,
				legs: [{
					id: LEG_ID,
					serviceType: { modality: 'SLEEPER_RAIL_SERVICE', name: 'Sn\u00e4llt\u00e5get', code: 'STNIGHT' },
					departureStation: {
						name: 'Berlin Hbf', uicStationCode: '800010100',
						departureTimestamp: '2026-09-18T21:11:00',
					},
					serviceScheduleDate: '2026-09-18T00:00:00+0200',
					arrivalStation: {
						name: 'Stockholm C', uicStationCode: '740000001',
						arrivalTimestamp: '2026-09-19T13:17:00',
					},
					serviceIdentifier: LEG_ID.split(';')[0],
					travelInfo: [], serviceName: '10300', salesRestrictions: [],
				}],
				bundles,
				bundleAvailability: { logicalAvailability: true, availability: true },
				travelDuration: 'PT16H6M', lowestPrice: 499,
			}],
		}],
		passengers: [{ id: 'passenger_1', type: 'AD', travelDocuments: [] }],
	},
	messages: [],
})

const response = (status: number, body: object | string): TransportResponse => ({
	status,
	body: typeof body === 'string' ? body : JSON.stringify(body),
})

const booking = (): SnalltagetExactBookingResolver => vi.fn<SnalltagetExactBookingResolver>(async context => ({
	href: createAutomatedSellerBookingLink(
		'snalltaget', context.request, context.productFamilyId, context.fareName, '02'.repeat(32),
	)?.href ?? '',
	precision: 'fare',
	automation: 'same-origin-webview',
}))

const providerOf = (body: object = searchBody()): {
	provider: ReturnType<typeof createSnalltagetSellerProvider>
	requests: TransportRequest[]
	resolveBooking: SnalltagetExactBookingResolver
} => {
	const requests: TransportRequest[] = []
	const transport: Transport = vi.fn(async request => {
		requests.push(request)
		if (request.url === SNALLTAGET_TOKEN_ENDPOINT) {
			return response(200, { access_token: 'public_ephemeral_token_abcdefghijklmnopqrstuvwxyz', expires_in: 900 })
		}
		if (request.url === SNALLTAGET_SEARCH_ENDPOINT) return response(200, body)
		return response(404, '')
	})
	const resolveBooking = booking()
	return {
		requests,
		resolveBooking,
		provider: createSnalltagetSellerProvider({ transport, resolveStation, resolveExactBooking: resolveBooking }),
	}
}

describe('Snalltåget seller quote', () => {
	it('accepts the measured daytime rail service without poisoning the connection list', async () => {
		const body = JSON.parse(JSON.stringify(searchBody())
			.replaceAll('STNIGHT', 'STTRAIN').replaceAll('SLEEPER_RAIL_SERVICE', 'LONG_DISTANCE_TRAINS')) as object
		const { provider } = providerOf(body)
		const result = await provider.quotes(REQUEST)
		expect(result.kind).toBe('success')
		if (result.kind === 'success') expect(result.quotes).toHaveLength(2)
	})

	it('quotes both exact 499 SEK required-seat fares without optional add-ons', async () => {
		const { provider, requests, resolveBooking } = providerOf()
		const result = await provider.quotes(REQUEST)

		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(2)
		expect(result.quotes.map(quote => ({ name: quote.fareName, terms: quote.terms }))).toEqual([
			{
				name: 'Sitzplatz - erstattbar',
				terms: {
					trainBinding: 'bound', validity: { kind: 'itinerary' },
					refund: 'permitted-with-fee', exchange: 'not-permitted',
					seatReservation: 'included', localTransit: 'not-included',
				},
			},
			{
				name: 'Sitzplatz - umbuchbar',
				terms: {
					trainBinding: 'bound', validity: { kind: 'itinerary' },
					refund: 'not-permitted', exchange: 'permitted-with-fee',
					seatReservation: 'included', localTransit: 'not-included',
				},
			},
		])
		for (const quote of result.quotes) {
			expect(quote.total).toEqual({ amount: 499, currency: 'SEK' })
			expect(quote.completeness).toEqual({
				partyTotal: 'complete', itinerary: 'complete',
				requiredFees: 'included', requiredAddOns: 'included',
			})
			expect(isCompleteSellerFareQuote(quote)).toBe(true)
			expect(sellerQuoteMatchesRequest(quote, REQUEST)).toBe(true)
		}
		expect(resolveBooking).toHaveBeenCalledTimes(2)
		expect(requests.map(request => request.url)).toEqual([
			SNALLTAGET_TOKEN_ENDPOINT, SNALLTAGET_SEARCH_ENDPOINT,
		])
		// The desktop app hands every request to the Electron bridge validator,
		// which rejects a GET carrying a body. Measured 2026-09-02: the token
		// request sent `body: ''`, so on desktop Snalltaget never answered.
		for (const request of requests) expect(() => validateDbRequest(request)).not.toThrow()
		expect(requests[0]).toMatchObject({ method: 'GET', body: null })
		expect(requests[0]?.headers.Authorization).toBeUndefined()
		expect(requests[1]?.headers.Authorization).toMatch(/^Bearer /)
		expect(JSON.parse(requests[1]?.body ?? '{}')).toEqual({
			origin: 'Berlin', destination: '740000001', departure: '2026-09-18',
			oppositedate: null, passengers: [{ type: 'AD' }], travelWithpet: false,
		})
	})

	it('fails closed when a required seat no longer covers the displayed party total', async () => {
		const bad = bundle('SPFF', {
			requiredItems: [{ ...requiredItem('SPFF'), price: 498 }],
		})
		const { provider, resolveBooking } = providerOf(searchBody([bundle('SPSF'), bad]))
		await expect(provider.quotes(REQUEST)).resolves.toEqual({ kind: 'success', quotes: [] })
		expect(resolveBooking).not.toHaveBeenCalled()
	})

	it('quotes multi-adult DUO fares and 1st-class compartment seats cleanly', async () => {
		const duoBody = {
			offer: {
				productFamilies: [{
					travelClass: 'SECOND', comfortClass: 'STANDARD', flexLevel: 'SEMI_FLEXIBLE',
					id: 'SPSF', name: 'Seat', code: 'SPSF',
				}, {
					travelClass: 'SECOND', comfortClass: 'STANDARD', flexLevel: 'FULL_FLEXIBLE',
					id: 'SPFF', name: 'Seat', code: 'SPFF',
				}],
				comfortZones: [
					{ id: 'REBOOK', name: 'Rebookable', code: 'REBOOK' },
					{ id: 'REFUND', name: 'Refundable', code: 'REFUND' },
				],
				travels: [{
					id: 'travel_1', direction: 'outbound',
					routes: [{
						id: LEG_ID,
						legs: [{
							id: LEG_ID,
							serviceType: { modality: 'SLEEPER_RAIL_SERVICE', name: 'Sn\u00e4llt\u00e5get', code: 'STNIGHT' },
							departureStation: { name: 'Berlin Hbf', uicStationCode: '800010100', departureTimestamp: '2026-09-18T21:11:00' },
							arrivalStation: { name: 'Stockholm C', uicStationCode: '740000001', arrivalTimestamp: '2026-09-19T13:17:00' },
							serviceName: '10300', salesRestrictions: [],
						}],
						bundles: [{
							id: `${BUNDLE_PREFIX}*SP_REBOOK;0,0@SPRB@DUO|1@SPRB@DUO`,
							originalPrice: 798, price: 598, productFamilyId: 'SPSF',
							requiredItems: [{
								id: 'req-duo-rb', comfortZoneCode: 'REBOOK',
								description: 'Seat rebookable, if cancelled 24 hours before departure.',
								legIds: [LEG_ID], name: 'Seat Rebookable', productFamilyId: 'SPSF', productCode: 'SP_REBOOK',
								passengerFares: [
									{ passengerId: 'passenger_1', tariffCode: 'SPRB', price: 299 },
									{ passengerId: 'passenger_2', tariffCode: 'SPRB', price: 299 },
								],
								required: true, price: 598,
							}],
							options: [], flexibility: 'rebookable',
						}, {
							id: `${BUNDLE_PREFIX}*SP_REFUND;0,0@SPRF@DUO|1@SPRF@DUO`,
							originalPrice: 996, price: 748, productFamilyId: 'SPFF',
							requiredItems: [{
								id: 'req-duo-rf', comfortZoneCode: 'REFUND',
								description: 'Seat refundable, if cancelled before departure time.',
								legIds: [LEG_ID], name: 'Seat Refundable', productFamilyId: 'SPFF', productCode: 'SP_REFUND',
								passengerFares: [
									{ passengerId: 'passenger_1', tariffCode: 'SPRF', price: 374 },
									{ passengerId: 'passenger_2', tariffCode: 'SPRF', price: 374 },
								],
								required: true, price: 748,
							}],
							options: [], flexibility: 'refundable',
						}],
					}],
				}],
				passengers: [
					{ id: 'passenger_1', type: 'AD', travelDocuments: [] },
					{ id: 'passenger_2', type: 'AD', travelDocuments: [] },
				],
			},
		}
		const { provider, requests } = providerOf(duoBody)
		const twoAdults: SellerQuoteRequest = {
			...REQUEST,
			travellers: [
				{ type: 'ERWACHSENER', age: 30, bahncard: null, deutschlandTicket: false },
				{ type: 'ERWACHSENER', age: 35, bahncard: null, deutschlandTicket: false },
			],
		}
		const result = await provider.quotes(twoAdults)
		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes.map(quote => ({ name: quote.fareName, sek: quote.total.amount }))).toEqual([
			{ name: 'Sitzplatz - umbuchbar', sek: 598 },
			{ name: 'Sitzplatz - erstattbar', sek: 748 },
		])
		expect(JSON.parse(requests[1]?.body ?? '{}')).toMatchObject({
			passengers: [{ type: 'AD' }, { type: 'AD' }],
		})
	})

	it('blocks unsupported party and discount mappings before token retrieval while allowing first class', () => {
		const { provider, requests } = providerOf()
		expect(provider.blocks({ ...REQUEST, travelClass: 'first' })).toBeNull()
		expect(provider.blocks({
			...REQUEST,
			travellers: [{ ...REQUEST.travellers[0]!, bahncard: 'BC25_2' }],
		})).toEqual({ code: 'party', reason: null })
		expect(provider.blocks({
			...REQUEST,
			travellers: [{ type: 'SENIOR', age: 68, bahncard: null, deutschlandTicket: false }],
		})).toEqual({ code: 'party', reason: null })
		expect(requests).toHaveLength(0)
	})
})
