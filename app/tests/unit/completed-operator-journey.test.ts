import { describe, expect, it, vi } from 'vitest'
import {
	completeOperatorJourney, createOperatorStopResolver, OPERATOR_CONNECTOR_PRODUCTS,
	selectCompletedOperatorJourneys, type CompletedOperatorJourney,
	type OperatorStopResolver,
} from '../../src/lib/completed-operator-journey.js'
import type { DbApi } from '../../src/lib/db-api.js'
import { operatorTripEndpointMatch, type OperatorStopIdentity, type OperatorTrip } from '../../src/lib/operators.js'
import { defaultFareOptions, type Connection, type Leg, type Station } from '../../src/lib/types.js'

const station = (
	name: string,
	extId = name.toLowerCase().replace(/\s/g, '-'),
	products = ['REGIONAL'],
): Station => ({ id: `lid-${extId}`, extId, name, products })

const ORIGIN = station('Potsdam Hbf', '8012666')
const FLIX_FROM = station('Berlin Hbf', '8011160')
const FLIX_TO = station('Koeln Hbf', '8000207')
const DESTINATION = station('Bonn Hbf', '8000044')

const trip = (over: Partial<OperatorTrip> = {}): OperatorTrip => ({
	id: 'flix-1',
	providerId: 'flix',
	operator: 'FlixTrain',
	departure: '2026-08-20T08:00:00.000Z',
	arrival: '2026-08-20T12:00:00.000Z',
	durationMs: 4 * 3600_000,
	price: 20,
	changes: 0,
	departureStation: 'Berlin Hbf',
	arrivalStation: 'Koeln Hbf',
	departureStopId: 'flix-berlin-hbf',
	arrivalStopId: 'flix-koeln-hbf',
	...over,
})

const leg = (from: string, to: string, departure: string, arrival: string, product = 'REGIONAL'): Leg => ({
	line: 'RE 1',
	product,
	category: 'RE',
	number: '1',
	from,
	to,
	fromExtId: null,
	toExtId: null,
	departure,
	arrival,
	fromPlatform: null,
	toPlatform: null,
	fromPlatformActual: null,
	toPlatformActual: null,
	departureRealtime: null,
	arrivalRealtime: null,
	samePlatformAfter: false,
	direction: null,
	amenities: [],
	occupancy: null,
	cancelled: false,
})

const connection = (over: Partial<Connection> = {}): Connection => {
	const departure = over.departure ?? '2026-08-20T07:00:00.000Z'
	const arrival = over.arrival ?? '2026-08-20T07:30:00.000Z'
	return {
		departure,
		arrival,
		durationMs: new Date(arrival).getTime() - new Date(departure).getTime(),
		changes: 0,
		price: 5,
		legs: [leg('A', 'B', departure, arrival)],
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
	}
}

const api = (over: Partial<DbApi> = {}): DbApi => ({
	locations: vi.fn(async () => []),
	bestPriceForDay: vi.fn(async isoDay => ({ isoDay, intervals: [], messages: [], lastBookableDay: null })),
	journeysAt: vi.fn(async () => []),
	fareLadder: vi.fn(async () => []),
	journeyFromShare: vi.fn(async () => null),
	...over,
})

const resolver = (byId: Record<string, Station | null>): OperatorStopResolver => ({
	resolve: vi.fn(async (stop: OperatorStopIdentity) => byId[stop.stopId] ?? null),
})

describe('operatorTripEndpointMatch', () => {
	it('is a strict, network-free gate for an end-to-end comparison', () => {
		const exact = trip({
			departureStation: 'Potsdam Hbf',
			arrivalStation: 'Bonn Hbf',
		})
		expect(operatorTripEndpointMatch(exact, ORIGIN, DESTINATION)).toEqual({
			departure: 'exact',
			arrival: 'exact',
			comparable: true,
		})

		expect(operatorTripEndpointMatch(trip(), ORIGIN, DESTINATION)).toEqual({
			departure: 'unresolved',
			arrival: 'unresolved',
			comparable: false,
		})
	})

	it('treats a missing provider stop id as unresolved even when names match', () => {
		const missingIdentity = trip({
			departureStation: ORIGIN.name,
			arrivalStation: DESTINATION.name,
			departureStopId: '',
		})
		expect(operatorTripEndpointMatch(missingIdentity, ORIGIN, DESTINATION).comparable).toBe(false)
	})
})

