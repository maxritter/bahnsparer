import { describe, expect, it } from 'vitest'
import {
	MAX_CACHED_ROUTES, MAX_RECENT_ROUTES,
	cacheKey, pruneCache, readCache, rememberRoute, removeRecentRoutes, restoreRecentRoutes, toCachedDay,
	togglePinned, toggleRouteFavorite, writeCache,
} from '../../src/lib/history.js'
import { defaultFareOptions, type Station } from '../../src/lib/types.js'

const station = (name: string): Station => ({ id: `A=1@O=${name}@`, extId: name, name })

const MUC = station('Muenchen Hbf')
const BER = station('Berlin Hbf')

describe('recent-route deletion and undo', () => {
	it('removes only unpinned routes and retains pinned route metadata', () => {
		let routes = rememberRoute([], MUC, BER, 1, { lastCheapest: 29.9, lastSearch: { outbound: { kind: 'day', day: '2026-12-01' }, inbound: null } })
		routes = togglePinned(routes, routes[0].id)
		routes = rememberRoute(routes, BER, MUC, 2)
		const pinned = routes.find(route => route.pinned)!
		expect(removeRecentRoutes(routes, routes.map(route => route.id))).toEqual([pinned])
		expect(pinned.lastCheapest).toBe(29.9)
		expect(pinned.lastSearch?.outbound).toEqual({ kind: 'day', day: '2026-12-01' })
		expect(routes).toHaveLength(2)
	})

	it('undo preserves a route searched or pinned again after the deletion', () => {
		const removed = rememberRoute([], MUC, BER, 1, { lastCheapest: 29.9 })
		const current = togglePinned(rememberRoute([], MUC, BER, 5, { lastCheapest: 19.9 }), removed[0].id)
		expect(restoreRecentRoutes(current, removed)).toEqual(current)
	})

	it('undo retains newer searches and the recent-route limit', () => {
		const removed = rememberRoute([], MUC, BER, 1)
		let current: ReturnType<typeof rememberRoute> = []
		for (let i = 0; i < MAX_RECENT_ROUTES; i++) current = rememberRoute(current, station(`Neu ${i}`), BER, 10 + i)
		expect(restoreRecentRoutes(current, removed)).toEqual(current)
	})
})

describe('rememberRoute', () => {
	it('moves a repeated route back to the front without duplicating it', () => {
		let routes = rememberRoute([], MUC, BER, 1)
		routes = rememberRoute(routes, BER, MUC, 2)
		routes = rememberRoute(routes, MUC, BER, 3)
		expect(routes).toHaveLength(2)
		expect(routes[0].origin.name).toBe('Muenchen Hbf')
	})

	it('evicts the oldest unpinned route but never a pinned one', () => {
		let routes: ReturnType<typeof rememberRoute> = []
		routes = rememberRoute(routes, MUC, BER, 1)
		routes = togglePinned(routes, routes[0].id)

		for (let i = 0; i < MAX_RECENT_ROUTES + 5; i++) {
			routes = rememberRoute(routes, station(`Ort ${i}`), station('Ziel'), 100 + i)
		}

		expect(routes.filter(route => !route.pinned)).toHaveLength(MAX_RECENT_ROUTES)
		expect(routes.some(route => route.pinned && route.origin.name === 'Muenchen Hbf')).toBe(true)
		expect(routes[0].pinned).toBe(true)
	})

	it('keeps the last known cheapest fare when a later search does not report one', () => {
		let routes = rememberRoute([], MUC, BER, 1, { lastCheapest: 29.9 })
		routes = rememberRoute(routes, MUC, BER, 2)
		expect(routes[0].lastCheapest).toBe(29.9)
	})

	it('keeps the last searched travel dates with the route', () => {
		const lastSearch = {
			outbound: { kind: 'day' as const, day: '2026-09-10' },
			inbound: { kind: 'day' as const, day: '2026-09-15' },
		}
		let routes = rememberRoute([], MUC, BER, 1, { lastCheapest: 29.9, lastSearch })
		expect(routes[0].lastSearch).toEqual(lastSearch)

		// A caller without date context must not erase a date a newer app saved.
		routes = rememberRoute(routes, MUC, BER, 2)
		expect(routes[0].lastSearch).toEqual(lastSearch)
	})
})

