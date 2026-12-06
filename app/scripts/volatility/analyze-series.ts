// Per-series statistics for the price-volatility analysis: grouping samples into
// journeys, despiking and summarising each series. Re-exported by analyze.ts.

import type { Sample } from './types.ts'

/** One journey under one scenario, summarised over the whole collection. */
export interface SeriesStats {
	origin: string
	dest: string
	travelDay: string
	filter: string
	horizon: number | null
	/** Successful, priced observations. */
	n: number
	first: number | null
	last: number | null
	min: number | null
	max: number | null
	mean: number | null
	/** max - min. */
	swing: number | null
	/** swing as a percentage of the mean. */
	swingPercent: number | null
	/** How many times consecutive observations differed. */
	changes: number
	/** Largest single jump between consecutive observations. */
	biggestJump: number | null
	/**
	 * What watching is worth: the mean price minus the lowest price seen.
	 *
	 * This is the study's central figure. Someone who looks up a fare ONCE pays
	 * whatever it happens to be at that moment, and averaged over every moment
	 * they might have looked, that is the mean. Someone whose app watches the
	 * journey books at the low. The difference is the advantage, per journey, and
	 * it is honest only as a statement about this observation window - it is not
	 * a promise, and nobody can book a price that has already gone.
	 */
	watcherAdvantage: number | null
	/** Single-sample spikes the median filter removed. See `despike`. */
	spikes: number
	/** Extremes BEFORE despiking, so the filter's effect stays visible. */
	rawMin: number | null
	rawMax: number | null
	/** Journey time behind the cheapest observation, in hours. */
	cheapestDurationHours: number | null
	firstTs: number | null
	lastTs: number | null
}

export const KEY_SEP = '\u0000'
const key = (s: Sample): string => [s.origin, s.dest, s.travelDay, s.filter].join(KEY_SEP)

export const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length

export const median = (xs: number[]): number => {
	if (!xs.length) {
		return Number.NaN
	}
	const sorted = [...xs].sort((a, b) => a - b)
	const mid = sorted.length >> 1
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * Remove single-sample spikes with a 3-point median filter.
 *
 * ⛔ This is the difference between a figure that survives a journalist checking
 * it and one that collapses. Measured over the first 5 h: Frankfurt - Berlin sat
 * at 47,99 EUR for five samples, read 6,99 EUR for EXACTLY ONE, then returned to
 * 47,99 EUR. A mid-day direct ICE on that route does not cost 6,99 EUR, and that
 * one reading was producing the study's largest headline swing - 41 EUR built on
 * a single unreplicated observation. 14 of 55 moving series carried such a point.
 *
 * A price seen once and never again could not have been booked by anyone, so it
 * is not a price this study should claim. A genuine step - a price that moves and
 * STAYS - passes through untouched, which is what keeps real repricings intact.
 * The raw extremes are still reported beside the filtered ones, so nothing is
 * hidden; they are simply not what a headline is built on.
 */
export const despike = (prices: number[]): { values: number[]; removed: number } => {
	if (prices.length < 3) {
		return { values: [...prices], removed: 0 }
	}
	const values = [...prices]
	let removed = 0
	for (let i = 1; i < prices.length - 1; i++) {
		const before = prices[i - 1], here = prices[i], after = prices[i + 1]
		// Deliberately narrow: the price on BOTH sides must be the same, and this
		// one different. A plain median filter would also flatten 40 -> 60 -> 55,
		// which is two ordinary repricings rather than a bad reading, and smoothing
		// those away would understate exactly what the study is trying to measure.
		// A spike in the last sample cannot be recognised yet; the next cycle
		// settles it.
		if (Math.abs(after - before) <= 0.001 && Math.abs(here - before) > 0.001) {
			values[i] = before
			removed++
		}
	}
	return { values, removed }
}

/** Successful, priced samples grouped per journey and scenario, each in time order. */
export const pricedSeries = (samples: Sample[]): Sample[][] => {
	const groups = new Map<string, Sample[]>()
	for (const s of samples) {
		if (!s.ok || s.minPrice === null) {
			continue
		}
		const k = key(s)
		const list = groups.get(k)
		if (list) {
			list.push(s)
		} else {
			groups.set(k, [s])
		}
	}
	const lists = [...groups.values()]
	for (const list of lists) {
		list.sort((a, b) => a.tsEpoch - b.tsEpoch)
	}
	return lists
}

// A cent of float noise is not a repricing.
export const isRepricing = (before: number, after: number): boolean => Math.abs(after - before) > 0.001

const countChanges = (prices: number[]): { changes: number; biggestJump: number } => {
	let changes = 0
	let biggestJump = 0
	for (let i = 1; i < prices.length; i++) {
		if (isRepricing(prices[i - 1], prices[i])) {
			changes++
			biggestJump = Math.max(biggestJump, Math.abs(prices[i] - prices[i - 1]))
		}
	}
	return { changes, biggestJump }
}

const cheapestOf = (list: Sample[]): Sample =>
	list.reduce((best, s) => ((s.minPrice as number) < (best.minPrice as number) ? s : best), list[0])

const durationHours = (sample: Sample): number | null =>
	sample.durSeconds === null ? null : +(sample.durSeconds / 3600).toFixed(1)

/** One non-empty, time-ordered series summarised. */
const summarise = (list: Sample[]): SeriesStats => {
	const head = list[0]
	const tail = list.at(-1) ?? head
	const raw = list.map(s => s.minPrice as number)
	// Every published figure below is computed on the DESPIKED series: a price
	// that appeared once and reverted was never bookable, so counting it would
	// manufacture both a swing and two repricings out of one bad reading.
	const { values: prices, removed: spikes } = despike(raw)
	const { changes, biggestJump } = countChanges(prices)
	const min = Math.min(...prices)
	const max = Math.max(...prices)
	const avg = mean(prices)
	return {
		origin: head.origin, dest: head.dest, travelDay: head.travelDay, filter: head.filter,
		horizon: head.horizon, n: prices.length,
		first: prices[0], last: prices.at(-1) ?? null,
		min, max, mean: +avg.toFixed(2),
		swing: +(max - min).toFixed(2),
		swingPercent: avg > 0 ? +((max - min) / avg * 100).toFixed(1) : null,
		changes, biggestJump: prices.length > 1 ? +biggestJump.toFixed(2) : null,
		watcherAdvantage: +(avg - min).toFixed(2),
		spikes,
		rawMin: Math.min(...raw), rawMax: Math.max(...raw),
		cheapestDurationHours: durationHours(cheapestOf(list)),
		firstTs: head.tsEpoch, lastTs: tail.tsEpoch,
	}
}

/** Group samples into per-journey-per-scenario series and summarise each. */
export const seriesStats = (samples: Sample[]): SeriesStats[] =>
	pricedSeries(samples)
		.map(summarise)
		.sort((a, b) => (b.swing ?? -1) - (a.swing ?? -1) || b.changes - a.changes)
