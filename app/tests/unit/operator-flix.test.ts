// The provider adapter, over the SAME recorded Flix response the client tests
// use. This is the layer the traveller actually sees: what a Flix trip becomes
// in the connection list, and where the booking link sends them. A mistake here
// shows a price the Flix shop then disagrees with, which is the one thing a
// cross-operator comparison may never do.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createFlixProvider, FLIX_ID, type FlixOperatorTrip } from '../../src/lib/operator-flix.js'
import { createFlixApi } from '../../src/lib/flix-api.js'
import { defaultFareOptions, type Station, type Transport } from '../../src/lib/types.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = readFileSync(join(HERE, '..', 'fixtures', 'flix-search-berlin-koeln.json'), 'utf8')

/**
 * The fee-inclusive cheapest TRAIN in the fixture, which is what Flix's own
 * shop charges. Same number the client tests pin, restated here because this is
 * the layer that hands it to the comparison.
 */
const CHEAPEST_TRAIN = 34.98

/** Real DB station shapes: the corridor is resolved from coordinates. */
const BERLIN: Station = {
	id: 'A=1@O=Berlin Hbf@L=8011160@', extId: '8011160', name: 'Berlin Hbf',
	lat: 52.525589, lon: 13.369549,
}
const KOELN: Station = {
	id: 'A=1@O=Köln Hbf@L=8000207@', extId: '8000207', name: 'Köln Hbf',
	lat: 50.943029, lon: 6.958730,
}
/** Not on FlixTrain, and the header of `flix-route.ts` says so explicitly. */
const MUENCHEN: Station = {
	id: 'A=1@O=München Hbf@L=8000261@', extId: '8000261', name: 'München Hbf',
	lat: 48.140229, lon: 11.558339,
}

const transportOf = (body: string): { transport: Transport, urls: string[] } => {
	const urls: string[] = []
	return {
		urls,
		transport: async request => {
			urls.push(request.url)
			return { status: 200, body }
		},
	}
}

const providerOf = (body = FIXTURE) => {
	const { transport, urls } = transportOf(body)
	return { provider: createFlixProvider(transport, createFlixApi({ transport, retries: 0 })), urls }
}

const routeOf = (origin = BERLIN, destination = KOELN) => {
	const { provider, urls } = providerOf()
	const route = provider.serves(origin, destination)
	return { provider, urls, route }
}

describe('which journeys Flix is asked about at all', () => {
	it('serves a corridor FlixTrain runs', () => {
		const { route } = routeOf()
		expect(route?.providerId).toBe(FLIX_ID)
	})

	/*
	 * The gate that keeps the feature affordable: a route FlixTrain does not run
	 * must cost no request to rule out.
	 */
	it('refuses a route FlixTrain does not run, without a request', async () => {
		const { provider, urls } = providerOf()
		expect(provider.serves(BERLIN, MUENCHEN)).toBeNull()
		expect(urls).toEqual([])
	})

	it('refuses both ends inside one city', () => {
		const { provider } = providerOf()
		expect(provider.serves(BERLIN, { ...BERLIN, name: 'Berlin Ostbahnhof' })).toBeNull()
	})

	/*
	 * A foreign route object must never be priced as if it were ours: `day` and
	 * `bookingLink` both re-check, because the registry hands routes around.
	 */
	it('prices nothing for a route belonging to another provider', async () => {
		const { provider, urls } = providerOf()
		const trips = await provider.day({ providerId: 'other' }, '2026-08-22', defaultFareOptions())
		expect(trips).toEqual([])
		expect(urls).toEqual([])
		expect(provider.bookingLink({ providerId: 'other' }, '2026-08-22', defaultFareOptions()).href).toBe('')
	})
})