describe('createOperatorStopResolver', () => {
	it('matches a rail station and caches concurrent work by provider stop id', async () => {
		const locations = vi.fn(async () => [
			station('Koeln Messe/Deutz', '8003368'),
			station('Koeln Messe/Deutz, Busbahnhof', 'bus', ['BUS']),
		])
		const stopResolver = createOperatorStopResolver(api({ locations }))
		const stop: OperatorStopIdentity = {
			providerId: 'flix',
			stopId: 'flix-messe-deutz',
			name: 'K\u00f6ln Messe/Deutz Bf',
		}

		const [first, second] = await Promise.all([
			stopResolver.resolve(stop),
			stopResolver.resolve(stop),
		])
		expect(first?.extId).toBe('8003368')
		expect(second).toEqual(first)
		expect(locations).toHaveBeenCalledTimes(1)

		await stopResolver.resolve({ ...stop, name: 'renamed by provider' })
		expect(locations).toHaveBeenCalledTimes(1)
	})

	it('does not guess between equally plausible DB stations', async () => {
		const stopResolver = createOperatorStopResolver(api({
			locations: vi.fn(async () => [
				station('Neustadt Bahnhof', 'one'),
				station('Neustadt Bf', 'two'),
			]),
		}))
		const found = await stopResolver.resolve({
			providerId: 'flix', stopId: 'neustadt', name: 'Neustadt station',
		})
		expect(found).toBeNull()
	})

	it('accepts DBs station location id when the optional product list is absent', async () => {
		const dbStation: Station = {
			id: 'A=1@O=Berlin Hbf@L=8011160@',
			extId: '8011160',
			name: 'Berlin Hbf',
		}
		const stopResolver = createOperatorStopResolver(api({
			locations: vi.fn(async () => [dbStation]),
		}))
		const found = await stopResolver.resolve({
			providerId: 'flix', stopId: 'berlin-hbf', name: 'Berlin Hbf',
		})
		expect(found).toEqual(dbStation)
	})
})

describe('completeOperatorJourney', () => {
	it('returns the carrier fare without DB calls when both actual stops match', async () => {
		const db = api()
		const exactTrip = trip({
			departureStation: ORIGIN.name,
			arrivalStation: DESTINATION.name,
		})
		const [completed] = await completeOperatorJourney({
			api: db,
			trip: exactTrip,
			origin: ORIGIN,
			destination: DESTINATION,
			options: defaultFareOptions(),
			ownsDeutschlandTicket: false,
		})

		expect(completed.fare).toEqual({
			kind: 'complete', operatorPrice: 20, connectorPrice: 0, total: 20,
		})
		expect(completed.durationMs).toBe(exactTrip.durationMs)
		expect(db.locations).not.toHaveBeenCalled()
		expect(db.journeysAt).not.toHaveBeenCalled()
	})

	it('uses at most two rail-only searches and includes both buffers in the chain', async () => {
		const accessCheap = connection({
			departure: '2026-08-20T06:00:00.000Z',
			arrival: '2026-08-20T07:30:00.000Z',
			price: 5,
		})
		const accessFast = connection({
			departure: '2026-08-20T07:00:00.000Z',
			arrival: '2026-08-20T07:25:00.000Z',
			price: 10,
		})
		const egress = connection({
			departure: '2026-08-20T12:30:00.000Z',
			arrival: '2026-08-20T13:00:00.000Z',
			price: 7,
		})
		const journeysAt = vi.fn(async (from: string) =>
			from === ORIGIN.id ? [accessCheap, accessFast] : [egress])
		const db = api({ journeysAt })
		const completed = await completeOperatorJourney({
			api: db,
			trip: trip(),
			origin: ORIGIN,
			destination: DESTINATION,
			options: defaultFareOptions(),
			ownsDeutschlandTicket: false,
			resolver: resolver({
				'flix-berlin-hbf': FLIX_FROM,
				'flix-koeln-hbf': FLIX_TO,
			}),
		})

		expect(journeysAt).toHaveBeenCalledTimes(2)
		expect(journeysAt.mock.calls[0][2]).toBe('2026-08-20T07:30:00.000Z')
		expect(journeysAt.mock.calls[1][2]).toBe('2026-08-20T12:30:00.000Z')
		for (const call of journeysAt.mock.calls) {
			expect(call[3].products).toEqual(OPERATOR_CONNECTOR_PRODUCTS)
			expect(call[3].products).not.toContain('BUS')
		}
		// Cheapest and fastest, not one artificial weighted winner.
		expect(completed).toHaveLength(2)
		expect(completed[0].fare).toMatchObject({ kind: 'complete', total: 32 })
		expect(completed[0].departure).toBe('2026-08-20T06:00:00.000Z')
		expect(completed[0].arrival).toBe('2026-08-20T13:00:00.000Z')
		expect(completed[1].fare).toMatchObject({ kind: 'complete', total: 37 })
		expect(completed[1].departure).toBe('2026-08-20T07:00:00.000Z')
	})

	it('rejects a connector that misses the 30-minute boundary', async () => {
		const tooLate = connection({
			departure: '2026-08-20T07:00:00.000Z',
			arrival: '2026-08-20T07:31:00.000Z',
		})
		const db = api({ journeysAt: vi.fn(async () => [tooLate]) })
		const [completed] = await completeOperatorJourney({
			api: db,
			trip: trip({ arrivalStation: DESTINATION.name }),
			origin: ORIGIN,
			destination: DESTINATION,
			options: defaultFareOptions(),
			ownsDeutschlandTicket: false,
			resolver: resolver({ 'flix-berlin-hbf': FLIX_FROM }),
		})

		expect(completed.fare.kind).toBe('partial')
		if (completed.fare.kind === 'partial') {
			expect(completed.fare.total).toBeNull()
			expect(completed.fare.reasons).toContain('access-unavailable')
		}
	})

	it('rejects a bus leg even if DB returns it for a rail-only request', async () => {
		const byBus = connection({
			legs: [leg('Potsdam Hbf', 'Berlin Hbf',
				'2026-08-20T07:00:00.000Z', '2026-08-20T07:30:00.000Z', 'BUS')],
		})
		const [completed] = await completeOperatorJourney({
			api: api({ journeysAt: vi.fn(async () => [byBus]) }),
			trip: trip({ arrivalStation: DESTINATION.name }),
			origin: ORIGIN,
			destination: DESTINATION,
			options: defaultFareOptions(),
			ownsDeutschlandTicket: false,
			resolver: resolver({ 'flix-berlin-hbf': FLIX_FROM }),
		})

		expect(completed.fare.kind).toBe('partial')
		if (completed.fare.kind === 'partial') {
			expect(completed.fare.reasons).toContain('access-unavailable')
		}
	})

	it('uses zero only for a connector returned by DBs D-ticket-only query', async () => {
		const covered = connection({ price: 11 })
		const journeysAt = vi.fn(async () => [covered])
		const [completed] = await completeOperatorJourney({
			api: api({ journeysAt }),
			trip: trip({ arrivalStation: DESTINATION.name }),
			origin: ORIGIN,
			destination: DESTINATION,
			options: defaultFareOptions(),
			ownsDeutschlandTicket: true,
			resolver: resolver({ 'flix-berlin-hbf': FLIX_FROM }),
		})

		expect(journeysAt.mock.calls[0][3].deutschlandTicketOnly).toBe(true)
		expect(completed.access?.fare).toEqual({ kind: 'deutschland-ticket', amount: 0 })
		expect(completed.fare).toMatchObject({ kind: 'complete', connectorPrice: 0, total: 20 })
	})

	it('does not infer D-ticket coverage when the confirming query returns nothing', async () => {
		const journeysAt = vi.fn(async () => [])
		const [completed] = await completeOperatorJourney({
			api: api({ journeysAt }),
			trip: trip({ arrivalStation: DESTINATION.name }),
			origin: ORIGIN,
			destination: DESTINATION,
			options: defaultFareOptions(),
			ownsDeutschlandTicket: true,
			resolver: resolver({ 'flix-berlin-hbf': FLIX_FROM }),
		})

		expect(journeysAt).toHaveBeenCalledTimes(1)
		expect(completed.fare.kind).toBe('partial')
		if (completed.fare.kind === 'partial') expect(completed.fare.total).toBeNull()
	})

	it('keeps the total unknown when a paid connector has only a partial fare', async () => {
		const partial = connection({ price: 4, hasPartialPrice: true })
		const [completed] = await completeOperatorJourney({
			api: api({ journeysAt: vi.fn(async () => [partial]) }),
			trip: trip({ arrivalStation: DESTINATION.name }),
			origin: ORIGIN,
			destination: DESTINATION,
			options: defaultFareOptions(),
			ownsDeutschlandTicket: false,
			resolver: resolver({ 'flix-berlin-hbf': FLIX_FROM }),
		})

		expect(completed.fare).toEqual({
			kind: 'partial',
			operatorPrice: 20,
			knownConnectorPrice: 4,
			total: null,
			reasons: ['access-fare-partial'],
		})
	})

	it('keeps an unresolved actual stop partial and spends no fare request', async () => {
		const db = api()
		const [completed] = await completeOperatorJourney({
			api: db,
			trip: trip({ arrivalStation: DESTINATION.name }),
			origin: ORIGIN,
			destination: DESTINATION,
			options: defaultFareOptions(),
			ownsDeutschlandTicket: false,
			resolver: resolver({ 'flix-berlin-hbf': null }),
		})

		expect(db.journeysAt).not.toHaveBeenCalled()
		expect(completed.departure).toBeNull()
		expect(completed.fare.kind).toBe('partial')
	})
})

