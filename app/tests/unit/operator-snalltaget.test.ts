import { describe, expect, it, vi } from 'vitest'
import { createAutomatedSellerBookingLink } from '../../src/lib/seller-checkout-link.js'
import { createSnalltagetOperator, type SnalltagetOperatorOptions } from '../../src/lib/operator-snalltaget.js'
import type { EcbRateProvider, SellerEuroApproximation } from '../../src/lib/seller-fx.js'
import {
	SNALLTAGET_SEARCH_ENDPOINT, SNALLTAGET_TOKEN_ENDPOINT,
} from '../../src/lib/seller-snalltaget.js'
import { defaultFareOptions } from '../../src/lib/types.js'
import type { SellerMoney } from '../../src/lib/seller-quotes.js'
import type { Station, Transport, TransportResponse } from '../../src/lib/types.js'

const BERLIN: Station = { id: '8011160', extId: '8011160', name: 'Berlin Hbf' }
const STOCKHOLM: Station = { id: '7400002', extId: '7400002', name: 'Stockholm Central' }
const HAMBURG: Station = { id: '8002549', extId: '8002549', name: 'Hamburg Hbf' }
const MALMO: Station = { id: '7400004', extId: '7400004', name: 'Malm\u00f6 Central' }
const LEG_ID =
	'0:RDA|10300|STNIGHT|2026-09-18|2026-09-18T21:11|2026-09-19T13:17;800010100;740000001'
const BUNDLE_PREFIX =
	'AD.ND*0:RDA|10300|STNIGHT|2026-09-18|2026-09-18T21:11|2026-09-19T13:17,800010100,740000001'

const requiredItem = (family: 'SPSF' | 'SPFF'): object => ({
	id: `required-${family}`,
	comfortZoneCode: family === 'SPSF' ? 'REBOOK' : 'REFUND',
	description: family === 'SPSF'
		? 'Seat rebookable, if cancelled 24 hours before departure.'
		: 'Seat refundable, if cancelled before departure time.',
	legIds: [LEG_ID],
	name: family === 'SPSF' ? 'Seat Rebookable' : 'Seat Refundable',
	productFamilyId: family,
	productCode: family === 'SPSF' ? 'SP_REBOOK' : 'SP_REFUND',
	passengerFares: [{
		passengerId: 'passenger_1', tariffCode: family === 'SPSF' ? 'SPRB' : 'SPRF', price: 499,
	}],
	required: true,
	price: 499,
})

const bundle = (family: 'SPSF' | 'SPFF'): object => ({
	id: `${BUNDLE_PREFIX}*${family === 'SPSF' ? 'SP_REBOOK;0,0@SPRB@' : 'SP_REFUND;0,0@SPRF@'}`,
	originalPrice: 499,
	price: 499,
	productFamilyId: family,
	requiredItems: [requiredItem(family)],
	options: [],
	flexibility: family === 'SPSF' ? 'rebookable' : 'refundable',
})

const searchBody = (): object => ({
	offer: {
		productFamilies: [{
			travelClass: 'SECOND', comfortClass: 'STANDARD', flexLevel: 'SEMI_FLEXIBLE',
			id: 'SPSF', name: 'Seat', code: 'SPSF', description: 'Seat, rebookable',
		}, {
			travelClass: 'SECOND', comfortClass: 'STANDARD', flexLevel: 'FULL_FLEXIBLE',
			id: 'SPFF', name: 'Seat', code: 'SPFF', description: 'Seat, full flex',
		}],
		comfortZones: [
			{ id: 'REBOOK', name: 'Rebookable', code: 'REBOOK' },
			{ id: 'REFUND', name: 'Refundable', code: 'REFUND' },
		],
		travels: [{
			id: 'travel_1', direction: 'outbound',
			destinationStation: { name: 'Stockholm C', uicStationCode: '740000001' },
			routes: [{
				id: LEG_ID,
				legs: [{
					id: LEG_ID,
					serviceType: {
						modality: 'SLEEPER_RAIL_SERVICE', name: 'Sn\u00e4llt\u00e5get', code: 'STNIGHT',
					},
					departureStation: {
						name: 'Berlin Hbf', uicStationCode: '800010100',
						departureTimestamp: '2026-09-18T21:11:00',
					},
					arrivalStation: {
						name: 'Stockholm C', uicStationCode: '740000001',
						arrivalTimestamp: '2026-09-19T13:17:00',
					},
					serviceName: '10300', salesRestrictions: [],
				}],
				bundles: [bundle('SPSF'), bundle('SPFF')],
				bundleAvailability: { logicalAvailability: true, availability: true },
			}],
		}],
		passengers: [{ id: 'passenger_1', type: 'AD', travelDocuments: [] }],
	},
	messages: [],
})

const response = (status: number, body: object): TransportResponse => ({
	status,
	body: JSON.stringify(body),
})

const rates = (available = true): EcbRateProvider => ({
	rates: vi.fn(async () => ({
		kind: 'failure' as const,
		failure: { code: 'network' as const, retryable: true },
	})),
	toApproximateEur: vi.fn(async (money: SellerMoney): Promise<SellerEuroApproximation | null> =>
		available && money.currency === 'SEK' ? {
			original: money,
			approximateEur: 43.25,
			rate: { source: 'ECB', observedOn: '2026-08-24', currency: 'SEK', unitsPerEuro: 11.5376 },
			cardOrIssuerFxFeesExcluded: true,
		} : null),
	savingAgainstEuro: vi.fn(async () => null),
})

