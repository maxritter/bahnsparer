import { describe, expect, it, vi } from 'vitest'
import { createAutomatedSellerBookingLink } from '../../src/lib/seller-checkout-link.js'
import {
	createEuropeanSleeperOperator, type EuropeanSleeperOperatorOptions,
} from '../../src/lib/operator-european-sleeper.js'
import {
	EUROPEAN_SLEEPER_AVAILABILITY_ENDPOINT, EUROPEAN_SLEEPER_SEARCH_ENDPOINT,
} from '../../src/lib/seller-european-sleeper.js'
import { defaultFareOptions } from '../../src/lib/types.js'
import type { Station, Transport, TransportResponse } from '../../src/lib/types.js'

const BERLIN: Station = {
	id: '8011160', extId: '8011160', name: 'Berlin Hbf',
}
const BRUSSELS: Station = {
	id: '8800004', extId: '8800004', name: 'Bruxelles Midi',
}
const PRAGUE: Station = { id: '5400014', extId: '5400014', name: 'Praha hl.n.' }
const PARIS_NORD: Station = { id: '8700014', extId: '8700014', name: 'Paris Nord' }
const AACHEN: Station = { id: '8000001', extId: '8000001', name: 'Aachen Hbf' }
const MILAN: Station = { id: '8300047', extId: '8300047', name: 'Milano Porta Garibaldi' }

const searchBody = (): object => ({
	routeSearchResults: [{
		searchResultOutward: [{
			routeId: 'c181e609-05b7-456a-bab6-4203dc2c3402',
			departureDateTime: '2026-09-18T17:25:00',
			trip: {
				trainNumber: '474', travelDate: '2026-09-18',
				arrivalTime: '2026-09-19T07:08:00',
				fromLocationId: '8010100', toLocationId: '8800104',
				passengerTypes: [72], bicycleCount: 0, bookable: true,
				detourInfo: { alternativeFromId: null, alternativeToId: null, hasDetour: false },
			},
		}],
		searchResultReturn: [],
	}],
})

const availabilityBody = (amount = 99.99): object => ({
	availabilityResult: { availability: {
		requestedDepartureStationId: '8010100', requestedArrivalStationId: '8800104',
		departureStationId: '8010100', arrivalStationId: '8800104',
		departureTime: '2026-09-18T17:25:00', arrivalTime: '2026-09-19T07:08:00',
		priceClasses: [{
			placeTypeKey: 'seat-second-class', bookable: true, prices: { eur: 99.99 },
			fareTypes: [{
				id: 'easy-night', bookable: true, availableSeats: 12, prices: { eur: amount },
			}],
		}],
		sections: [{ id: 1, departureStationId: '8010100', arrivalStationId: '8800104' }],
	} },
})

const response = (status: number, body: object): TransportResponse => ({
	status,
	body: JSON.stringify(body),
})

const operatorOf = (availability = availabilityBody()): {
	operator: ReturnType<typeof createEuropeanSleeperOperator>
	requests: string[]
	resolveExactBooking: EuropeanSleeperOperatorOptions['resolveExactBooking']
} => {
	const requests: string[] = []
	const transport: Transport = vi.fn(async request => {
		requests.push(request.url)
		if (request.url === EUROPEAN_SLEEPER_SEARCH_ENDPOINT) return response(200, searchBody())
		if (request.url === EUROPEAN_SLEEPER_AVAILABILITY_ENDPOINT) return response(200, availability)
		return { status: 404, body: '' }
	})
	const resolveExactBooking: EuropeanSleeperOperatorOptions['resolveExactBooking'] = vi.fn<
		NonNullable<EuropeanSleeperOperatorOptions['resolveExactBooking']>
	>(async context => ({
		href: createAutomatedSellerBookingLink(
			'european-sleeper', context.request, 'seat-second-class:easy-night',
			'Easy Night Seat', '01'.repeat(32),
		)?.href ?? '',
		precision: 'fare',
		automation: 'same-origin-webview',
	}))
	return {
		operator: createEuropeanSleeperOperator({ transport, resolveExactBooking }),
		requests,
		resolveExactBooking,
	}
}

