import { describe, expect, it, vi } from 'vitest'
import { createAutomatedSellerBookingLink } from '../../src/lib/seller-checkout-link.js'
import type { SellerStationIdentity } from '../../src/lib/seller-match.js'
import {
	createEuropeanSleeperSellerProvider, EUROPEAN_SLEEPER_AVAILABILITY_ENDPOINT,
	EUROPEAN_SLEEPER_SEARCH_ENDPOINT, type EuropeanSleeperExactBookingResolver,
	type EuropeanSleeperStationRecord,
} from '../../src/lib/seller-european-sleeper.js'
import {
	isCompleteSellerFareQuote, sellerQuoteMatchesRequest, type SellerQuoteRequest,
} from '../../src/lib/seller-quotes.js'
import type { Transport, TransportRequest, TransportResponse } from '../../src/lib/types.js'

const BERLIN: SellerStationIdentity = {
	identifiers: ['db:8011102', 'european-sleeper:8010102'],
	displayName: 'Berlin Gesundbrunnen',
}
const BRUSSELS: SellerStationIdentity = {
	identifiers: ['db:8800004', 'european-sleeper:8800104'],
	displayName: 'Bruxelles Midi',
}
const REQUEST: SellerQuoteRequest = {
	origin: BERLIN,
	destination: BRUSSELS,
	isoDay: '2026-09-18',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', age: 30, bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: { legs: [{
		mode: 'rail',
		origin: BERLIN,
		destination: BRUSSELS,
		departure: '2026-09-18T17:25:00+02:00',
		arrival: '2026-09-19T07:08:00+02:00',
		trainCategory: 'ES',
		trainNumber: '474',
	}] },
}

const records = new Map<string, EuropeanSleeperStationRecord>([
	['european-sleeper:8010102', {
		searchId: '8010100', actualIds: ['8010100', '8010102'], name: 'Berlin Hbf',
	}],
	['european-sleeper:8800104', {
		searchId: '8800104', actualIds: ['8800104'], name: 'Bruxelles Midi',
	}],
])

const resolveStation = (station: SellerStationIdentity): EuropeanSleeperStationRecord | null => {
	for (const id of station.identifiers) {
		const record = records.get(id)
		if (record) return record
	}
	return null
}

const searchBody = (): object => ({
	routeSearchResults: [{
		searchResultOutward: [{
			routeId: 'c181e609-05b7-456a-bab6-4203dc2c3402',
			departureDateTime: '2026-09-18T17:25:00',
			trip: {
				trainNumber: '474', travelDate: '2026-09-18',
				arrivalTime: '2026-09-19T07:08:00',
				fromLocationId: '8010100', toLocationId: '8800104',
				passengerTypes: [72], bicycleCount: 0, bookable: true, isOvernight: true,
				detourInfo: { alternativeFromId: '8010102', alternativeToId: null, hasDetour: true },
			},
		}],
		searchResultReturn: [],
	}],
	showNoTrainsOnRequestOutwardDateAlert: false,
	showNoTrainsOnRequestReturnDateAlert: false,
})

const availabilityBody = (amount = 99.99): object => ({
	availabilityResult: { availability: {
		requestedDepartureStationId: '8010100', requestedArrivalStationId: '8800104',
		departureStationId: '8010102', arrivalStationId: '8800104',
		departureTime: '2026-09-18T17:25:00', arrivalTime: '2026-09-19T07:08:00',
		priceClasses: [{
			placeTypeKey: 'seat-second-class', freeSeatsCount: 42, bookable: true,
			prices: { eur: 99.99 },
			fareTypes: [{
				id: 'easy-night', bookable: true, availableSeats: 42, prices: { eur: amount },
			}],
		}],
		sections: [{
			id: 1, departureStationId: '8010100', arrivalStationId: '8800104',
		}],
	} },
})

const response = (status: number, body: object | string): TransportResponse => ({
	status,
	body: typeof body === 'string' ? body : JSON.stringify(body),
})

const booking = (): EuropeanSleeperExactBookingResolver => vi.fn<EuropeanSleeperExactBookingResolver>(async context => ({
	href: createAutomatedSellerBookingLink(
		'european-sleeper', context.request, 'seat-second-class:easy-night',
		'Easy Night Seat', '01'.repeat(32),
	)?.href ?? '',
	precision: 'fare',
	automation: 'same-origin-webview',
}))

const providerOf = (availability: object = availabilityBody()): {
	provider: ReturnType<typeof createEuropeanSleeperSellerProvider>
	requests: TransportRequest[]
	resolveBooking: EuropeanSleeperExactBookingResolver
} => {
	const requests: TransportRequest[] = []
	const transport: Transport = vi.fn(async request => {
		requests.push(request)
		if (request.url === EUROPEAN_SLEEPER_SEARCH_ENDPOINT) return response(200, searchBody())
		if (request.url === EUROPEAN_SLEEPER_AVAILABILITY_ENDPOINT) return response(200, availability)
		return response(404, '')
	})
	const resolveBooking = booking()
	return {
		requests,
		resolveBooking,
		provider: createEuropeanSleeperSellerProvider({
			transport,
			resolveStation,
			resolveExactBooking: resolveBooking,
		}),
	}
}