describe('parties Flix cannot be asked about', () => {
	it('blocks a first-class search, which Flix does not sell here', () => {
		const { provider } = providerOf()
		expect(provider.blocks({ ...defaultFareOptions(), firstClass: true })).toBe('first-class')
	})

	/*
	 * Flix's `products` returns ZERO results for an unrecognised passenger key
	 * rather than ignoring it, so any unverified/ambiguous party is refused
	 * instead of quietly priced as adults.
	 */
	it('blocks unverified or unaccompanied passenger combinations', () => {
		const { provider } = providerOf()
		for (const travellers of [
			[{ type: 'SENIOR' as const, bahncard: null, deutschlandTicket: false }],
			[{ type: 'JUGENDLICHER' as const, bahncard: null, deutschlandTicket: false }],
			[{ type: 'KIND' as const, bahncard: null, deutschlandTicket: false }],
			[{ type: 'KLEINKIND' as const, bahncard: null, deutschlandTicket: false }],
			[{ type: 'HUND' as const, bahncard: null, deutschlandTicket: false }],
			[
				{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: false },
				{ type: 'JUGENDLICHER' as const, bahncard: null, deutschlandTicket: false },
			],
			[
				{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: false },
				{ type: 'SENIOR' as const, bahncard: null, deutschlandTicket: false },
			],
			[
				{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: false },
				{ type: 'HUND' as const, bahncard: null, deutschlandTicket: false },
			],
			[
				{ type: 'KIND' as const, bahncard: null, deutschlandTicket: false },
				{ type: 'KLEINKIND' as const, bahncard: null, deutschlandTicket: false },
			],
			[],
		]) {
			expect(provider.blocks({
				...defaultFareOptions(),
				travellers,
			})).toBe('party')
		}
	})

	it('allows adults with accompanied children (0-14: KIND and KLEINKIND) and sends exact Flix products', async () => {
		const { provider, urls, route } = routeOf()
		const family = {
			...defaultFareOptions(),
			travellers: [
				{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: false },
				{ type: 'KIND' as const, bahncard: null, deutschlandTicket: false },
				{ type: 'KLEINKIND' as const, bahncard: null, deutschlandTicket: false },
			],
		}
		expect(provider.blocks(family)).toBeNull()
		const trips = await provider.day(route!, '2026-08-22', family)
		expect(trips.length).toBeGreaterThan(0)
		expect(urls).toHaveLength(1)
		expect(decodeURIComponent(urls[0])).toContain('products={"adult":1,"children":2}')

		const url = new URL(provider.bookingLink(route!, '2026-08-22', family, trips[0]).href)
		expect(url.searchParams.get('adult')).toBe('1')
		expect(url.searchParams.get('children')).toBe('2')
	})

	it('does not block an ordinary adult party, BahnCard or not', () => {
		const { provider } = providerOf()
		expect(provider.blocks(defaultFareOptions())).toBeNull()
		expect(provider.blocks({
			...defaultFareOptions(),
			travellers: [{ type: 'ERWACHSENER', bahncard: 'BC25_2', deutschlandTicket: false }],
		})).toBeNull()
	})

	it('spends no request for a blocked party', async () => {
		const { provider, urls, route } = routeOf()
		const trips = await provider.day(route!, '2026-08-22', { ...defaultFareOptions(), firstClass: true })
		expect(trips).toEqual([])
		expect(urls).toEqual([])
	})
})