describe('selectCompletedOperatorJourneys', () => {
	it('collapses a journey that is both cheapest and fastest to one result', () => {
		const base: CompletedOperatorJourney = {
			id: 'winner',
			operatorTrip: trip(),
			origin: ORIGIN,
			destination: DESTINATION,
			departureEndpoint: { kind: 'exact', stop: {
				providerId: 'flix', stopId: 'from', name: ORIGIN.name,
			}, station: ORIGIN },
			arrivalEndpoint: { kind: 'exact', stop: {
				providerId: 'flix', stopId: 'to', name: DESTINATION.name,
			}, station: DESTINATION },
			access: null,
			egress: null,
			departure: '2026-08-20T08:00:00.000Z',
			arrival: '2026-08-20T12:00:00.000Z',
			durationMs: 4 * 3600_000,
			changes: 0,
			fare: { kind: 'complete', operatorPrice: 20, connectorPrice: 0, total: 20 },
		}
		const dominated: CompletedOperatorJourney = {
			...base,
			id: 'dominated',
			durationMs: 5 * 3600_000,
			fare: { kind: 'complete', operatorPrice: 25, connectorPrice: 0, total: 25 },
		}
		expect(selectCompletedOperatorJourneys([dominated, base]).map(item => item.id))
			.toEqual(['winner'])
	})
})
