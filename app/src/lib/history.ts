// Recent searches, pinned favourites, and the fare cache.
//
// All three exist for the same reason: the request budget. Reopening a route
// you looked at ten minutes ago should cost nothing, and re-typing two station
// names on a phone is the friction that stops people checking at all.

import type { FareInterval, FareOptions, Station } from './types.js'
import type { SearchWindow } from './calendar.js'

export interface SavedRouteSearch {
	outbound: SearchWindow
	/** Null for a one-way search; otherwise the return leg's own dates. */
	inbound: SearchWindow | null
}

export interface RouteEntry {
	id: string
	origin: Station
	destination: Station
	lastUsedAt: number
	/** Pinned entries are never evicted and sort first. */
	pinned: boolean
	/** True when saved directly as a favourite without having been searched yet. */
	savedOnly?: boolean
	/** Cheapest fare last seen for this route, purely as a hint. */
	lastCheapest?: number | null
	/** Last dates searched for this route. Missing on entries saved by older builds. */
	lastSearch?: SavedRouteSearch
}

export const MAX_RECENT_ROUTES = 12

export const routeId = (origin: Station, destination: Station): string => `${origin.id}>${destination.id}`

/** Pinned first, then most recently used. */
const byPinnedThenRecent = (a: RouteEntry, b: RouteEntry): number =>
	(Number(b.pinned) - Number(a.pinned)) || (b.lastUsedAt - a.lastUsedAt)

/** An explicit `null` is a value; only `undefined` falls back. */
const unlessUndefined = <T>(value: T | undefined, fallback: T | undefined): T | undefined => {
	if (value === undefined) {
		return fallback
	}
	return value
}

/** Every pinned route plus the most recent unpinned ones, in the given order. */
const keepRecent = (routes: RouteEntry[]): RouteEntry[] => {
	let recent = 0
	return routes.filter(route => {
		if (route.pinned) {
			return true
		}
		recent++
		return recent <= MAX_RECENT_ROUTES
	})
}

/** What a search reports back about the route, when it knows it. */
export interface RememberedRouteDetails {
	lastCheapest?: number | null
	lastSearch?: SavedRouteSearch
}

/**
 * Records a search. Pinned entries survive eviction, so a favourite route stays
 * put no matter how much else the user looks at.
 */
export const rememberRoute = (
	routes: RouteEntry[],
	origin: Station,
	destination: Station,
	at: number,
	{ lastCheapest, lastSearch }: RememberedRouteDetails = {},
): RouteEntry[] => {
	const id = routeId(origin, destination)
	const existing = routes.find(route => matchesRoutePair(route, origin, destination))
	const entry: RouteEntry = {
		id,
		origin,
		destination,
		lastUsedAt: at,
		pinned: existing?.pinned === true,
		lastCheapest: unlessUndefined(lastCheapest, existing?.lastCheapest),
		lastSearch: lastSearch ?? existing?.lastSearch,
	}
	const rest = routes.filter(route => !matchesRoutePair(route, origin, destination))
	const next = [entry, ...rest]
	next.sort(byPinnedThenRecent)
	return keepRecent(next)
}

export const togglePinned = (routes: RouteEntry[], id: string): RouteEntry[] =>
	routes
		.flatMap(route => {
			if (route.id !== id) {
				return [route]
			}
			// Removing an unsearched favourite deletes it rather than inventing a recent search.
			if (route.pinned && route.savedOnly) {
				return []
			}
			return [{ ...route, pinned: !route.pinned }]
		})
		.sort(byPinnedThenRecent)

/** Matches a saved route by canonical id or by identical station pair. */
export const matchesRoutePair = (route: RouteEntry, origin: Station, destination: Station): boolean =>
	route.id === routeId(origin, destination)
	|| (route.origin.id === origin.id && route.destination.id === destination.id)

/**
 * Toggles the favourite flag for a station pair directly from the search form,
 * creating a pinned entry when the route has not been searched yet.
 */
