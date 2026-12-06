// What DB's own published record says about a train at a station - separately
// for the arrival and the departure, because a change needs both.
//
// This is the one thing a fare calendar can tell a traveller that the fare API
// cannot. DB's realtime prognosis only exists once a train is in service (see
// `Realtime` in types.ts), so somebody choosing a Sparpreis day six weeks out
// gets nothing from it. The historical record is available for exactly that
// moment, and it is the question they are actually asking: not "is this train
// late right now" but "does a journey like this usually work".
//
// It replaces `punctuality.ts`, which shipped one figure per (train, station)
// and measured the wrong event: upstream's `delay_in_min` is the DEPARTURE
// delay, while that table keyed it to the leg's ARRIVAL station.
//
// The table is built by `scripts/build-delay-table.py` from DB's Timetables API
// data (CC BY 4.0). It is loaded with a dynamic import so Vite splits it into
// its own chunk: nothing is fetched or parsed until a traveller opens a day.
//
// The runner never touches this file - background runs compare prices, and
// pulling the table into that bundle would cost every user's battery for
// nothing.

import type { Leg } from './types.js'

/** The packed field order. `scripts/build-delay-table.py` carries the same list. */
export const FIELDS = [
	'ankunftPuenktlich', 'ankunftP90', 'ankunftMedian', 'abfahrtPuenktlich',
	'ausfall', 'beobachtungen',
] as const

/** The recent layer's field order. Also mirrored in the build script. */
export const RECENT_FIELDS = [
	'ankunftMedian', 'ankunftPuenktlich', 'beobachtungen',
] as const

/** One train's record at one station, both sides of the stop. */
export interface DelayRow {
	/** Share of arrivals less than `punctualUnderMinutes` late. */
	arrivalPunctualPercent: number
	/** The arrival delay nine stops in ten stay under, in minutes. */
	arrivalP90Minutes: number
	/**
	 * The MEDIAN arrival delay, in minutes - what "typically late" means.
	 *
	 * A median rather than a mean because rail delay is long-tailed: measured
	 * over 2026-07 per (train, station) with n >= 30, the median averages 8.0 min
	 * against a mean of 13.9 and a p90 of 33.0. A mean reports the tail; this
	 * reports the day. `arrivalP90Minutes` is still the one to read for "how bad
	 * does it get", and the fitted model reads that one, not this.
	 */
	arrivalMedianMinutes: number
	departurePunctualPercent: number
	/** Share of stops that were cancelled outright. */
	cancelledPercent: number
	/** How many observed stops the figures rest on. */
	observations: number
}

/** The recent window's three fields for one train at one station. */
export interface RecentRow {
	arrivalMedianMinutes: number
	arrivalPunctualPercent: number
	observations: number
}

export interface DelayRecord extends DelayRow {
	/**
	 * Where the figures came from.
	 *
	 * `train` is this train's own record. `category` is every train of its kind
	 * at that station - a fallback, never a substitute: measured over the window,
	 * an individual long-distance train's punctuality differs from its
	 * category-at-station average by 14.9 points on average, and only 20 % of
	 * trains land within 5 points of it. A surface that shows a figure has to be
	 * able to say which of the two it is showing.
	 */
	basis: 'train' | 'category' | 'regional'
}

/** Which of the two windows a figure was measured over. */
export type DelayWindow = 'season' | 'recent'

export interface RecentRecord extends RecentRow {
	basis: DelayRecord['basis']
}

/**
 * How late this leg typically arrives, and what that figure rests on.
 *
 * This is the display answer, deliberately separate from `lookup`: the fitted
 * model reads the SEASON row and nothing else, because the calibration in
 * `docs/reliability-score.md` was measured against that window. Swapping the
 * model's input to the recent window would silently invalidate it.
 */
interface LatenessFigure {
	/** Median arrival delay in minutes. */
	minutes: number
	/** Observations behind THIS figure - the recent one is a thinner number. */
	observations: number
	basis: DelayRecord['basis']
}

/**
 * A lateness figure ALWAYS carries the window it was measured over.
 *
 * Written as a union rather than four nullable fields so the compiler, not a
 * reviewer, enforces it: a recent figure cannot exist without its days, and a
 * season figure cannot exist without its months. A minutes figure rendered with
 * no window beside it is the silent default this feature exists to avoid, and
 * threading the table into a presentational component to recover it is exactly
 * how that gets skipped.
 */
export type Lateness = LatenessFigure & (
	| { window: 'recent', days: number, until: string }
	| { window: 'season', from: string, to: string }
)

/**
 * The categories DB's fare API and its Timetables API agree on.
 *
 * Below long distance they do not. Measured 2026-08-12, train by train: the
 * fare API answers the generic `DRB`, `NRE`, `DRE`, `Bsv`, while the open
 * dataset answers the operator brand - fare-API `DRB` 88617 at Nuernberg is
 * `ARV` there, `DRB` 87000 is `BRB`, `DRE` 82008 at Hamburg is `ME`. One
 * fare-API category corresponds to a dozen brands depending on the train, so
 * there is no map to write and a regional leg is matched on its STATION.
 */