describe('toggleRouteFavorite', () => {
	it('creates a favourite directly when the entered route has not been searched yet and removes it cleanly when unpinned', () => {
		const routes = toggleRouteFavorite([], MUC, BER, 42)
		expect(routes).toHaveLength(1)
		expect(routes[0]).toMatchObject({
			origin: MUC,
			destination: BER,
			lastUsedAt: 42,
			pinned: true,
			savedOnly: true,
		})
		expect(togglePinned(routes, routes[0].id)).toEqual([])
	})

	it('pins and unpins an existing recent route while preserving its fare and dates', () => {
		const lastSearch = {
			outbound: { kind: 'day' as const, day: '2026-09-10' },
			inbound: null,
		}
		const initial = rememberRoute([], MUC, BER, 10, { lastCheapest: 29.9, lastSearch })
		const pinned = toggleRouteFavorite(initial, MUC, BER, 20)
		expect(pinned).toHaveLength(1)
		expect(pinned[0].pinned).toBe(true)
		expect(pinned[0].lastCheapest).toBe(29.9)
		expect(pinned[0].lastSearch).toEqual(lastSearch)

		const unpinned = toggleRouteFavorite(pinned, MUC, BER, 30)
		expect(unpinned[0].pinned).toBe(false)
		expect(unpinned[0].lastCheapest).toBe(29.9)
	})
})

describe('cacheKey', () => {
	const base = defaultFareOptions()

	it('separates searches whose answers genuinely differ', () => {
		const key = cacheKey('a', 'b', base)
		expect(cacheKey('a', 'b', { ...base, firstClass: true })).not.toBe(key)
		expect(cacheKey('a', 'b', { ...base, bikeCarriage: true })).not.toBe(key)
		expect(cacheKey('a', 'b', { ...base, deutschlandTicketOnly: true })).not.toBe(key)
		expect(cacheKey('a', 'b', { ...base, maxTransfers: 0 })).not.toBe(key)
		expect(cacheKey('a', 'b', { ...base, minTransferMinutes: 30 })).not.toBe(key)
		expect(cacheKey('a', 'b', { ...base, products: ['ICE'] })).not.toBe(key)
		expect(cacheKey('a', 'b', {
			...base,
			travellers: [{ type: 'ERWACHSENER', bahncard: 'BC50_2' }],
		})).not.toBe(key)
		expect(cacheKey('a', 'b', {
			...base,
			via: [{ id: 'x', name: 'Leipzig', dwellMinutes: null }],
		})).not.toBe(key)
		expect(cacheKey('b', 'a', base)).not.toBe(key)
	})

	it('ignores traveller order, which does not change the price', () => {
		const one = cacheKey('a', 'b', {
			...base,
			travellers: [{ type: 'ERWACHSENER', bahncard: null }, { type: 'KIND', bahncard: null }],
		})
		const other = cacheKey('a', 'b', {
			...base,
			travellers: [{ type: 'KIND', bahncard: null }, { type: 'ERWACHSENER', bahncard: null }],
		})
		expect(one).toBe(other)
	})
})

describe('fare cache', () => {
	const days = (price: number) => ({
		'2026-08-20': toCachedDay(
			[{ from: '00:00', to: '07:00', price, isBest: true, partial: false, connections: [] }],
			{ price, durationMs: null, changes: null, partial: false },
		),
	})

	it('does not reuse a pre-fix child fare cached before accompanied-child pricing was corrected', () => {
		const options = {
			...defaultFareOptions(),
			travellers: [{ type: 'ERWACHSENER' as const, bahncard: 'BC25_2' as const }, { type: 'KIND' as const, bahncard: null }],
		}
		const correctedKey = cacheKey('a', 'b', options)
		expect(correctedKey).toContain('FAMILIENKIND:-')
		const legacyKey = correctedKey.replace('FAMILIENKIND:-', 'KIND:-')
		const cache = writeCache({}, legacyKey, days(83.73), 0)
		expect(readCache(cache, legacyKey, 1, 60)['2026-08-20'].price).toBe(83.73)
		expect(readCache(cache, correctedKey, 1, 60)).toEqual({})
	})

	it('returns nothing once the entry is older than the TTL', () => {
		const cache = writeCache({}, 'k', days(10), 0)
		expect(Object.keys(readCache(cache, 'k', 30 * 60_000, 60))).toHaveLength(1)
		expect(readCache(cache, 'k', 61 * 60_000, 60)).toEqual({})
	})

	it('keeps the interval headlines, which are what the day strip renders', () => {
		const cache = writeCache({}, 'k', days(19.9), 0)
		const restored = readCache(cache, 'k', 0, 60)['2026-08-20']
		expect(restored.price).toBe(19.9)
		expect(restored.intervals).toEqual([
			{ from: '00:00', to: '07:00', price: 19.9, isBest: true, partial: false },
		])
	})

	it('is bypassed entirely when caching is switched off', () => {
		const cache = writeCache({}, 'k', days(10), 0)
		expect(readCache(cache, 'k', 0, 0)).toEqual({})
	})

	it('steps aside while a filter is active, because a summary cannot answer one', () => {
		// A summary keeps no connections, so it has no durations to filter on.
		// Serving it under "cheapest under four hours" would show an unfiltered
		// price as if it were a filtered one.
		const cache = writeCache({}, 'k', days(10), 0)
		expect(readCache(cache, 'k', 0, 60, true)).toEqual({})
		expect(Object.keys(readCache(cache, 'k', 0, 60, false))).toHaveLength(1)
	})

	it('stores a few hundred bytes a day, not a few hundred kilobytes', () => {
		// One real day of fare data is 215 KB on the wire; a four-week scan of
		// those would be 1.8 MB, which localStorage does not accept and Android
		// SharedPreferences should never be asked to hold.
		const month: Record<string, ReturnType<typeof toCachedDay>> = {}
		for (let day = 1; day <= 28; day++) {
			month[`2026-08-${String(day).padStart(2, '0')}`] = toCachedDay(
				Array.from({ length: 6 }, (_, i) => ({
					from: `2026-08-20T0${i}:00:00`, to: `2026-08-20T0${i + 1}:00:00`,
					price: 40 + i, isBest: i === 0, partial: false, connections: [],
				})),
				{ price: 40, durationMs: 4 * 3600_000, changes: 1, partial: false },
			)
		}
		const bytes = JSON.stringify(writeCache({}, 'k', month, 0)).length
		expect(bytes).toBeLessThan(40_000)
	})

	it('evicts the least recently stored route past the cap', () => {
		let cache = {}
		for (let i = 0; i < MAX_CACHED_ROUTES + 2; i++) cache = writeCache(cache, `k${i}`, days(i), i)
		expect(Object.keys(cache)).toHaveLength(MAX_CACHED_ROUTES)
		expect(cache).not.toHaveProperty('k0')
		expect(cache).toHaveProperty(`k${MAX_CACHED_ROUTES + 1}`)
	})

	it('prunes expired entries so the stored blob cannot grow forever', () => {
		let cache = writeCache({}, 'old', days(1), 0)
		cache = writeCache(cache, 'fresh', days(2), 60 * 60_000)
		const pruned = pruneCache(cache, 61 * 60_000, 60)
		expect(Object.keys(pruned)).toEqual(['fresh'])
	})
})