export const toggleRouteFavorite = (
	routes: RouteEntry[],
	origin: Station,
	destination: Station,
	at: number,
): RouteEntry[] => {
	const existing = routes.find(route => matchesRoutePair(route, origin, destination))
	if (existing) {
		return togglePinned(routes, existing.id)
	}
	const entry: RouteEntry = {
		id: routeId(origin, destination),
		origin,
		destination,
		lastUsedAt: at,
		pinned: true,
		savedOnly: true,
	}
	const next = [entry, ...routes]
	next.sort(byPinnedThenRecent)
	return keepRecent(next)
}

export const removeRecentRoutes = (routes: RouteEntry[], ids: readonly string[]): RouteEntry[] => {
	const removed = new Set(ids)
	return routes.filter(route => route.pinned || !removed.has(route.id))
}

export const restoreRecentRoutes = (routes: RouteEntry[], removed: RouteEntry[]): RouteEntry[] => {
	const currentIds = new Set(routes.map(route => route.id))
	const restored = [...routes, ...removed.filter(route => !currentIds.has(route.id))]
	restored.sort(byPinnedThenRecent)
	return keepRecent(restored)
}

// ---------------------------------------------------------------------------
// Fare cache
// ---------------------------------------------------------------------------

type Disruption = 'HOCH' | 'MITTEL' | 'NIEDRIG'

/**
 * What a cached day remembers.
 *
 * Summaries only, deliberately. A single day of full fare data measures 215 KB
 * on the wire and about 67 KB parsed, so a cached four-week scan would be 1.8 MB
 * and six of them would blow past what localStorage accepts and what Android's
 * SharedPreferences should ever be asked to hold. The summary is a few hundred
 * bytes a day, which is the whole month grid for the price of a rounding error.
 *
 * The trade is explicit: the grid, the statistics and the time-of-day strip come
 * back for free, and opening one day costs one request instead of the
 * twenty-eight a rescan would.
 */
export interface CachedDay {
	firstClassFareChecked?: boolean
	fareUnavailable?: boolean
	price: number | null
	durationMs: number | null
	changes: number | null
	partial: boolean
	/**
	 * The grid's two context values for the connection this price belongs to.
	 *
	 * Two small numbers against a measured ~710 bytes a day, which is what buys
	 * a cached month its markers back. The notice TEXTS stay out deliberately -
	 * those are what the day detail fetches when it is opened, and caching them
	 * is how a summary turns back into the 67 KB day it exists to avoid.
	 *
	 * Optional because an entry written before this existed has neither, and
	 * `undefined` has to keep meaning unknown rather than "nothing to report".
	 */
	occupancy?: number | null
	disruption?: Disruption | null
	/** Headline price per time-of-day window, for the day-detail strip. */
	intervals: Array<{ from: string, to: string, price: number | null, isBest: boolean, partial: boolean }>
}

/**
 * How long a scanned day stays usable.
 *
 * A constant rather than a setting: an hour is short enough that a Sparpreis
 * contingent selling out is noticed on the next search, and long enough that
 * flipping between two routes costs nothing. Nobody can pick a better number
 * without knowing how often DB reprices, and the app already knows that.
 */
export const CACHE_MINUTES = 60

export interface CacheEntry {
	storedAt: number
	days: Record<string, CachedDay>
}

export type FareCache = Record<string, CacheEntry>

// Older first-class summaries may contain an unconfirmed regional upgrade.
const classKey = (options: FareOptions): string => {
	if (!options.firstClass) {
		return '2'
	}
	const hasDeutschlandTicket = options.travellers.some(traveller => traveller.deutschlandTicket)
	return hasDeutschlandTicket ? '1-complete-fares-dt' : '1-complete-fares'
}

/**
 * A cache key has to include every option that changes the answer, or a search
 * with a BahnCard would silently reuse a scan made without one. Client-side
 * filters are deliberately absent: they never produce a *different* answer from
 * DB, they narrow one - and `readCache` refuses to serve a summary while a
 * filter is active, which is where that case is actually handled.
 */