const LONG_DISTANCE = new Set(['ICE', 'IC', 'EC'])

/** The shape `scripts/build-delay-table.py` writes. German keys are its keys. */
export interface RawDelayTable {
	von: string
	bis: string
	quelle: string
	lizenz: string
	minBeobachtungen: number
	puenktlichUnterMinuten: number
	felder: string[]
	/** Station -> `<Kategorie><Nummer>` -> packed row. Long distance only. */
	zuege: Record<string, Record<string, string>>
	/** Station -> `<Kategorie>` -> packed row. Long distance only, like `zuege`. */
	basis: Record<string, Record<string, string>>
	/**
	 * Station -> packed row, over every non-long-distance train type there.
	 *
	 * Optional because a table written before this layer existed does not carry
	 * it, and an app updated ahead of its data must degrade to `nicht bewertbar`
	 * rather than throw on every regional leg.
	 */
	nahverkehr?: Record<string, string>
	/**
	 * The last `tage` days, carrying ONLY the rows that disagree with the season
	 * layer above (see `diverging` in the build script).
	 *
	 * A miss here is meaningful rather than empty: it says the recent window
	 * looks like the season one, so the season figure stands. Optional for the
	 * same reason `nahverkehr` is - a table written before this layer existed
	 * must leave the app on the season figures rather than throwing.
	 */
	aktuell?: {
		tage: number
		/** Last day in the window, "YYYY-MM-DD". The UI states it rather than "heute". */
		bis: string
		minBeobachtungen: number
		felder: string[]
		zuege: Record<string, Record<string, string>>
		basis: Record<string, Record<string, string>>
		nahverkehr?: Record<string, string>
	}
}

/** What the three layers of one window look like, so the walk is written once. */
interface Layers {
	zuege: Record<string, Record<string, string>>
	basis: Record<string, Record<string, string>>
	nahverkehr?: Record<string, string>
}

export interface DelayTable {
	/** First and last month of the window, as "YYYY-MM". */
	from: string
	to: string
	/** Who the data belongs to. CC BY 4.0 requires this to be visible. */
	source: string
	licence: string
	/** DB's own punctuality threshold, so the UI can state it rather than imply it. */
	punctualUnderMinutes: number
	/** The floor below which a row was not written at all. */
	minObservations: number
	/**
	 * The record for one END of a leg - `from` for the departure station, `to`
	 * for the arrival station.
	 *
	 * Which end matters is the caller's question, not this table's: a change
	 * needs the feeder's record at its ARRIVAL and the connecting train's at its
	 * DEPARTURE, and those are two different stations on two different legs.
	 */
	lookup (leg: Leg, end: 'from' | 'to'): DelayRecord | null
	/** Length of the recent window in days, or null when the table has none. */
	recentDays: number | null
	/** Exclusive end of the recent window, "YYYY-MM-DD", or null. */
	recentUntil: string | null
	/** The recent layer's own, lower observation floor, or null. */
	recentMinObservations: number | null
	/**
	 * The recent window's row for this leg end, or null.
	 *
	 * Null means "the last `recentDays` days agree with the season window" - not
	 * "unknown". Only disagreeing rows are shipped.
	 */
	recent (leg: Leg, end: 'from' | 'to'): RecentRecord | null
	/**
	 * How late this leg end typically is, preferring the recent window when it
	 * has something different to say. Null when neither window has a row.
	 */
	lateness (leg: Leg, end: 'from' | 'to'): Lateness | null
}

/**
 * Unpack one row.
 *
 * Base36 rather than a JSON array because the shipped table has a 600 KB
 * ceiling and plain arrays remain materially larger than the packed table for the same
 * content. The departure-side p90 was dropped after the fit weighted it at
 * 0.001956 - see `scripts/build-delay-table.py`.
 *
 * A row with the wrong field count returns null rather than a partly-filled
 * record: a table that has drifted from its builder must not quietly produce
 * plausible numbers.
 */
const unpack = (packed: string, expected: number): number[] | null => {
	const parts = packed.split('.')
	if (parts.length !== expected) {
		return null
	}
	const values = parts.map(part => Number.parseInt(part, 36))
	return values.some(value => !Number.isFinite(value)) ? null : values
}

export const decodeRow = (packed: string): DelayRow | null => {
	const values = unpack(packed, FIELDS.length)
	if (!values) {
		return null
	}
	const [arrivalPunctualPercent, arrivalP90Minutes, arrivalMedianMinutes,
		departurePunctualPercent, cancelledPercent, observations] = values
	return {
		arrivalPunctualPercent,
		arrivalP90Minutes,
		arrivalMedianMinutes,
		departurePunctualPercent,
		cancelledPercent,
		observations,
	}
}

/** Unpack one row of the recent layer, which carries three fields, not six. */
export const decodeRecentRow = (packed: string): RecentRow | null => {
	const values = unpack(packed, RECENT_FIELDS.length)
	if (!values) {
		return null
	}
	const [arrivalMedianMinutes, arrivalPunctualPercent, observations] = values
	return { arrivalMedianMinutes, arrivalPunctualPercent, observations }
}

