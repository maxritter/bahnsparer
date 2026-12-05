// Client-side fare filtering and formatting.
//
// The bestprice response already contains every connection's duration, change
// count, times, products and expected occupancy, so these filters cost zero
// extra API requests - they narrow data already in hand. That matters: the
// request budget is the scarce resource, so anything that can be decided
// locally must be.
//
// Anything that changes what DB *returns* lives in FareOptions instead, because
// it costs a fresh scan.

import { berlinOffsetMs } from './calendar.js'
import { hasActiveFilters, type Connection, type FareFilters, type FareInterval, type FareOffer, type Notice, type Occupancy } from './types.js'

const HOUR_MS = 3600_000
const MINUTE_MS = 60_000

/** Minutes after local Berlin midnight for an ISO timestamp. */
export const minutesIntoDay = (iso: string): number => {
	const instant = new Date(iso)
	const local = new Date(instant.getTime() + berlinOffsetMs(instant))
	return local.getUTCHours() * 60 + local.getUTCMinutes()
}

/** Local Berlin calendar day for an ISO timestamp, as "YYYY-MM-DD". */
const berlinDay = (iso: string): string => {
	const instant = new Date(iso)
	return new Date(instant.getTime() + berlinOffsetMs(instant)).toISOString().slice(0, 10)
}

/**
 * Whether the journey is still running at midnight.
 *
 * Compared as Berlin calendar days rather than as elapsed hours: a 23:40 to
 * 00:20 hop is twenty minutes long and unmistakably a night trip, while an
 * eight-hour daytime run is not.
 */
export const isOvernight = (connection: Connection): boolean =>
	berlinDay(connection.arrival) > berlinDay(connection.departure)

/**
 * Minutes spent standing on platforms, summed over every change.
 *
 * Walking sections count as riding, not waiting - the traveller is moving and
 * has no choice about it. What this measures is the dead time a list of
 * departure and arrival times hides: "9 h 01 min, 1 Umstieg" says nothing about
 * the 84 of those minutes spent in Augsburg.
 */
export const transferWaitMinutes = (connection: Connection): number => {
	let total = 0
	for (let index = 1; index < connection.legs.length; index++) {
		const gap = transferMinutes(connection.legs[index - 1].arrival, connection.legs[index].departure)
		if (gap !== null && gap > 0) total += gap
	}
	return total
}

/** Parses "9", "9:30" or "09:30" into minutes after midnight. Null if invalid. */
export const parseTimeOfDay = (value: string): number | null => {
	const trimmed = value.trim()
	if (!trimmed) return null
	const match = /^(\d{1,2})(?::(\d{2}))?$/.exec(trimmed)
	if (!match) return null
	const hours = Number(match[1])
	const minutes = match[2] === undefined ? 0 : Number(match[2])
	if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null
	return hours * 60 + minutes
}

/**
 * One of DB's six time-of-day windows, as a range.
 *
 * The strip used to print the window's START time, so "00:00" over a fare read
 * as a departure at midnight rather than as "sometime before seven" - the
 * single most misread thing on the day screen. A range cannot be read that way.
 *
 * The last window ends at 00:00 on the FOLLOWING day, which formatted naively
 * gives "19-00". Midnight at the end of a range is 24.
 */
export const windowLabel = (from: string, to: string): string => {
	// Berlin hours, the same clock the departure filter reads: DB's bounds carry
	// no zone, so the raw UTC hour named a summer window "22-05" that DB calls
	// 00-07 (found while wiring the filter sheet to the bands, 2026-09-05).
	const startHour = Math.floor(minutesIntoDay(from) / 60)
	const endHour = Math.floor(minutesIntoDay(to) / 60)
	const pad = (hour: number): string => String(hour).padStart(2, '0')
	return `${pad(startHour)}\u2013${endHour === 0 ? '24' : pad(endHour)}`
}