const operatorOf = (rateProvider = rates()): {
	operator: ReturnType<typeof createSnalltagetOperator>
	requests: string[]
	resolveExactBooking: SnalltagetOperatorOptions['resolveExactBooking']
} => {
	const requests: string[] = []
	const transport: Transport = vi.fn(async request => {
		requests.push(request.url)
		if (request.url === SNALLTAGET_TOKEN_ENDPOINT) {
			return response(200, {
				access_token: 'public_ephemeral_token_abcdefghijklmnopqrstuvwxyz', expires_in: 900,
			})
		}
		if (request.url === SNALLTAGET_SEARCH_ENDPOINT) return response(200, searchBody())
		return { status: 404, body: '' }
	})
	const resolveExactBooking = vi.fn<NonNullable<SnalltagetOperatorOptions['resolveExactBooking']>>(async context => ({
		href: createAutomatedSellerBookingLink(
			'snalltaget', context.request, context.productFamilyId, context.fareName, '02'.repeat(32),
		)?.href ?? '',
		precision: 'fare',
		automation: 'same-origin-webview',
	}))
	return {
		operator: createSnalltagetOperator({
			transport,
			rates: rateProvider,
			resolveExactBooking,
		}),
		requests,
		resolveExactBooking,
	}
}

describe('Sn\u00e4llt\u00e5get independent operator', () => {
	it('exposes additional exact night-train stations without networking', () => {
		const { operator, requests } = operatorOf()
		expect(operator.serves(HAMBURG, STOCKHOLM)).not.toBeNull()
		expect(operator.serves(BERLIN, MALMO)).not.toBeNull()
		expect(operator.serves(MALMO, STOCKHOLM)).toBeNull()
		expect(requests).toEqual([])
	})

	it('does not contact the provider before the official 2026 night route starts', async () => {
		const { operator, requests } = operatorOf()
		const route = operator.serves(BERLIN, STOCKHOLM)
		await expect(operator.day(route!, '2026-03-26', defaultFareOptions())).resolves.toEqual([])
		expect(requests).toEqual([])
	})

	it('discovers its own train with complete SEK fares, ECB provenance and exact checkouts', async () => {
		const { operator, requests, resolveExactBooking } = operatorOf()
		const route = operator.serves(BERLIN, STOCKHOLM)
		expect(route).not.toBeNull()
		expect(requests).toEqual([])

		const trips = await operator.day(route!, '2026-09-18', defaultFareOptions())
		expect(trips).toHaveLength(2)
		expect(trips.map(trip => trip.className)).toEqual([
			'Sitzplatz - erstattbar', 'Sitzplatz - umbuchbar',
		])
		for (const trip of trips) {
			expect(trip).toMatchObject({
				providerId: 'snalltaget',
				operator: 'Sn\u00e4llt\u00e5get',
				departure: '2026-09-18T21:11:00+02:00',
				arrival: '2026-09-19T13:17:00+02:00',
				price: 43.25,
				originalPrice: { amount: 499, currency: 'SEK' },
				priceApproximation: {
					source: 'ECB', observedOn: '2026-08-24', unitsPerEuro: 11.5376,
					cardOrIssuerFxFeesExcluded: true,
				},
				itinerary: { legs: [{ trainCategory: 'STNIGHT', trainNumber: '10300' }] },
				booking: { precision: 'fare' },
			})
			expect(operator.bookingLink(route!, '2026-09-18', defaultFareOptions(), trip))
				.toEqual(trip.booking)
		}
		expect(requests).toEqual([SNALLTAGET_TOKEN_ENDPOINT, SNALLTAGET_SEARCH_ENDPOINT])
		expect(resolveExactBooking).toHaveBeenCalledTimes(2)
	})

	it('can read prices without creating short-lived checkout state', async () => {
		const { operator, resolveExactBooking } = operatorOf()
		const route = operator.serves(BERLIN, STOCKHOLM)

		const trips = await operator.scanDay!(route!, '2026-09-18', defaultFareOptions())

		expect(operator.surfaces).toEqual({ dayList: true, calendar: true, background: true })
		expect(trips).toHaveLength(2)
		expect(trips[0]).toMatchObject({
			originalPrice: { amount: 499, currency: 'SEK' },
			itinerary: { legs: [{ trainNumber: '10300' }] },
		})
		expect(trips.every(trip => trip.booking === undefined)).toBe(true)
		expect(resolveExactBooking).not.toHaveBeenCalled()
	})

	it('fails closed instead of presenting SEK as EUR when no current ECB rate exists', async () => {
		const { operator } = operatorOf(rates(false))
		const route = operator.serves(BERLIN, STOCKHOLM)

		await expect(operator.day(route!, '2026-09-18', defaultFareOptions())).resolves.toEqual([])
	})

	it('blocks unsupported parties and first class before token retrieval', () => {
		const { operator, requests } = operatorOf()
		expect(operator.blocks({ ...defaultFareOptions(), firstClass: true })).toBe('first-class')
		expect(operator.blocks({
			...defaultFareOptions(),
			travellers: [{ type: 'ERWACHSENER', age: 30, bahncard: 'BC25_2' }],
		})).toBeNull()
		expect(operator.blocks({
			...defaultFareOptions(),
			travellers: [{ type: 'SENIOR', age: 70, bahncard: null }],
		})).toBe('party')
		expect(requests).toEqual([])
	})
})