/**
 * The train layer's key for a leg, or null when there cannot be one.
 *
 * Uses DB's `kategorie`, not `produktGattung`. A Nightjet is EC_IC by product
 * group and NJ by category, and the open dataset is keyed by category.
 */
export const delayKey = (leg: Leg): string | null => {
	if (!leg.category || !leg.number) {
		return null
	}
	return `${leg.category}${leg.number}`
}

/**
 * The station id both layers are keyed by.
 *
 * The open dataset zero-pads EVA numbers to eight digits and the fare API does
 * not, so the ids are compared without leading zeros.
 */
const stationKey = (leg: Leg, end: 'from' | 'to'): string | null => {
	const eva = (end === 'from' ? leg.fromExtId : leg.toExtId)?.replace(/^0+/, '')
	return eva || null
}

type WalkResult<T> = { row: T, basis: DelayRecord['basis'] }

/** Decode one layer's packed row, tagged with the layer it came from. */
const decodeLayer = <T>(
	packed: string | undefined, decode: (packed: string) => T | null, basis: DelayRecord['basis'],
): WalkResult<T> | null => {
	if (!packed) {
		return null
	}
	const row = decode(packed)
	return row ? { row, basis } : null
}

/**
 * Walk one window's three layers for one leg end.
 *
 * Written once and used by both windows, because the fallback order is the
 * load-bearing part and two copies of it would drift.
 */
const walk = <T>(
	layers: Layers, leg: Leg, end: 'from' | 'to', decode: (packed: string) => T | null,
): WalkResult<T> | null => {
	const eva = stationKey(leg, end)
	if (!eva) {
		return null
	}

	const key = delayKey(leg)
	const own = key ? layers.zuege[eva]?.[key] : undefined

	// A long-distance train we have no row for falls back to its category at
	// that station.
	const category = leg.category ? layers.basis[eva]?.[leg.category] : undefined

	// A regional leg falls back to that station's regional record, because its
	// category cannot be matched at all (see LONG_DISTANCE above). Guarded on
	// the category so an unknown ICE never inherits the regional average -
	// those are different populations and the figure would be a fiction.
	//
	// There is still NO national fallback behind this. A station absent from
	// the data - a replacement-bus stop, typically - stays unscoreable, and
	// the app says so rather than printing a generic number next to a price.
	const regional = leg.category && !LONG_DISTANCE.has(leg.category)
		? layers.nahverkehr?.[eva]
		: undefined

	return decodeLayer(own, decode, 'train')
		?? decodeLayer(category, decode, 'category')
		?? decodeLayer(regional, decode, 'regional')
}

export const createDelayTable = (raw: RawDelayTable): DelayTable => {
	const recentLayers = raw.aktuell

	const lookup = (leg: Leg, end: 'from' | 'to'): DelayRecord | null => {
		const found = walk(raw, leg, end, decodeRow)
		return found && { ...found.row, basis: found.basis }
	}

	const recent = (leg: Leg, end: 'from' | 'to'): RecentRecord | null => {
		if (!recentLayers) {
			return null
		}
		const found = walk(recentLayers, leg, end, decodeRecentRow)
		return found && { ...found.row, basis: found.basis }
	}

	return {
		from: raw.von,
		to: raw.bis,
		source: raw.quelle,
		licence: raw.lizenz,
		punctualUnderMinutes: raw.puenktlichUnterMinuten,
		minObservations: raw.minBeobachtungen,
		recentDays: recentLayers?.tage ?? null,
		recentUntil: recentLayers?.bis ?? null,
		recentMinObservations: recentLayers?.minBeobachtungen ?? null,
		lookup,
		recent,
		lateness (leg, end) {
			// The recent row wins when there is one, BECAUSE there is one: the
			// build ships a recent row only where it disagrees with the season
			// figure by at least 5 points or 3 minutes. Its absence is the
			// statement "these 30 days look like the season", not a gap.
			const fresh = recentLayers && recent(leg, end)
			if (fresh && recentLayers) {
				return {
					minutes: fresh.arrivalMedianMinutes,
					observations: fresh.observations,
					basis: fresh.basis,
					window: 'recent',
					days: recentLayers.tage,
					until: recentLayers.bis,
				}
			}
			const season = lookup(leg, end)
			return season && {
				minutes: season.arrivalMedianMinutes,
				observations: season.observations,
				basis: season.basis,
				window: 'season',
				from: raw.von,
				to: raw.bis,
			}
		},
	}
}

let pending: Promise<DelayTable> | null = null

/**
 * The shipped table, fetched at most once per app run.
 *
 * The promise itself is cached rather than the result, so two day details
 * opened in the same tick share one chunk load instead of racing.
 */
export const loadDelayTable = (): Promise<DelayTable> => {
	pending ??= import('../data/delays.json')
		.then(module => createDelayTable(module.default as unknown as RawDelayTable))
	return pending
}
