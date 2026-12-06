// Integration tests for the FlixTrain client against a RECORDED real response.
//
// The fixture in tests/fixtures/ was captured from global.api.flixbus.com on
// 2026-08-09 and trimmed to four itineraries of each shape the live API
// returned, so these tests fail if Flix changes a field name we depend on. The
// shapes matter more than the count: bus-only, train+bus, train-only,
// train+train and bus+train all appear, which is the situation the filter
// exists for.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createFlixApi, flixDate, flixProducts, flixShopLink } from '../../src/lib/flix-api.js'
import type { Transport, TransportRequest } from '../../src/lib/types.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = readFileSync(join(HERE, '..', 'fixtures', 'flix-search-berlin-koeln.json'), 'utf8')

/**
 * The three numbers the fixture was kept for.
 *
 * TRAIN_ONLY_MIN is the honest answer. UNFILTERED_MIN is what the same file
 * yields if the train filter is dropped - it is CHEAPER, so a broken filter
 * does not look broken, it looks like a better deal. WITHOUT_FEE is what
 * ignoring `platform_fee_in_price_required` yields, and the 0.99 EUR gap is
 * wider than some measured DB-vs-FlixTrain differences.
 */
const TRAIN_ONLY_MIN = 34.98
const UNFILTERED_MIN = 31.97
const TRAIN_ONLY_MIN_WITHOUT_FEE = 33.99

const stubTransport = (body: string, status = 200): { transport: Transport, calls: TransportRequest[] } => {
	const calls: TransportRequest[] = []
	const transport: Transport = async request => {
		calls.push(request)
		return { status, body }
	}
	return { transport, calls }
}

describe('flixDate', () => {
	it('converts an ISO day to the DD.MM.YYYY the API wants', () => {
		expect(flixDate('2026-09-08')).toBe('08.09.2026')
		expect(flixDate('2026-12-31')).toBe('31.12.2026')
	})
})

describe('flixProducts', () => {
	it('encodes the party as the JSON object the API expects', () => {
		expect(flixProducts({ adults: 1 })).toBe('%7B%22adult%22%3A1%7D')
		expect(decodeURIComponent(flixProducts({ adults: 3 }))).toBe('{"adult":3}')
	})
})

describe('flixShopLink', () => {
	it('opens the shop on the same search the price came from', () => {
		const link = flixShopLink({ from: 'city-a', to: 'city-b' }, '2026-08-22', { adults: 2 })

		// shop.flixbus.de, not shop.flixtrain.com - the latter does not resolve.
		expect(link.startsWith('https://shop.flixbus.de/search?')).toBe(true)
		expect(link).toContain('departureCity=city-a')
		expect(link).toContain('arrivalCity=city-b')
		expect(link).toContain('rideDate=22.08.2026')
		expect(link).toContain('adult=2')
	})
})

describe('flixShopLink with the chosen stops', () => {
	it('narrows the shop to that departure when the stops are known', () => {
		const link = flixShopLink({ from: 'city-a', to: 'city-b' }, '2026-08-16', { adults: 1 },
			{ from: 'stop-dep', to: 'stop-arr' })

		// Measured 2026-08-09 on Koeln -> Hamburg: without these the shop listed
		// 16 itineraries including coaches and departures from Messe/Deutz and
		// the airport; with them it listed the two Koeln Hbf trains and nothing
		// else. The parameter names come from the shop's own search bundle.
		expect(link).toContain('departureStop=stop-dep')
		expect(link).toContain('arrivalStop=stop-arr')
	})

	it('still opens the day when the provider has no stop to narrow to', () => {
		const link = flixShopLink({ from: 'city-a', to: 'city-b' }, '2026-08-16', { adults: 1 })
		expect(link).not.toContain('departureStop')

		// An empty id is not a stop, and sending one would narrow to nothing.
		const blank = flixShopLink({ from: 'city-a', to: 'city-b' }, '2026-08-16', { adults: 1 }, { from: '', to: '' })
		expect(blank).not.toContain('departureStop')
	})
})