export const cacheKey = (from: string, to: string, options: FareOptions): string => {
	const travellers = options.travellers
		.map(traveller => `${traveller.type === 'KIND' ? 'FAMILIENKIND' : traveller.type}:${traveller.bahncard ?? '-'}`)
		.sort((a, b) => a.localeCompare(b))
		.join(',')
	const via = options.via.map(stop => `${stop.id}:${stop.dwellMinutes ?? '-'}`).join(',')
	return [
		from, to, 'confirmed-flix-fares',
		classKey(options),
		travellers,
		[...options.products].sort((a, b) => a.localeCompare(b)).join(','),
		options.bikeCarriage ? 'bike' : '',
		options.deutschlandTicketOnly ? 'dtv' : '',
		options.maxTransfers ?? '-',
		options.minTransferMinutes ?? '-',
		options.arriveBy ? 'arr' : 'dep',
		via,
	].join('|')
}

/** Reduces a scanned day to what the cache keeps. */
export const toCachedDay = (
	intervals: FareInterval[],
	best: {
		price: number, durationMs: number | null, changes: number | null, partial: boolean,
		occupancy?: number | null, disruption?: Disruption | null,
	} | null,
): CachedDay => ({
	firstClassFareChecked: intervals.some(interval => interval.connections.some(connection => connection.firstClassFareChecked)),
	fareUnavailable: best === null && intervals.some(interval => interval.connections.some(connection =>
		connection.firstClassFareChecked && typeof connection.fareQuotedPrice === 'number')),
	price: best?.price ?? null,
	durationMs: best?.durationMs ?? null,
	changes: best?.changes ?? null,
	partial: best?.partial === true,
	occupancy: best?.occupancy ?? null,
	disruption: best?.disruption ?? null,
	intervals: intervals.map(interval => ({
		from: interval.from,
		to: interval.to,
		price: interval.price,
		isBest: interval.isBest,
		partial: interval.partial,
	})),
})

/**
 * Cached days that are still inside the TTL, or an empty map.
 *
 * A summary carries no connections, so it cannot answer a filtered question -
 * "cheapest under four hours" needs the durations the summary threw away.
 * Rather than quietly showing an unfiltered price under an active filter, the
 * cache steps aside and the scan runs.
 */
export const readCache = (
	cache: FareCache,
	key: string,
	now: number,
	ttlMinutes: number,
	filtered = false,
): Record<string, CachedDay> => {
	if (ttlMinutes <= 0 || filtered) {
		return {}
	}
	const entry = cache[key]
	if (!entry) {
		return {}
	}
	if (now - entry.storedAt > ttlMinutes * 60_000) {
		return {}
	}
	return entry.days
}

export const MAX_CACHED_ROUTES = 6

/**
 * Folds freshly scanned days into the cache, evicting the least recently stored
 * route.
 *
 * Days are MERGED rather than replaced: widening a four-week search to eight
 * scans only the new four, and replacing would throw away twenty-eight days that
 * were already paid for in requests. `storedAt` deliberately keeps the OLDEST
 * contributing timestamp, so a trickle of new days can never keep a stale entry
 * alive past its TTL.
 */
export const writeCache = (
	cache: FareCache,
	key: string,
	days: Record<string, CachedDay>,
	now: number,
): FareCache => {
	const previous = cache[key]
	const next: FareCache = {
		...cache,
		[key]: {
			storedAt: previous ? Math.min(previous.storedAt, now) : now,
			days: { ...previous?.days, ...days },
		},
	}
	const keys = Object.keys(next)
	keys.sort((a, b) => next[a].storedAt - next[b].storedAt)
	for (const oldest of keys.slice(0, Math.max(0, keys.length - MAX_CACHED_ROUTES))) {
		delete next[oldest]
	}
	return next
}

/** Days a scan still has to fetch, given what the cache already holds. */
export const missingDays = (cached: Record<string, CachedDay>, days: string[]): string[] =>
	days.filter(day => cached[day] === undefined)

/** Drops entries past their TTL, so a stale blob does not grow forever. */
export const pruneCache = (cache: FareCache, now: number, ttlMinutes: number): FareCache => {
	const next: FareCache = {}
	for (const key of Object.keys(cache)) {
		if (now - cache[key].storedAt <= ttlMinutes * 60_000) {
			next[key] = cache[key]
		}
	}
	return next
}