describe('European Sleeper seller quote', () => {
	it('quotes the exact direct night train with the complete required seat fare', async () => {
		const { provider, requests, resolveBooking } = providerOf()
		const result = await provider.quotes(REQUEST)

		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(1)
		expect(result.quotes[0]).toMatchObject({
			providerId: 'european-sleeper',
			seller: { name: 'European Sleeper' },
			fareName: 'Easy Night - Sitzplatz',
			total: { amount: 99.99, currency: 'EUR' },
			completeness: {
				partyTotal: 'complete', itinerary: 'complete',
				requiredFees: 'included', requiredAddOns: 'included',
			},
			terms: {
				trainBinding: 'bound', validity: { kind: 'itinerary' },
				refund: 'not-permitted', exchange: 'not-permitted',
				seatReservation: 'included', localTransit: 'not-included',
			},
			booking: { precision: 'fare' },
		})
		expect(result.quotes[0] && isCompleteSellerFareQuote(result.quotes[0])).toBe(true)
		expect(result.quotes[0] && sellerQuoteMatchesRequest(result.quotes[0], REQUEST)).toBe(true)
		expect(resolveBooking).toHaveBeenCalledWith(expect.objectContaining({
			routeId: 'c181e609-05b7-456a-bab6-4203dc2c3402',
			trainNumber: '474', actualFromLocationId: '8010102', totalEur: 99.99,
		}))
		expect(requests).toHaveLength(2)
		expect(JSON.parse(requests[0]?.body ?? '{}')).toEqual({
			fromLocationId: '8010100', toLocationId: '8800104', departureDate: '2026-09-18',
			passengerTypes: [72], bicycleCount: 0, petsCount: 0,
		})
		expect(JSON.parse(requests[1]?.body ?? '{}')).toEqual({
			trainRouteId: 'c181e609-05b7-456a-bab6-4203dc2c3402',
			fromLocationId: '8010100', toLocationId: '8800104', passengerTypes: [72],
			trainNumber: '474', travelDate: '2026-09-18', bicycleCount: 0,
		})
	})

	it('fails closed when the fare total and class total disagree', async () => {
		const { provider, resolveBooking } = providerOf(availabilityBody(98.99))
		await expect(provider.quotes(REQUEST)).resolves.toEqual({ kind: 'success', quotes: [] })
		expect(resolveBooking).not.toHaveBeenCalled()
	})

	it('falls back to sleeper berth with Schlafwagen label when seats and couchettes are sold out', async () => {
		const fallbackAvailability = {
			availabilityResult: { availability: {
				requestedDepartureStationId: '8010100', requestedArrivalStationId: '8800104',
				departureStationId: '8010102', arrivalStationId: '8800104',
				departureTime: '2026-09-18T17:25:00', arrivalTime: '2026-09-19T07:08:00',
				priceClasses: [
					{ placeTypeKey: 'seat-second-class', freeSeatsCount: 0, bookable: false, prices: { eur: 99.99 }, fareTypes: [] },
					{ placeTypeKey: 'couchette-5', freeSeatsCount: 0, bookable: false, prices: { eur: 119.99 }, fareTypes: [] },
					{
						placeTypeKey: 'berth-triple', freeSeatsCount: 4, bookable: true, prices: { eur: 149.99 },
						fareTypes: [{ id: 'easy-night', bookable: true, availableSeats: 4, prices: { eur: 149.99 } }],
					},
				],
				sections: [{ id: 1, departureStationId: '8010100', arrivalStationId: '8800104' }],
			} },
		}
		const { provider } = providerOf(fallbackAvailability)
		const result = await provider.quotes(REQUEST)
		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(1)
		expect(result.quotes[0]).toMatchObject({
			fareName: 'Easy Night - Schlafwagen',
			total: { amount: 149.99, currency: 'EUR' },
		})
	})

	it('blocks an unmapped party without spending a request', () => {
		const { provider, requests } = providerOf()
		expect(provider.blocks({ ...REQUEST, travellers: [
			...REQUEST.travellers,
			{ type: 'ERWACHSENER', age: 30, bahncard: null, deutschlandTicket: false },
			{ type: 'KIND', age: 9, bahncard: null, deutschlandTicket: false },
		], bikeCarriage: true })).toBeNull()
		expect(provider.blocks({ ...REQUEST, travellers: [
			...REQUEST.travellers,
			{ type: 'KIND', bahncard: null, deutschlandTicket: false },
		] })).toEqual({ code: 'party', reason: null })
		expect(provider.blocks({ ...REQUEST, travellers: Array.from({ length: 6 }, () => REQUEST.travellers[0]!) }))
			.toEqual({ code: 'party', reason: null })
		expect(requests).toHaveLength(0)
	})
})