describe('createFlixApi.trainDay', () => {
	it('keeps only itineraries that are trains end to end and bookable', async () => {
		const { transport } = stubTransport(FIXTURE)
		const api = createFlixApi({ transport })
		const day = await api.trainDay('from', 'to', '2026-08-22', { adults: 1 })

		// Eight of the fixture's eighteen itineraries are bookable trains; the
		// other ten involve a coach on at least one leg.
		expect(day.trips.length).toBe(8)
	})

	it('reports the cheapest TRAIN fare, not the cheapest itinerary of any kind', async () => {
		const { transport } = stubTransport(FIXTURE)
		const api = createFlixApi({ transport })
		const day = await api.trainDay('from', 'to', '2026-08-22', { adults: 1 })

		expect(day.cheapest).toBe(TRAIN_ONLY_MIN)
		// Admitting a bus leg would produce this instead - cheaper, and wrong.
		expect(day.cheapest).not.toBe(UNFILTERED_MIN)
	})

	it('quotes the fee-inclusive total when Flix requires the fee in the price', async () => {
		const { transport } = stubTransport(FIXTURE)
		const api = createFlixApi({ transport })
		const day = await api.trainDay('from', 'to', '2026-08-22', { adults: 1 })

		expect(day.cheapest).toBe(TRAIN_ONLY_MIN)
		expect(day.cheapest).not.toBe(TRAIN_ONLY_MIN_WITHOUT_FEE)
		const cheapest = day.trips.reduce((a, b) => (a.price <= b.price ? a : b))
		expect(cheapest.fare).toBe(TRAIN_ONLY_MIN_WITHOUT_FEE)
	})

	it('quotes the bare fare when Flix does not require the fee in the price', async () => {
		const raw = JSON.parse(FIXTURE) as Record<string, unknown>
		raw.platform_fee_in_price_required = false
		const { transport } = stubTransport(JSON.stringify(raw))
		const api = createFlixApi({ transport })
		const day = await api.trainDay('from', 'to', '2026-08-22', { adults: 1 })

		expect(day.cheapest).toBe(TRAIN_ONLY_MIN_WITHOUT_FEE)
	})

	it('costs exactly one request for a whole day', async () => {
		const { transport, calls } = stubTransport(FIXTURE)
		const api = createFlixApi({ transport })
		await api.trainDay('city-a', 'city-b', '2026-08-22', { adults: 2 })

		expect(calls.length).toBe(1)
		expect(calls[0].method).toBe('GET')
		expect(calls[0].url).toContain('from_city_id=city-a')
		expect(calls[0].url).toContain('to_city_id=city-b')
		expect(calls[0].url).toContain('departure_date=22.08.2026')
		expect(calls[0].url).toContain(flixProducts({ adults: 2 }))
	})

	it('carries the stop ids the shop link needs, not just their names', async () => {
		const { transport } = stubTransport(FIXTURE)
		const api = createFlixApi({ transport })
		const day = await api.trainDay('from', 'to', '2026-08-22', { adults: 1 })

		expect(day.trips.every(trip => trip.departureStopId.length > 0)).toBe(true)
		expect(day.trips.every(trip => trip.arrivalStopId.length > 0)).toBe(true)
	})

	it('names the real departure station, which is coarser than the city', async () => {
		const { transport } = stubTransport(FIXTURE)
		const api = createFlixApi({ transport })
		const day = await api.trainDay('from', 'to', '2026-08-22', { adults: 1 })

		// A Flix "city" covers several stations, so the traveller has to be told
		// which one the train actually leaves from.
		expect(day.trips.every(trip => trip.departureStation.length > 0)).toBe(true)
	})

	it('names the brands actually carrying each itinerary, not FlixTrain by default', async () => {
		const { transport } = stubTransport(FIXTURE)
		const api = createFlixApi({ transport })
		const day = await api.trainDay('from', 'to', '2026-08-22', { adults: 1 })

		// Measured in the fixture: four itineraries are FlixTrain alone and four
		// carry a nationalexpress leg. A surface that hardcodes "FlixTrain"
		// would name the wrong operator on half of them.
		const pure = day.trips.filter(trip => trip.operators.join() === 'FlixTrain')
		const partnered = day.trips.filter(trip => trip.operators.includes('nationalexpress'))
		expect(pure.length).toBe(4)
		expect(partnered.length).toBe(4)
		expect(day.trips.every(trip => trip.operators.length > 0)).toBe(true)
	})

	it('gives every itinerary a distinct id, even at identical time and price', async () => {
		const { transport } = stubTransport(FIXTURE)
		const api = createFlixApi({ transport })
		const day = await api.trainDay('from', 'to', '2026-08-22', { adults: 1 })

		// Observed live: two itineraries left the same minute at the same fare by
		// different routings. A key built from departure+price collided, and
		// React then dropped a row and mixed up which one was selected.
		const ids = day.trips.map(trip => trip.id)
		expect(new Set(ids).size).toBe(ids.length)
		expect(ids.every(id => id.length > 0)).toBe(true)
	})

	it('returns an empty day rather than throwing when there is no service', async () => {
		const { transport } = stubTransport(JSON.stringify({ trips: [], stations: {} }))
		const api = createFlixApi({ transport })
		const day = await api.trainDay('from', 'to', '2026-08-22', { adults: 1 })

		expect(day.trips).toEqual([])
		expect(day.cheapest).toBeNull()
	})

	it('raises RateLimitError on 429 so runPool can back off', async () => {
		const { transport } = stubTransport('rate limited', 429)
		const api = createFlixApi({ transport, retries: 0 })

		await expect(api.trainDay('from', 'to', '2026-08-22', { adults: 1 }))
			.rejects.toThrow(/rate limited/i)
	})
})

describe('createFlixApi.cities', () => {
	it('carries through whether FlixTrain serves the city at all', async () => {
		const body = JSON.stringify([
			{ id: 'berlin', name: 'Berlin', has_train_station: true },
			{ id: 'muenchen', name: 'Muenchen', has_train_station: false },
		])
		const { transport } = stubTransport(body)
		const api = createFlixApi({ transport })
		const cities = await api.cities('Ber')

		expect(cities).toEqual([
			{ id: 'berlin', name: 'Berlin', hasTrainStation: true },
			{ id: 'muenchen', name: 'Muenchen', hasTrainStation: false },
		])
	})
})
