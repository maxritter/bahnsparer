import { describe, expect, it } from 'vitest'
import { createFlixApi } from '../../src/lib/flix-api.js'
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
