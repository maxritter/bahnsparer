import { describe, expect, it } from 'vitest'
import {
	appendObservation, latestObservation, windowLowSeries, watchConnection,
	MAX_OBSERVATION_POINTS, MAX_POINTS_PER_DAY,
} from '../../src/lib/watch-history.js'
import type { DayBest } from '../../src/lib/filters.js'
import type { DayObservation, WatchConnection } from '../../src/lib/types.js'

const conn = (over: Partial<WatchConnection> = {}): WatchConnection => ({
	departure: '2026-09-01T06:00:00Z',
	arrival: '2026-09-01T10:00:00Z',
	durationMs: 4 * 3600_000,
	changes: 0,
	lines: ['ICE 1'],
	occupancy: null,
	disruption: null,
	...over,
})

const point = (at: number, price: number, connection: WatchConnection | null = conn()): DayObservation =>
	({ at, price, connection })

const DAY = '2026-09-01'

describe('appendObservation', () => {
	it('records the first observation of a day', () => {
		const next = appendObservation({}, DAY, point(1, 50))
		expect(next[DAY]).toHaveLength(1)
		expect(next[DAY][0].price).toBe(50)
	})

	// A step series is lossless: "still 50" is already stated by the point that
	// said 50. One point per run per day would be 576 points a day per watch.
	it('appends no second point when the price has not moved', () => {
		const first = appendObservation({}, DAY, point(1, 50))
		const second = appendObservation(first, DAY, point(2, 50))
		expect(second[DAY]).toHaveLength(1)
		expect(second[DAY][0].at).toBe(1)
	})

	// The latest point of a day is what the results table renders and books
	// from, so an unchanged price still adopts the connection just found.
	it('refreshes the connection behind an unchanged price without adding a point', () => {
		const first = appendObservation({}, DAY, point(1, 50, null))
		const second = appendObservation(first, DAY, point(2, 50, conn({ lines: ['ICE 599'] })))
		expect(second[DAY]).toHaveLength(1)
		expect(second[DAY][0].connection?.lines).toEqual(['ICE 599'])
		// The step still starts where the price first appeared.
		expect(second[DAY][0].at).toBe(1)
	})

	it('replaces provider provenance when DB later returns the same price', () => {
		const provider = appendObservation({}, DAY, {
			...point(1, 50),
			provider: { id: 'mav', name: 'M\u00c1V' },
		})
		const db = appendObservation(provider, DAY, point(2, 50, conn({ lines: ['ICE 599'] })))

		expect(db[DAY]).toHaveLength(1)
		expect(db[DAY][0].provider).toBeUndefined()
		expect(db[DAY][0].connection?.lines).toEqual(['ICE 599'])
	})

	it('appends a point when the price moves, carrying its connection', () => {
		const first = appendObservation({}, DAY, point(1, 50))
		const second = appendObservation(first, DAY, point(2, 39.9, conn({ lines: ['ICE 599'], changes: 1 })))
		expect(second[DAY]).toHaveLength(2)
		expect(second[DAY][1].price).toBe(39.9)
		expect(second[DAY][1].connection).toEqual(conn({ lines: ['ICE 599'], changes: 1 }))
	})

	it('appends a point when the price moves back up', () => {
		let store: Record<string, DayObservation[]> = {}
		for (const [at, price] of [[1, 50], [2, 40], [3, 50]] as const) {
			store = appendObservation(store, DAY, point(at, price))
		}
		expect(store[DAY].map(observation => observation.price)).toEqual([50, 40, 50])
	})

	it('keeps days apart', () => {
		const first = appendObservation({}, DAY, point(1, 50))
		const second = appendObservation(first, '2026-09-02', point(2, 50))
		expect(Object.keys(second).sort()).toEqual([DAY, '2026-09-02'])
	})

	it('drops the oldest point of a day past the per-day cap and keeps the newest', () => {
		let store: Record<string, DayObservation[]> = {}
		for (let index = 0; index < MAX_POINTS_PER_DAY + 3; index++) {
			store = appendObservation(store, DAY, point(index, 100 + index))
		}
		expect(store[DAY]).toHaveLength(MAX_POINTS_PER_DAY)
		// The three oldest are gone, the newest is still there.
		expect(store[DAY][0].price).toBe(103)
		expect(store[DAY].at(-1)?.price).toBe(100 + MAX_POINTS_PER_DAY + 2)
	})

	it('trims a watch back to the global cap', () => {
		const days = Array.from({ length: 20 }, (_, index) => `2026-09-${String(index + 1).padStart(2, '0')}`)
		let store: Record<string, DayObservation[]> = {}
		for (let index = 0; index < MAX_POINTS_PER_DAY; index++) {
			for (const [offset, isoDay] of days.entries()) {
				store = appendObservation(store, isoDay, point(index * 100 + offset, 1 + index))
			}
		}
		// 20 days x 24 points = 480 without a global ceiling.
		const total = Object.values(store).reduce((sum, points) => sum + points.length, 0)
		expect(total).toBe(MAX_OBSERVATION_POINTS)
	})

	it('never drops a day\'s newest point to stay under the global cap', () => {
		// The quiet day is the case that matters: its only point is the OLDEST in
		// the whole watch, so "drop the globally oldest" eats the very fare the
		// results table shows for it. A watch loses days to the rotating cursor
		// exactly this way.
		const quiet = '2026-08-30'
		let store = appendObservation({}, quiet, point(0, 19.9))

		const busy = Array.from({ length: 20 }, (_, index) => `2026-09-${String(index + 1).padStart(2, '0')}`)
		for (let index = 0; index < MAX_POINTS_PER_DAY; index++) {
			for (const [offset, isoDay] of busy.entries()) {
				store = appendObservation(store, isoDay, point(100 + index * 100 + offset, 1 + index))
			}
		}

		expect(store[quiet], 'the quiet day lost its only observation').toHaveLength(1)
		expect(store[quiet][0].price).toBe(19.9)
		const total = Object.values(store).reduce((sum, points) => sum + points.length, 0)
		expect(total).toBe(MAX_OBSERVATION_POINTS)
	})
})

