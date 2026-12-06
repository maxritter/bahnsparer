import { describe, expect, it, vi } from 'vitest'
import { emptyFlixDay, scanFlixDays, summariseFlixDay } from '../../src/lib/flix-scan.js'
import type { FlixDaySummary } from '../../src/lib/flix-scan.js'
import type { FlixApi, FlixDay, FlixTrip } from '../../src/lib/flix-api.js'
import type { FlixCorridor } from '../../src/lib/flix-route.js'
import { makeFlixTrip } from '../support/factories.js'

const CORRIDOR: FlixCorridor = {
	from: { id: 'from-id', name: 'Berlin', lat: 52.52, lon: 13.4 },
	to: { id: 'to-id', name: 'Köln', lat: 50.94, lon: 6.96 },
}

const trip = (over: Partial<FlixTrip> = {}): FlixTrip => makeFlixTrip({
	departure: '2026-08-22T08:00:00+02:00',
	arrival: '2026-08-22T13:00:00+02:00',
	durationMs: 5 * 3600_000,
	price: 35,
	fare: 34,
	changes: 0,
	departureStation: 'Berlin Hbf',
	arrivalStation: 'Köln Hbf',
	operators: ['FlixTrain'],
	...over,
})

const apiWith = (byDay: Record<string, FlixTrip[]>): FlixApi => ({
	cities: vi.fn(),
	trainDay: vi.fn(async (_from, _to, isoDay): Promise<FlixDay> => {
		const trips = byDay[isoDay] ?? []
		let cheapest: number | null = null
		for (const item of trips) if (cheapest === null || item.price < cheapest) cheapest = item.price
		return { trips, cheapest }
	}),
})

describe('summariseFlixDay', () => {
	it('picks the cheapest trip of the day', () => {
		const summary = summariseFlixDay([trip({ price: 49 }), trip({ price: 22 }), trip({ price: 35 })])
		expect(summary.price).toBe(22)
	})

	it('breaks a price tie on the shorter journey', () => {
		const slow = trip({ price: 30, durationMs: 9 * 3600_000, departure: 'slow' })
		const quick = trip({ price: 30, durationMs: 5 * 3600_000, departure: 'quick' })
		expect(summariseFlixDay([slow, quick]).departure).toBe('quick')
		expect(summariseFlixDay([quick, slow]).departure).toBe('quick')
	})

	it('carries the operators through rather than assuming FlixTrain', () => {
		const summary = summariseFlixDay([trip({ price: 20, operators: ['FlixTrain', 'nationalexpress'] })])
		expect(summary.operators).toEqual(['FlixTrain', 'nationalexpress'])
	})

	it('reports an empty day as a checked day with no price, not as nothing', () => {
		const summary = summariseFlixDay([])
		expect(summary).toEqual(emptyFlixDay())
		expect(summary.price).toBeNull()
		expect(summary.operators).toEqual([])
	})
})

describe('scanFlixDays', () => {
	const days = ['2026-08-20', '2026-08-21', '2026-08-22']

	it('costs exactly one request per day', async () => {
		const api = apiWith({ '2026-08-20': [trip({ price: 20 })] })
		const result = await scanFlixDays(api, CORRIDOR, days, { party: { adults: 1 }, spacingMs: 0 })

		expect(api.trainDay).toHaveBeenCalledTimes(3)
		expect(result.requested).toBe(3)
		expect(Object.keys(result.days).sort()).toEqual(days)
	})

	it('spends nothing on a day already cached', async () => {
		const api = apiWith({ '2026-08-21': [trip({ price: 20 })], '2026-08-22': [trip({ price: 25 })] })
		const cached: Record<string, FlixDaySummary> = {
			'2026-08-20': { ...emptyFlixDay(), price: 11 },
		}
		const result = await scanFlixDays(api, CORRIDOR, days, { party: { adults: 1 }, spacingMs: 0, cached })

		expect(api.trainDay).toHaveBeenCalledTimes(2)
		expect(result.requested).toBe(2)
		expect(result.days['2026-08-20'].price).toBe(11)
	})

	it('costs nothing at all when every day is cached', async () => {
		const api = apiWith({})
		const cached = days.reduce<Record<string, FlixDaySummary>>(
			(all, isoDay) => ({ ...all, [isoDay]: { ...emptyFlixDay(), price: 9 } }), {})
		const result = await scanFlixDays(api, CORRIDOR, days, { party: { adults: 1 }, spacingMs: 0, cached })

		expect(api.trainDay).not.toHaveBeenCalled()
		expect(result.requested).toBe(0)
	})

	it('records a day Flix cannot serve as checked-and-empty, not as missing', async () => {
		const api = apiWith({ '2026-08-20': [trip({ price: 20 })] })
		const result = await scanFlixDays(api, CORRIDOR, days, { party: { adults: 1 }, spacingMs: 0 })

		// Present in the map, with a null price. A caller must be able to tell
		// this apart from a day the scan never reached.
		expect('2026-08-21' in result.days).toBe(true)
		expect(result.days['2026-08-21'].price).toBeNull()
	})

	it('leaves a failed day OUT rather than caching it as having no train', async () => {
		const api: FlixApi = {
			cities: vi.fn(),
			trainDay: vi.fn(async (_from, _to, isoDay): Promise<FlixDay> => {
				if (isoDay === '2026-08-21') throw new Error('network')
				return { trips: [trip({ price: 20 })], cheapest: 20 }
			}),
		}
		const result = await scanFlixDays(api, CORRIDOR, days, { party: { adults: 1 }, spacingMs: 0 })

		// "unknown" and "no train" are different answers, and writing the first
		// down as the second would cache a lie the UI then shows as fact.
		expect('2026-08-21' in result.days).toBe(false)
		expect(result.errors).toHaveLength(1)
		expect(result.requested).toBe(2)
	})

	it('reports each day as it resolves so a long scan can fill in', async () => {
		const api = apiWith({ '2026-08-20': [trip({ price: 20 })] })
		const seen: string[] = []
		await scanFlixDays(api, CORRIDOR, days, {
			party: { adults: 1 }, spacingMs: 0, onDay: isoDay => seen.push(isoDay),
		})

		expect(seen.sort()).toEqual(days)
	})

	it('passes the party through to every request', async () => {
		const api = apiWith({})
		await scanFlixDays(api, CORRIDOR, ['2026-08-20'], { party: { adults: 3 }, spacingMs: 0 })

		expect(api.trainDay).toHaveBeenCalledWith('from-id', 'to-id', '2026-08-20', { adults: 3 })
	})
})
