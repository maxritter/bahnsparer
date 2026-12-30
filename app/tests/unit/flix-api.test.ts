import { describe, expect, it } from 'vitest'
import { createFlixApi, flixProducts, flixShopLink } from '../../src/lib/flix-api.js'
import type { Transport } from '../../src/lib/types.js'

const dayFor = (body: string) => {
	const transport: Transport = async () => ({ status: 200, body })
	return createFlixApi({ transport, retries: 0 }).trainDay('city-a', 'city-b', '2026-09-08', { adults: 1 })
}

describe('flix search body', () => {
	it('fails the day when the body is null', async () => {
		await expect(dayFor('null')).rejects.toThrow(TypeError)
	})

	it('reads a bare JSON value as an empty day', async () => {
		await expect(dayFor('0')).resolves.toEqual({ trips: [], cheapest: null })
		await expect(dayFor('42')).resolves.toEqual({ trips: [], cheapest: null })
		await expect(dayFor('"error"')).resolves.toEqual({ trips: [], cheapest: null })
		await expect(dayFor('true')).resolves.toEqual({ trips: [], cheapest: null })
	})

	it('reads an object without fields as an empty day', async () => {
		await expect(dayFor('{}')).resolves.toEqual({ trips: [], cheapest: null })
	})

	it('reads an array as an empty day', async () => {
		await expect(dayFor('[]')).resolves.toEqual({ trips: [], cheapest: null })
	})
})

describe('flix itinerary legs', () => {
	const trainResult = {
		uid: 'train-19',
		status: 'available',
		departure: { date: '2026-09-08T10:00:00+02:00', station_id: 'st-a' },
		arrival: { date: '2026-09-08T14:00:00+02:00', station_id: 'st-b' },
		price: { total: 19, total_with_platform_fee: 20 },
		legs: [{ means_of_transport: 'train' }],
	}
	const searchWith = (legs: unknown, status = 'available') => JSON.stringify({
		trips: [{
			results: {
				malformed: { ...trainResult, uid: 'malformed', status, legs },
				valid: trainResult,
			},
		}],
	})

	it('skips an itinerary whose legs are a string and keeps the other trains', async () => {
		const day = await dayFor(searchWith('bus'))
		expect(day.trips.map(trip => trip.id)).toEqual(['train-19'])
		expect(day.cheapest).toBe(19)
	})

	it('skips null or empty legs', async () => {
		for (const legs of [null, '', []]) {
			const day = await dayFor(searchWith(legs))
			expect(day.trips.map(trip => trip.id)).toEqual(['train-19'])
			expect(day.cheapest).toBe(19)
		}
	})

	it('fails the day for non-iterable legs on an available itinerary', async () => {
		for (const legs of [5, true, { means_of_transport: 'train' }]) {
			await expect(dayFor(searchWith(legs))).rejects.toThrow(TypeError)
		}
	})

	it('skips non-iterable legs when the itinerary is not available', async () => {
		for (const legs of [5, true, { means_of_transport: 'train' }]) {
			const day = await dayFor(searchWith(legs, 'sold_out'))
			expect(day.cheapest).toBe(19)
		}
	})
})

describe('flix live metadata and family party encoding', () => {
	it('parses seats, bike slots, capacity, bikesAllowed, amenities, and seatIncluded cleanly', async () => {
		const body = JSON.stringify({
			platform_fee_in_price_required: true,
			stations: {
				'st-a': { id: 'st-a', name: 'Berlin Hbf', is_train: true },
				'st-b': { id: 'st-b', name: 'K\u00f6ln Hbf', is_train: true },
			},
			brands: {
				flx: { name: 'FlixTrain', type: 'core' },
				nx: { name: 'nationalexpress', type: 'partner' },
			},
			trips: [{
				results: {
					direct: {
						uid: 'direct-flx',
						status: 'available',
						departure: { date: '2027-01-14T07:29:00+01:00', station_id: 'st-a' },
						arrival: { date: '2027-01-14T13:40:00+01:00', station_id: 'st-b' },
						price: { total: 14.99, total_with_platform_fee: 16.38 },
						available: { seats: 540, bike_slots: 2 },
						remaining: { capacity: 'high' },
						restrictions: { bikes_allowed: true },
						legs: [{
							means_of_transport: 'train',
							brand_id: 'flx',
							is_marketplace: false,
							departure: { date: '2027-01-14T07:29:00+01:00', station_id: 'st-a' },
							arrival: { date: '2027-01-14T13:40:00+01:00', station_id: 'st-b' },
							amenities: ['WIFI', 'POWER_SOCKETS', 'WIFI'],
						}],
					},
					kombi: {
						uid: 'kombi-nx',
						status: 'available',
						departure: { date: '2027-01-14T09:00:00+01:00', station_id: 'st-a' },
						arrival: { date: '2027-01-14T15:30:00+01:00', station_id: 'st-b' },
						price: { total: 24.99, total_with_platform_fee: 26.38 },
						available: { seats: -1, bike_slots: 0 },
						remaining: { capacity: 'unknown-tier' },
						restrictions: { bikes_allowed: false },
						legs: [
							{ means_of_transport: 'train', brand_id: 'flx', is_marketplace: false, amenities: ['WIFI', 'POWER_SOCKETS'] },
							{ means_of_transport: 'train', brand_id: 'nx', is_marketplace: true, amenities: ['AIR_CONDITION', 'POWER_SOCKETS'] },
						],
					},
				},
			}],
		})
		const day = await dayFor(body)
		expect(day.trips).toHaveLength(2)
		expect(day.trips[0]).toMatchObject({
			id: 'direct-flx',
			price: 16.38,
			fare: 14.99,
			availableSeats: 540,
			availableBikeSlots: 2,
			capacity: 'high',
			bikesAllowed: true,
			amenities: ['WIFI', 'POWER_SOCKETS'],
			seatIncluded: true,
		})
		expect(day.trips[1]).toMatchObject({
			id: 'kombi-nx',
			availableBikeSlots: 0,
			bikesAllowed: false,
			amenities: ['WIFI', 'POWER_SOCKETS', 'AIR_CONDITION'],
		})
		expect(day.trips[1].availableSeats).toBeUndefined()
		expect(day.trips[1].capacity).toBeUndefined()
		expect(day.trips[1].seatIncluded).toBeUndefined()
	})

	it('encodes adult-only and adult+children parties for API products and shop links', () => {
		expect(decodeURIComponent(flixProducts({ adults: 1 }))).toBe('{"adult":1}')
		expect(decodeURIComponent(flixProducts({ adults: 1, children: 0 }))).toBe('{"adult":1}')
		expect(decodeURIComponent(flixProducts({ adults: 2, children: 1 }))).toBe('{"adult":2,"children":1}')

		const adultLink = new URL(flixShopLink({ from: 'c1', to: 'c2' }, '2027-01-14', { adults: 2 }))
		expect(adultLink.searchParams.get('adult')).toBe('2')
		expect(adultLink.searchParams.has('children')).toBe(false)

		const familyLink = new URL(flixShopLink({ from: 'c1', to: 'c2' }, '2027-01-14', { adults: 1, children: 2 }))
		expect(familyLink.searchParams.get('adult')).toBe('1')
		expect(familyLink.searchParams.get('children')).toBe('2')
	})
})