describe('what a Flix trip becomes in the list', () => {
	it('carries the fee-inclusive price the Flix shop charges', async () => {
		const { provider, route } = routeOf()
		const trips = await provider.day(route!, '2026-08-22', defaultFareOptions())

		expect(trips.length).toBeGreaterThan(0)
		const cheapest = Math.min(...trips.map(trip => trip.price))
		expect(cheapest).toBe(CHEAPEST_TRAIN)
		for (const trip of trips) expect(trip.price).toBeGreaterThan(0)
	})

	/*
	 * Half the trains on this corridor are not FlixTrain, so the row names the
	 * brand actually running it. The fallback exists for a response that carries
	 * no brand at all, and must never overwrite a real one.
	 */
	it('names the brand actually running each train', async () => {
		const { provider, route } = routeOf()
		const trips = await provider.day(route!, '2026-08-22', defaultFareOptions())

		for (const trip of trips) {
			expect(trip.operator.length).toBeGreaterThan(0)
			expect(trip.providerId).toBe(FLIX_ID)
		}
	})

	it('falls back to FlixTrain only when the response names no brand', async () => {
		const stripped = JSON.parse(FIXTURE) as { brands?: unknown }
		stripped.brands = {}
		const { route } = routeOf()
		const bare = createFlixProvider(
			transportOf(JSON.stringify(stripped)).transport,
			createFlixApi({ transport: transportOf(JSON.stringify(stripped)).transport, retries: 0 }),
		)
		const trips = await bare.day(route!, '2026-08-22', defaultFareOptions())
		expect(trips.length).toBeGreaterThan(0)
		for (const trip of trips) expect(trip.operator).toBe('FlixTrain')
	})

	it('keeps the stop ids the booking link needs', async () => {
		const { provider, route } = routeOf()
		const trips = await provider.day(route!, '2026-08-22', defaultFareOptions())

		for (const trip of trips) {
			expect(trip.departureStopId).not.toBe('')
			expect(trip.arrivalStopId).not.toBe('')
			expect(trip.departureStation).not.toBe('')
			expect(trip.arrivalStation).not.toBe('')
		}
	})

	it('marks only verified own-brand direct trains for the DB join', async () => {
		const { provider, route } = routeOf()
		const trips = await provider.day(route!, '2026-08-22', defaultFareOptions()) as FlixOperatorTrip[]
		const ownDirect = trips.filter(trip => trip.changes === 0 && trip.operator === 'FlixTrain')
		const other = trips.filter(trip => trip.changes > 0 || trip.operator !== 'FlixTrain')
		expect(ownDirect.length).toBeGreaterThan(0)
		expect(other.length).toBeGreaterThan(0)
		for (const trip of ownDirect) {
			expect(trip.flixTrain).toEqual({ trainNumber: null })
			expect(trip.seatIncluded).toBe(true)
			expect(trip.availableSeats).toBeGreaterThan(0)
			expect(trip.availableBikeSlots).toBe(0)
			expect(trip.capacity).toBe('high')
			expect(trip.bikesAllowed).toBe(true)
			expect(trip.amenities).toEqual(['WIFI', 'POWER_SOCKETS'])
		}
		for (const trip of other) {
			expect(trip.flixTrain).toBeUndefined()
			expect(trip.seatIncluded).toBeUndefined()
			expect(trip.amenities).toEqual(['WIFI', 'POWER_SOCKETS', 'AIR_CONDITION'])
		}
	})

	it('asks Flix about the day it was given', async () => {
		const { provider, urls, route } = routeOf()
		await provider.day(route!, '2026-08-22', defaultFareOptions())
		expect(urls).toHaveLength(1)
		// Flix takes dd.mm.yyyy, and the wrong order silently prices another day.
		expect(urls[0]).toContain('departure_date=22.08.2026')
	})
})

describe('where the booking link sends the traveller', () => {
	it('opens the chosen train, not just the day', async () => {
		const { provider, route } = routeOf()
		const trips = await provider.day(route!, '2026-08-22', defaultFareOptions())
		const url = new URL(provider.bookingLink(route!, '2026-08-22', defaultFareOptions(), trips[0]).href)

		expect(url.origin + url.pathname).toBe('https://shop.flixbus.de/search')
		expect(url.searchParams.get('rideDate')).toBe('22.08.2026')
		expect(url.searchParams.get('adult')).toBe('1')
		expect(url.searchParams.get('departureStop')).toBe(trips[0].departureStopId)
		expect(url.searchParams.get('arrivalStop')).toBe(trips[0].arrivalStopId)
	})

	it('still opens the day when no train was chosen', () => {
		const { provider, route } = routeOf()
		const url = new URL(provider.bookingLink(route!, '2026-08-22', defaultFareOptions()).href)

		expect(url.searchParams.get('departureCity')).toBeTruthy()
		expect(url.searchParams.get('arrivalCity')).toBeTruthy()
		expect(url.searchParams.has('departureStop')).toBe(false)
	})

	it('carries the party size through to the shop', () => {
		const { provider, route } = routeOf()
		const two = {
			...defaultFareOptions(),
			travellers: [
				{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: false },
				{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: false },
			],
		}
		const url = new URL(provider.bookingLink(route!, '2026-08-22', two).href)
		expect(url.searchParams.get('adult')).toBe('2')
	})
})