describe('European Sleeper independent operator', () => {
	it('exposes other exact stations on official Germany-relevant routes without networking', () => {
		const { operator, requests } = operatorOf()
		expect(operator.serves({ id: '8011160', extId: '8011160', name: 'Berlin Hbf' }, PRAGUE))
			.not.toBeNull()
		expect(operator.serves({ id: '8000147', extId: '8000147', name: 'Hamburg-Harburg' }, PARIS_NORD))
			.not.toBeNull()
		expect(operator.serves(BRUSSELS, PRAGUE)).toBeNull()
		expect(requests).toEqual([])
	})

	it('does not contact the provider before a dated route starts', async () => {
		const { operator, requests } = operatorOf()
		const route = operator.serves(AACHEN, MILAN)
		expect(route).not.toBeNull()
		await expect(operator.day(route!, '2026-09-08', defaultFareOptions())).resolves.toEqual([])
		expect(requests).toEqual([])
	})

	it('discovers and fully prices a train before exposing its exact checkout', async () => {
		const { operator, requests, resolveExactBooking } = operatorOf()
		const route = operator.serves(BERLIN, BRUSSELS)
		expect(route).not.toBeNull()
		expect(requests).toEqual([])

		const trips = await operator.day(route!, '2026-09-18', defaultFareOptions())
		expect(trips).toHaveLength(1)
		expect(trips[0]).toMatchObject({
			providerId: 'european-sleeper',
			operator: 'European Sleeper',
			departure: '2026-09-18T17:25:00+02:00',
			arrival: '2026-09-19T07:08:00+02:00',
			price: 99.99,
			changes: 0,
			departureStation: 'Berlin Hbf',
			arrivalStation: 'Bruxelles Midi',
			className: 'Easy Night - Sitzplatz',
			itinerary: { legs: [{ trainCategory: 'ES', trainNumber: '474' }] },
			booking: { precision: 'fare' },
		})
		expect(operator.bookingLink(route!, '2026-09-18', defaultFareOptions(), trips[0]))
			.toEqual(trips[0]?.booking)
		expect(requests).toEqual([
			EUROPEAN_SLEEPER_SEARCH_ENDPOINT,
			EUROPEAN_SLEEPER_AVAILABILITY_ENDPOINT,
		])
		expect(resolveExactBooking).toHaveBeenCalledTimes(1)
	})

	it('prices calendar and background days without preparing a checkout', async () => {
		const { operator, resolveExactBooking } = operatorOf()
		const route = operator.serves(BERLIN, BRUSSELS)

		const trips = await operator.scanDay!(route!, '2026-09-18', defaultFareOptions())

		expect(operator.surfaces).toEqual({ dayList: true, calendar: true, background: true })
		expect(trips).toHaveLength(1)
		expect(trips[0]).toMatchObject({ price: 99.99, itinerary: { legs: [{ trainNumber: '474' }] } })
		expect(trips[0]?.booking).toBeUndefined()
		expect(resolveExactBooking).not.toHaveBeenCalled()
	})

	it('fails closed when the complete fare evidence disagrees', async () => {
		const { operator, resolveExactBooking } = operatorOf(availabilityBody(98.99))
		const route = operator.serves(BERLIN, BRUSSELS)

		await expect(operator.day(route!, '2026-09-18', defaultFareOptions())).resolves.toEqual([])
		expect(resolveExactBooking).not.toHaveBeenCalled()
	})

	it('prices multi-passenger, child (4-11), bicycle and couchette fallback honestly', async () => {
		const transport: Transport = vi.fn(async request => {
			if (request.url === EUROPEAN_SLEEPER_SEARCH_ENDPOINT) {
				const sent = JSON.parse(request.body ?? '{}') as { passengerTypes: number[], bicycleCount: number }
				return response(200, {
					routeSearchResults: [{
						searchResultOutward: [{
							routeId: 'c181e609-05b7-456a-bab6-4203dc2c3402',
							departureDateTime: '2026-09-18T17:25:00',
							trip: {
								trainNumber: '474', travelDate: '2026-09-18',
								arrivalTime: '2026-09-19T07:08:00',
								fromLocationId: '8010100', toLocationId: '8800104',
								passengerTypes: sent.passengerTypes, bicycleCount: sent.bicycleCount, bookable: true,
								detourInfo: { alternativeFromId: null, alternativeToId: null, hasDetour: false },
							},
						}],
						searchResultReturn: [],
					}],
				})
			}
			return response(200, {
				availabilityResult: { availability: {
					requestedDepartureStationId: '8010100', requestedArrivalStationId: '8800104',
					departureStationId: '8010100', arrivalStationId: '8800104',
					departureTime: '2026-09-18T17:25:00', arrivalTime: '2026-09-19T07:08:00',
					priceClasses: [
						{
							placeTypeKey: 'seat-second-class', bookable: false, freeSeatsCount: 0,
							prices: { eur: 88.98 }, fareTypes: [],
						},
						{
							placeTypeKey: 'couchette-5-women-only', bookable: true, freeSeatsCount: 10,
							prices: { eur: 99.98 },
							fareTypes: [{ id: 'easy-night', bookable: true, availableSeats: 10, prices: { eur: 99.98 } }],
						},
						{
							placeTypeKey: 'couchette-5', bookable: true, freeSeatsCount: 12,
							prices: { eur: 108.98 },
							fareTypes: [{ id: 'easy-night', bookable: true, availableSeats: 12, prices: { eur: 108.98 } }],
						},
						{
							placeTypeKey: 'berth-triple', bookable: true, freeSeatsCount: 6,
							prices: { eur: 229.98 },
							fareTypes: [{ id: 'easy-night', bookable: true, availableSeats: 6, prices: { eur: 229.98 } }],
						},
					],
					sections: [{ id: 1, departureStationId: '8010100', arrivalStationId: '8800104' }],
				} },
			})
		})
		const resolveExactBooking: EuropeanSleeperOperatorOptions['resolveExactBooking'] = vi.fn<
			NonNullable<EuropeanSleeperOperatorOptions['resolveExactBooking']>
		>(async context => ({
			href: createAutomatedSellerBookingLink(
				'european-sleeper', context.request, `${context.placeTypeKey}:easy-night`,
				'Easy Night Couchette', '01'.repeat(32),
			)?.href ?? '',
			precision: 'fare',
			automation: 'same-origin-webview',
		}))
		const operator = createEuropeanSleeperOperator({ transport, resolveExactBooking })
		const route = operator.serves(BERLIN, BRUSSELS)!
		const familyBike = {
			...defaultFareOptions(),
			bikeCarriage: true,
			travellers: [
				{ type: 'ERWACHSENER' as const, age: 35, bahncard: 'BC25_2' as const },
				{ type: 'KIND' as const, age: 8, bahncard: null },
			],
		}
		expect(operator.blocks(familyBike)).toBeNull()
		const trips = await operator.day(route, '2026-09-18', familyBike)
		expect(trips).toHaveLength(1)
		expect(trips[0]).toMatchObject({
			price: 108.98,
			className: 'Easy Night - Liegewagen',
		})
		expect(resolveExactBooking).toHaveBeenCalledWith(expect.objectContaining({
			placeTypeKey: 'couchette-5',
			placeTypeGroupKey: 'couchette',
			searchRequest: expect.objectContaining({ passengerTypes: [72, 73], bicycleCount: 1 }),
		}))
	})

	it('blocks unsupported parties and first class before a request', () => {
		const { operator, requests } = operatorOf()
		expect(operator.blocks({ ...defaultFareOptions(), firstClass: true })).toBe('first-class')
		expect(operator.blocks({
			...defaultFareOptions(),
			bikeCarriage: true,
			travellers: [
				{ type: 'ERWACHSENER', age: 30, bahncard: 'BC25_2' },
				{ type: 'ERWACHSENER', age: 32, bahncard: null },
				{ type: 'KIND', age: 7, bahncard: null },
			],
		})).toBeNull()
		// Child without explicit age crosses ES's 4-11 / 12+ boundary and fails closed.
		expect(operator.blocks({
			...defaultFareOptions(),
			travellers: [
				{ type: 'ERWACHSENER', age: 30, bahncard: null },
				{ type: 'KIND', bahncard: null },
			],
		})).toBe('party')
		expect(operator.blocks({
			...defaultFareOptions(),
			travellers: [{ type: 'HUND', bahncard: null }],
		})).toBe('party')
		expect(requests).toEqual([])
	})
})
