import { describe, expect, it } from 'vitest'
import { fareIncludesSeat, seatReservationRequest, seatReservationRequests } from '../../src/lib/seat-reservation.js'
import type { Connection, Leg } from '../../src/lib/types.js'

const leg = (over: Partial<Leg> = {}): Leg => ({
	line: 'ICE 1000', product: 'ICE', category: 'ICE', number: '1000',
	from: 'Ingolstadt Hbf', to: 'Berlin Hbf', fromExtId: '8000183', toExtId: '8011160',
	fromUic: null, toUic: null,
	departure: '2026-09-24T19:40:00+02:00', arrival: '2026-09-24T23:23:00+02:00',
	fromPlatform: null, toPlatform: null, fromPlatformActual: null, toPlatformActual: null,
	departureRealtime: null, arrivalRealtime: null,
	direction: null, amenities: [], occupancy: null, cancelled: false,
	...over,
} as Leg)

const connection = (legs: Leg[], over: Partial<Connection> = {}): Connection => ({
	departure: legs[0]!.departure,
	arrival: legs[legs.length - 1]!.arrival,
	durationMs: 6 * 3600_000,
	changes: legs.filter(part => part.product !== 'WALK').length - 1,
	price: 72.99,
	refreshToken: 'ctx-1',
	legs,
	stopovers: [],
	occupancy: null,
	departureRealtime: null,
	arrivalRealtime: null,
	disruption: null,
	notices: [],
	hasPartialPrice: false,
	cancelled: false,
	...over,
} as Connection)

const regional = (over: Partial<Leg> = {}): Leg => leg({
	line: 'RE 71', product: 'RE', category: 'RE', number: '71',
	from: 'Mindelheim', to: 'Augsburg Hbf', fromExtId: '8004009', toExtId: '8000013',
	departure: '2026-09-24T17:29:00+02:00', arrival: '2026-09-24T18:18:00+02:00',
	...over,
})

describe('seatReservationRequests', () => {
	it('asks for every reservable train of a connection with transfers, regional legs excluded', () => {
		const requests = seatReservationRequests(connection([
			regional(),
			leg({ line: 'RB 13', product: 'RB', category: 'RB', number: '13', from: 'Augsburg Hbf', to: 'Ingolstadt Hbf', fromExtId: '8000013', toExtId: '8000183', departure: '2026-09-24T18:28:00+02:00', arrival: '2026-09-24T19:31:00+02:00' }),
			leg(),
		]), false)

		expect(requests.map(request => request.train.number)).toEqual(['1000'])
		expect(requests[0]?.train.fromExtId).toBe('8000183')
		expect(requests[0]?.seats).toBe(1)
	})

	it('keeps one request per long-distance train when two of them follow each other', () => {
		const requests = seatReservationRequests(connection([
			leg({ line: 'ICE 888', number: '888', from: 'München Hbf', to: 'Nürnberg Hbf', fromExtId: '8000261', toExtId: '8000284', departure: '2026-09-24T04:03:00+02:00', arrival: '2026-09-24T05:22:00+02:00' }),
			leg({ line: 'Fußweg', product: 'WALK', category: null, number: null, from: 'Nürnberg Hbf', to: 'Nürnberg Hbf', departure: '2026-09-24T05:22:00+02:00', arrival: '2026-09-24T05:37:00+02:00' }),
			leg({ line: 'ICE 604', number: '604', from: 'Nürnberg Hbf', to: 'Berlin Hbf', fromExtId: '8000284', toExtId: '8011160', departure: '2026-09-24T05:37:00+02:00', arrival: '2026-09-24T09:29:00+02:00' }),
		]), true)

		expect(requests.map(request => request.train.number)).toEqual(['888', '604'])
		expect(requests.every(request => request.firstClass)).toBe(true)
	})

	it('asks nothing for a cancelled connection or trains without station ids', () => {
		expect(seatReservationRequests(connection([leg()], { cancelled: true }), false)).toEqual([])
		expect(seatReservationRequests(connection([leg({ toExtId: null })]), false)).toEqual([])
		expect(seatReservationRequests(null, false)).toEqual([])
	})

	it('suppresses standalone seat requests when a fare already includes a seat (e.g. 1st-class Flexpreis)', () => {
		expect(fareIncludesSeat({ name: 'Flexpreis', firstClass: true, conditions: [] })).toBe(true)
		expect(fareIncludesSeat({ name: 'Super Sparpreis', firstClass: true, conditions: [] })).toBe(false)
		expect(fareIncludesSeat({ name: 'Flexpreis', firstClass: false, conditions: [] })).toBe(false)
		expect(fareIncludesSeat({
			name: 'Sparpreis', firstClass: false, conditions: ['Sitzplatzreservierung inklusive'],
		})).toBe(true)
		expect(seatReservationRequests(connection([leg()]), true, { seatIncluded: true })).toEqual([])
	})

	it('still exposes the single direct-train request the live suite relies on', () => {
		expect(seatReservationRequest(connection([leg()]), false)?.train.number).toBe('1000')
		expect(seatReservationRequest(connection([regional(), leg()]), false)).toBeNull()
	})
})