describe('cache correctness the app depends on', () => {
	const base = defaultFareOptions()
	const day = (isoDay: string, price: number) => ({
		[isoDay]: toCachedDay(
			[{ from: '00:00', to: '07:00', price, isBest: true, partial: false, connections: [] }],
			{ price, durationMs: null, changes: null, partial: false },
		),
	})

	it('separates an arrive-by search from a depart-after one', () => {
		// They ask DB a different question and get different prices back, so
		// sharing a cache entry would serve one search the other's answer.
		expect(cacheKey('a', 'b', { ...base, arriveBy: true })).not.toBe(cacheKey('a', 'b', base))
	})

	it('merges newly scanned days into a route instead of replacing them', () => {
		// Widening four weeks to eight scans only the new four. Replacing would
		// throw away twenty-eight days that were already paid for in requests.
		let cache = writeCache({}, 'k', day('2026-08-20', 30), 0)
		cache = writeCache(cache, 'k', day('2026-09-20', 40), 60_000)
		expect(Object.keys(cache.k.days).sort()).toEqual(['2026-08-20', '2026-09-20'])
	})

	it('does not let a trickle of new days keep a stale entry alive', () => {
		let cache = writeCache({}, 'k', day('2026-08-20', 30), 0)
		// An hour later a second day is added; the entry must still expire on the
		// first day's age, not restart from the newest write.
		cache = writeCache(cache, 'k', day('2026-08-21', 30), 59 * 60_000)
		expect(readCache(cache, 'k', 61 * 60_000, 60)).toEqual({})
	})
})

/**
 * The summary has to carry the grid's context values or a cached month silently
 * loses its markers - and a missing marker reads as an all-clear.
 *
 * Two small numbers per day, against a measured ~710 bytes. The notice TEXTS
 * stay out: those arrive when the day is opened.
 */
describe('context values in a cached day', () => {
	const summary = toCachedDay(
		[{ from: '00:00', to: '07:00', price: 30, isBest: true, partial: false, connections: [] }],
		{ price: 30, durationMs: null, changes: null, partial: false, occupancy: 3, disruption: 'HOCH' },
	)

	it('remembers the occupancy and the severity', () => {
		expect(summary.occupancy).toBe(3)
		expect(summary.disruption).toBe('HOCH')
	})

	it('survives a cache round trip', () => {
		const cache = writeCache({}, 'k', { '2026-08-20': summary }, 0)
		const restored = readCache(cache, 'k', 0, 60)['2026-08-20']
		expect(restored.occupancy).toBe(3)
		expect(restored.disruption).toBe('HOCH')
	})

	it('keeps null when the day had no best fare to describe', () => {
		const empty = toCachedDay([], null)
		expect(empty.occupancy).toBeNull()
		expect(empty.disruption).toBeNull()
	})
})