describe('latestObservation', () => {
	it('returns the newest point of a day', () => {
		const store = appendObservation(appendObservation({}, DAY, point(1, 50)), DAY, point(2, 40))
		expect(latestObservation(store, DAY)?.price).toBe(40)
	})

	it('returns null for a day never observed, and for a watch with no store at all', () => {
		expect(latestObservation({}, DAY)).toBeNull()
		expect(latestObservation(undefined, DAY)).toBeNull()
	})
})

/**
 * The line the Merkliste draws, and the point a traveller taps.
 *
 * The window low at any instant is the cheapest of the days' MOST RECENT
 * observations, which is not the same as the cheapest observation ever made -
 * a day that has since gone up must stop owning the low.
 */
describe('windowLowSeries', () => {
	const A = '2026-09-01'
	const B = '2026-09-02'

	it('steps down when a second day undercuts the first, and names that day', () => {
		const store: Record<string, DayObservation[]> = {
			[A]: [point(1, 50), point(3, 60)],
			[B]: [point(2, 40)],
		}
		expect(windowLowSeries(store, [A, B])).toEqual([
			{ at: 1, price: 50, isoDay: A, connection: conn() },
			{ at: 2, price: 40, isoDay: B, connection: conn() },
		])
	})

	it('hands the low back when the day that owned it rises above the other', () => {
		const store: Record<string, DayObservation[]> = {
			[A]: [point(1, 50), point(3, 60)],
			[B]: [point(2, 40), point(4, 70)],
		}
		expect(windowLowSeries(store, [A, B]).map(entry => [entry.at, entry.price, entry.isoDay])).toEqual([
			[1, 50, A],
			[2, 40, B],
			[4, 60, A],
		])
	})

	it('emits nothing while the low merely holds', () => {
		const store: Record<string, DayObservation[]> = {
			[A]: [point(1, 50)],
			[B]: [point(2, 80), point(3, 90)],
		}
		expect(windowLowSeries(store, [A, B])).toHaveLength(1)
	})

	it('ignores days the watch no longer covers', () => {
		const store: Record<string, DayObservation[]> = {
			[A]: [point(1, 50)],
			'2026-08-01': [point(2, 5)],
		}
		expect(windowLowSeries(store, [A]).map(entry => entry.price)).toEqual([50])
	})

	it('carries the connection behind the point, which is what a tap opens', () => {
		const store: Record<string, DayObservation[]> = {
			[A]: [point(1, 50, conn({ lines: ['ICE 599'] }))],
		}
		expect(windowLowSeries(store, [A])[0].connection?.lines).toEqual(['ICE 599'])
	})

	it('is empty for a watch that has never been checked', () => {
		expect(windowLowSeries(undefined, [A])).toEqual([])
		expect(windowLowSeries({}, [A])).toEqual([])
	})
})

describe('watchConnection', () => {
	const best = (over: Partial<DayBest> = {}): DayBest => ({
		price: 39.9,
		durationMs: 4 * 3600_000,
		changes: 1,
		partial: false,
		occupancy: 2,
		disruption: null,
		connection: {
			departure: '2026-09-01T06:00:00Z',
			arrival: '2026-09-01T10:00:00Z',
			durationMs: 4 * 3600_000,
			changes: 1,
			price: 39.9,
			legs: [
				{ line: 'ICE 599', product: 'ICE' },
				{ line: 'Fussweg', product: 'WALK' },
				{ line: 'RE 1', product: 'REGIONAL' },
			],
			stopovers: [],
			occupancy: null,
			notices: [],
			hasPartialPrice: false,
			cancelled: false,
		},
		...over,
	} as DayBest)

	it('drops walking legs from the line list', () => {
		expect(watchConnection(best())?.lines).toEqual(['ICE 599', 'RE 1'])
	})

	it('carries the times, duration and changes the table renders', () => {
		const stored = watchConnection(best())
		expect(stored?.departure).toBe('2026-09-01T06:00:00Z')
		expect(stored?.arrival).toBe('2026-09-01T10:00:00Z')
		expect(stored?.durationMs).toBe(4 * 3600_000)
		expect(stored?.changes).toBe(1)
	})

	// 0 is DB's own "no forecast". Two absence values in one field is how a
	// missing forecast ends up rendered as a level nobody measured.
	it('stores an unknown occupancy as null rather than as level 0', () => {
		expect(watchConnection(best({ occupancy: 0 }))?.occupancy).toBeNull()
		expect(watchConnection(best({ occupancy: 3 }))?.occupancy).toBe(3)
	})

	it('is null when the day was answered from an interval headline', () => {
		expect(watchConnection(best({ connection: null }))).toBeNull()
	})
})