export const formatTimeOfDay = (minutes: number | null): string => {
	if (minutes === null) return ''
	return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

// A rail-replacement service is a bus in every way the traveller cares about,
// so "ohne Bus" has to exclude it too.
const BUS_PRODUCTS = new Set(['BUS', 'FERNBUS', 'ERSATZVERKEHR'])

/** Highest expected occupancy across both classes, or 0 when unknown. */
export const occupancyLevel = (occupancy: Occupancy | null, firstClass: boolean): number => {
	if (!occupancy) return 0
	return firstClass ? occupancy.first : occupancy.second
}

export const OCCUPANCY_LABELS = ['', 'gering', 'mittel', 'hoch', 'sehr hoch']

/** Attributive form, for "... Auslastung erwartet". German declines; "mittele" does not exist. */
export const OCCUPANCY_ATTRIBUTIVE = ['', 'geringe', 'mittlere', 'hohe', 'sehr hohe']

export const formatOccupancy = (level: number): string => OCCUPANCY_LABELS[level] ?? ''

/**
 * How punctual a connection is, in percent, or null when nothing is known.
 *
 * Injected rather than imported so this module stays free of the roughly 0.5 MB delay
 * chunk: the day view supplies a lookup once its table has loaded, and the
 * Background Runner supplies none at all.
 */
export type PunctualLookup = (connection: Connection) => number | null

/**
 * The Zuverlaessigkeits-Score, 0-100, or null when no part is measurable. A
 * partially covered connection still has a score; its detail view names the
 * uncovered legs.
 *
 * Injected for the same reason as `PunctualLookup`, and kept separate from it
 * because they are different questions: the punctuality lookup is the weakest
 * leg's own figure and is what the stored `minPunctualPercent` watch filter has
 * always meant, while the score is a probability over the whole journey. One
 * type for both would let a watch silently change what it is asking for.
 */
export type ScoreLookup = (connection: Connection) => number | null

export const matchesFilters = (
	connection: Connection,
	filters: FareFilters,
	firstClass = false,
	punctualOf?: PunctualLookup,
	scoreOf?: ScoreLookup,
): boolean => {
	// A fare DB is still delivering on request stays listed; one DB never
	// delivered does not - the row would be a train nobody can book here.
	if (connection.price === null && connection.deutschlandTicketCovered !== true &&
		connection.pricePending !== true) return false
	if (filters.maxDurationHours !== null && connection.durationMs > filters.maxDurationHours * HOUR_MS) return false
	const departureMinutes = minutesIntoDay(connection.departure)
	if (filters.departureAfterMinutes !== null && departureMinutes < filters.departureAfterMinutes) return false
	if (filters.departureBeforeMinutes !== null && departureMinutes > filters.departureBeforeMinutes) return false
	if (filters.arrivalAfterMinutes !== null && minutesIntoDay(connection.arrival) < filters.arrivalAfterMinutes) return false
	if (filters.arrivalBeforeMinutes !== null) {
		// An overnight arrival lands on the next day; compare against elapsed
		// minutes from the departure day so it is not wrongly accepted.
		const arrivalMinutes = minutesIntoDay(connection.arrival)
		const spansMidnight = new Date(connection.arrival).getTime() - new Date(connection.departure).getTime() > 0 &&
			arrivalMinutes < minutesIntoDay(connection.departure)
		if (spansMidnight || arrivalMinutes > filters.arrivalBeforeMinutes) return false
	}
	if (filters.excludeBus && connection.legs.some(leg => BUS_PRODUCTS.has(leg.product))) return false
	if (filters.maxOccupancy !== null) {
		const level = occupancyLevel(connection.occupancy, firstClass)
		// Unknown occupancy (0) never disqualifies - DB simply has no forecast
		// yet, and hiding those connections would empty the list weeks ahead.
		if (level > filters.maxOccupancy) return false
	}
	if (filters.maxTransferWaitMinutes !== null &&
		transferWaitMinutes(connection) > filters.maxTransferWaitMinutes) return false
	if (filters.overnight === 'exclude' && isOvernight(connection)) return false
	if (filters.overnight === 'only' && !isOvernight(connection)) return false
	// Only DB's own top severity. A NIEDRIG notice rides on every connection of a
	// Bauarbeiten weekend and names lines the journey never touches, so honouring
	// it would empty the calendar rather than clean it.
	if (filters.excludeDisrupted && connection.disruption === 'HOCH') return false
	if (filters.minPunctualPercent !== null) {
		const percent = punctualOf?.(connection) ?? null
		// No record is not a bad record. The per-train layer covers ICE, IC and EC
		// only, so treating "unknown" as a miss would empty a regional list
		// outright. Same rule as unknown occupancy above.
		if (percent !== null && percent < filters.minPunctualPercent) return false
	}
	if (filters.minScore !== null) {
		const score = scoreOf?.(connection) ?? null
		// Unknown passes, exactly as unknown occupancy and unknown punctuality do
		// above. Dropping unscoreable connections here would make the filter a
		// coverage filter: turn it on and the list becomes the well-measured ICEs,
		// which is the failure this whole feature is built to avoid.
		if (score !== null && score < filters.minScore) return false
	}
	return true
}

export const filterConnections = (
	intervals: FareInterval[],
	filters: FareFilters,
	firstClass = false,
	punctualOf?: PunctualLookup,
	scoreOf?: ScoreLookup,
): Connection[] => {
	const matching = intervals.flatMap(interval => interval.connections)
		.filter(connection => matchesFilters(connection, filters, firstClass, punctualOf, scoreOf))
	if (filters.maxExtraDurationMinutes === null || matching.length === 0) return matching
	// A night trip is not a slow day train: its hours are spent asleep, and the
	// default one-hour limit was never meant to hide it (customer mail, 1.27.0 -
	// the day's cheapest train vanished until a 20-24 h window dropped the
	// daytime baseline). Night trips neither set the baseline nor answer to it;
	// `overnight` is the filter that decides about them.
	const daytime = matching.filter(connection => !isOvernight(connection))
	if (daytime.length === 0) return matching
	const fastest = daytime.reduce(
		(best, connection) => Math.min(best, connection.durationMs),
		Number.POSITIVE_INFINITY,
	)
	const limit = fastest + filters.maxExtraDurationMinutes * MINUTE_MS
	return matching.filter(connection => isOvernight(connection) || connection.durationMs <= limit)
}

/** The one fare that represents a day in the grid. */
export interface DayBest {
	price: number
	durationMs: number | null
	changes: number | null
	/**
	 * DB is only selling part of this route. Kept out of the headline whenever a
	 * complete fare exists, and surfaced in the UI when it does not - a partial
	 * fare shown as "the price" is how a fare app quietly lies.
	 */
	partial: boolean
	/**
	 * Expected occupancy of this exact connection for the searched class, 0-4,
	 * or null when the day was answered from an interval headline and no
	 * connection is behind it.
	 */
	occupancy: number | null
	/** DB's own severity for this connection, null when it reports none. */
	disruption: Notice['priority'] | null
	connection: Connection | null
}

const toBest = (connection: Connection, firstClass: boolean): DayBest => ({
	price: connection.price as number,
	durationMs: connection.durationMs,
	changes: connection.changes,
	partial: connection.hasPartialPrice,
	occupancy: occupancyLevel(connection.occupancy, firstClass),
	disruption: connection.disruption,
	connection,
})

/**
 * Cheapest connection for a day under the given filters. Falls back to the
 * interval headline price when no filter is active and no connection detail was
 * returned, so an unfiltered search still shows a fare.
 *
 * Complete fares always win over partial ones, even when the partial one is
 * cheaper: 39.99 EUR that covers half the journey is not a better deal than
 * 63.99 EUR that covers all of it.
 */
export const cheapestUnderFilters = (
	intervals: FareInterval[],
	filters: FareFilters,
	firstClass = false,
): DayBest | null => {
	const matching = filterConnections(intervals, filters, firstClass)
	const cheapest = (group: Connection[]): Connection =>
		group.reduce((best, current) => ((current.price as number) < (best.price as number) ? current : best), group[0])
	const priced = matching.filter((connection): connection is Connection & { price: number } =>
		typeof connection.price === 'number')

	const complete = priced.filter(connection => !connection.hasPartialPrice)
	if (complete.length > 0) return toBest(cheapest(complete), firstClass)
	if (priced.length > 0) return toBest(cheapest(priced), firstClass)

	if (hasActiveFilters(filters)) return null

	// Same rule as above, one level up: a complete interval beats a cheaper
	// partial one, and a partial headline is only used when nothing else exists.
	const headlineOf = (onlyComplete: boolean): number | null => {
		let best: number | null = null
		for (const interval of intervals) {
			if (interval.price === null) continue
			if (onlyComplete && interval.partial) continue
			if (best === null || interval.price < best) best = interval.price
		}
		return best
	}

	const completeHeadline = headlineOf(true)
	if (completeHeadline !== null) {
		// A headline price has no connection behind it, so there is nothing to
		// describe - null, never a fabricated 0.
		return {
			price: completeHeadline, durationMs: null, changes: null, partial: false,
			occupancy: null, disruption: null, connection: null,
		}
	}
	const anyHeadline = headlineOf(false)
	return anyHeadline === null
		? null
		: {
			price: anyHeadline, durationMs: null, changes: null, partial: true,
			occupancy: null, disruption: null, connection: null,
		}
}

export type ConnectionSort =
	'price' | 'flexpreis' | 'departure' | 'late' | 'duration' | 'occupancy' | 'punctual' | 'score' | 'connection'

/**
 * The order a connection list opens in, including the app's own recommendation.
 *
 * `recommended` is not a sort function - it pins one connection and orders the
 * rest by price - so it lives beside the sorts rather than among them. It is
 * here, and not in the picker, because the traveller's chosen order is kept in
 * app state and in their search defaults.
 */
export type SearchSort = ConnectionSort | 'recommended'

const SEARCH_SORTS: readonly SearchSort[] = [
	'recommended', 'price', 'flexpreis', 'departure', 'late', 'duration', 'occupancy', 'punctual', 'score', 'connection',
]

/** A stored order, or the recommendation when the stored value is not one. */
export const migrateSearchSort = (raw: unknown): SearchSort =>
	SEARCH_SORTS.find(sort => sort === raw) ?? 'recommended'

/**
 * Stable ordering for the day detail list.
 *
 * The data-backed orders put the BEST first - emptiest train, most punctual
 * train, safest change - and send everything DB has no figure for to the end
 * rather than to the top. An unknown sorted as zero would fill the first screen
 * with the rows that say the least.
 *
 * `connection` replaced the former `wait` and `transfer` orders (2026-09-05
 * audit, 7b): short changes ARE the risky changes, so the two sorted almost
 * identically. The measured chance leads and the waiting time breaks the tie.
 */
export const sortConnections = (
	connections: Connection[],
	sort: ConnectionSort,
	context: {
		firstClass?: boolean
		punctualOf?: PunctualLookup
		scoreOf?: ScoreLookup
		transferOf?: ScoreLookup
		/** The Flexpreis for a row once its fare ladder is in; null until then. */
		flexOf?: (connection: Connection) => number | null
	} = {},
): Connection[] =>
	[...connections].sort((a, b) => {
		if (sort === 'departure') return a.departure.localeCompare(b.departure)
		if (sort === 'flexpreis') {
			// A row whose Flexpreis is not in yet sorts last, never first: an
			// unknown flexible fare is not a cheap one (Play review, 1.16.2).
			const flex = (connection: Connection) => context.flexOf?.(connection) ?? Number.POSITIVE_INFINITY
			return flex(a) - flex(b) || (a.price ?? Number.POSITIVE_INFINITY) - (b.price ?? Number.POSITIVE_INFINITY)
		}
		if (sort === 'late') return b.departure.localeCompare(a.departure)
		if (sort === 'duration') return a.durationMs - b.durationMs
		if (sort === 'occupancy') {
			const load = (connection: Connection) => {
				const level = occupancyLevel(connection.occupancy, context.firstClass ?? false)
				return level === 0 ? Number.POSITIVE_INFINITY : level
			}
			return load(a) - load(b) || (a.price ?? Number.POSITIVE_INFINITY) - (b.price ?? Number.POSITIVE_INFINITY)
		}
		if (sort === 'punctual') {
			const rank = (connection: Connection) => context.punctualOf?.(connection) ?? -1
			return rank(b) - rank(a) || (a.price ?? Number.POSITIVE_INFINITY) - (b.price ?? Number.POSITIVE_INFINITY)
		}
		if (sort === 'score') {
			// An unscoreable connection sorts LAST, never first. Sorting "no record"
			// as a high score is how a scoring system quietly starts ranking by how
			// much data we have rather than by how good the journey is.
			const rank = (connection: Connection) => context.scoreOf?.(connection) ?? -1
			return rank(b) - rank(a) || (a.price ?? Number.POSITIVE_INFINITY) - (b.price ?? Number.POSITIVE_INFINITY)
		}
		if (sort === 'connection') {
			const rank = (connection: Connection) => context.transferOf?.(connection) ?? -1
			return rank(b) - rank(a)
				|| transferWaitMinutes(a) - transferWaitMinutes(b)
				|| (a.price ?? Number.POSITIVE_INFINITY) - (b.price ?? Number.POSITIVE_INFINITY)
		}
		return (a.price ?? Number.POSITIVE_INFINITY) - (b.price ?? Number.POSITIVE_INFINITY)
	})

export const formatDuration = (ms: number | null | undefined): string => {
	if (!ms) return ''
	const totalMinutes = Math.round(ms / MINUTE_MS)
	const hours = Math.floor(totalMinutes / 60)
	const minutes = totalMinutes % 60
	return hours ? `${hours} h ${String(minutes).padStart(2, '0')} min` : `${minutes} min`
}

/**
 * The duration as a row anchor: "3 h 58" beside a clock that already says the
 * unit, "45 min" under the hour (2026-08 design). `formatDuration` keeps the
 * full "3 h 58 min" for running text.
 */
export const formatDurationCompact = (ms: number | null | undefined): string => {
	if (!ms) return ''
	const totalMinutes = Math.round(ms / MINUTE_MS)
	const hours = Math.floor(totalMinutes / 60)
	const minutes = totalMinutes % 60
	return hours ? `${hours} h ${String(minutes).padStart(2, '0')}` : `${minutes} min`
}

/**
 * A delay stated in minutes, said in hours once it passes one.
 *
 * "73 min Verspaetung" makes the reader convert; a tester asked for hours and
 * minutes (2026-08-20). Below the hour the plain minutes stay - they carry the
 * number as it is felt on the platform. Unlike formatDuration this pads
 * nothing: a duration column aligns "1 h 08 min" against its neighbours, but a
 * delay stands inline in a sentence, where "1 h 8 min" reads and "1 h 08 min"
 * stutters - as does "2 h 00 min" against a plain "2 h".
 */
export const delayLabel = (minutes: number): string => {
	if (minutes < 60) return `${minutes} min`
	const hours = Math.floor(minutes / 60)
	const rest = minutes % 60
	return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

/**
 * Duration for the calendar cell, which is one seventh of the screen - about
 * 50px on a phone. "7 h 18 min" is wider than that and wrapped onto two lines
 * in every cell of the grid; "7:18 h" fits on one.
 */
export const formatDurationShort = (ms: number | null | undefined): string => {
	if (!ms) return ''
	const totalMinutes = Math.round(ms / MINUTE_MS)
	const hours = Math.floor(totalMinutes / 60)
	const minutes = totalMinutes % 60
	return hours ? `${hours}:${String(minutes).padStart(2, '0')} h` : `${minutes} min`
}

/**
 * The duration a calendar cell can hold: whole hours from ten hours on
 * ("12 h"), because "11:37 h" is seven characters for a 46 px column and was
 * cut to "11:37…" on the Pixel (Max, 2026-09-08). The exact time stands on
 * the Zug step, one tap away.
 */
export const formatDurationCell = (ms: number | null | undefined): string => {
	if (!ms) return ''
	const totalMinutes = Math.round(ms / MINUTE_MS)
	return totalMinutes >= 600 ? `${Math.round(totalMinutes / 60)} h` : formatDurationShort(ms)
}

export const formatClock = (iso: string): string => {
	const instant = new Date(iso)
	const local = new Date(instant.getTime() + berlinOffsetMs(instant))
	return `${String(local.getUTCHours()).padStart(2, '0')}:${String(local.getUTCMinutes()).padStart(2, '0')}`
}

/**
 * Waiting time between two consecutive legs, in minutes. Returns null when
 * either timestamp is missing, which happens for walking sections DB does not
 * timestamp.
 */
export const transferMinutes = (arrival: string, departure: string): number | null => {
	if (!arrival || !departure) return null
	const gap = new Date(departure).getTime() - new Date(arrival).getTime()
	if (!Number.isFinite(gap) || gap < 0) return null
	return Math.round(gap / MINUTE_MS)
}

/** Euro amount with a German decimal comma, without the currency symbol. */
export const formatEuro = (value: number): string => value.toFixed(2).replace('.', ',')

/**
 * The same tariff in the other class, and what the change costs.
 *
 * One recon response carries both classes - measured, Super Sparpreis 75.99 in
 * 2nd against 99.99 in 1st - so this is arithmetic on data already on screen.
 * Asking the same question through the search options flips `klasse`, which
 * changes the cache key and spends a fresh 28-request scan on a number the app
 * is already holding.
 *
 * Three rules, each one a way of quoting a price that is not real:
 *
 * - The SAME tariff on both sides. "Cheapest of the other class" would compare
 *   a Sparpreis against a Super Sparpreis and understate the upgrade, because
 *   the two are different products with different conditions.
 * - Never a partial fare. A gap between a whole journey and part of one is not
 *   a number anybody can act on (`bahnsparer-db-api.md`).
 * - Never a BahnCard product. Card-discounted fares apply only to holders;
 *   a comparison without a card uses the regular fare.
 */
export interface ClassDelta {
	name: string
	price: number
	/** Positive when the other class costs more. */
	difference: number
	firstClass: boolean
}

export const otherClassDelta = (offers: FareOffer[], firstClass: boolean, hasBahnCard = false): ClassDelta | null => {
	const real = offers.filter(offer =>
		!offer.isBahnCardOffer && (hasBahnCard || offer.bahncardSaving === null) && !offer.partial)
	const here = real
		.filter(offer => offer.firstClass === firstClass)
		.reduce<FareOffer | null>((best, offer) => (best === null || offer.price < best.price ? offer : best), null)
	if (!here) return null

	const there = real
		.filter(offer => offer.firstClass !== firstClass && offer.name === here.name)
		.reduce<FareOffer | null>((best, offer) => (best === null || offer.price < best.price ? offer : best), null)
	if (!there) return null

	return {
		name: there.name,
		price: there.price,
		difference: there.price - here.price,
		firstClass: there.firstClass,
	}
}
