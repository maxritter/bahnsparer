// Tests for the analysis that produces the figures a story would quote. These
// numbers are the product, so an assertion here is checked against a worked
// example computed by hand, never against what the implementation happens to do.

import { describe, expect, it } from 'vitest'
import {
	byFilter, byHorizon, byPriceBand, coversFullDay, despike, headline, median,
	nightsObserved, observedHours, repricingByHour, seriesStats,
} from '../../scripts/volatility/analyze.ts'
import type { Sample } from '../../scripts/volatility/types.ts'

const HOUR = 3_600_000

/** Build a series of samples for one journey under one scenario. */
const series = (
	prices: (number | null)[],
	{ filter = 'ice_direct_midday', origin = 'München Hbf', dest = 'Hamburg Hbf',
		travelDay = '2026-08-18', horizon = 7 as number | null, durSeconds = 23_760 as number | null } = {},
): Sample[] => prices.map((p, i) => ({
	ts: new Date(i * HOUR).toISOString(), tsEpoch: i * HOUR,
	origin, dest, travelDay, filter,
	minPrice: p, ok: p !== null, error: p === null ? '503' : null,
	buckets: null, horizon, daysUntil: horizon, durSeconds, changes: 0,
}))

describe('seriesStats', () => {
	it('computes swing, changes and the biggest single jump from a worked example', () => {
		// 40, 40, 60, 55 -> min 40, max 60, swing 20, mean 48,75.
		// Changes: 40->40 none, 40->60 yes, 60->55 yes = 2. Biggest jump 20.
		const [s] = seriesStats(series([40, 40, 60, 55]))
		expect(s.n).toBe(4)
		expect(s.min).toBe(40)
		expect(s.max).toBe(60)
		expect(s.swing).toBe(20)
		expect(s.mean).toBe(48.75)
		expect(s.changes).toBe(2)
		expect(s.biggestJump).toBe(20)
		expect(s.swingPercent).toBe(41)
	})

	it('keeps first and last in sample order, not sorted order', () => {
		const [s] = seriesStats(series([99, 30, 61]))
		expect(s.first).toBe(99)
		expect(s.last).toBe(61)
	})

	it('ignores failed samples rather than treating a gap as a price', () => {
		// A 503 must not become a change or drag the minimum down.
		const [s] = seriesStats(series([50, null, 50]))
		expect(s.n).toBe(2)
		expect(s.changes).toBe(0)
		expect(s.swing).toBe(0)
	})

	it('reports a flat series as zero swing and zero changes', () => {
		const [s] = seriesStats(series([42, 42, 42]))
		expect(s.swing).toBe(0)
		expect(s.changes).toBe(0)
		expect(s.biggestJump).toBe(0)
	})

	it('reports the journey duration behind the cheapest observation', () => {
		const [s] = seriesStats(series([80, 60], { durSeconds: 23_760 }))
		expect(s.cheapestDurationHours).toBe(6.6)
	})

	it('separates scenarios for the same journey', () => {
		const stats = seriesStats([
			...series([100, 120], { filter: 'ice_direct_midday' }),
			...series([18, 18], { filter: 'best' }),
		])
		expect(stats).toHaveLength(2)
		expect(stats.find(s => s.filter === 'best')?.swing).toBe(0)
		expect(stats.find(s => s.filter === 'ice_direct_midday')?.swing).toBe(20)
	})

	it('sorts the most volatile series first, which is what the dashboard leads on', () => {
		const stats = seriesStats([
			...series([50, 52], { travelDay: '2026-09-01' }),
			...series([50, 90], { travelDay: '2026-08-18' }),
		])
		expect(stats[0].travelDay).toBe('2026-08-18')
	})
})

describe('aggregates', () => {
	const samples = [
		...series([100, 140], { filter: 'ice_direct_midday', horizon: 7, travelDay: '2026-08-18' }),
		...series([95, 135], { filter: 'ice_direct_midday', horizon: 7, travelDay: '2026-08-19' }),
		...series([18, 18], { filter: 'best', horizon: 56, travelDay: '2026-10-06' }),
	]
	const stats = seriesStats(samples)

	it('groups by scenario, so the premium one can be compared with the cheap one', () => {
		const rows = byFilter(stats, 2)
		const premium = rows.find(r => r.label === 'ice_direct_midday')
		const cheap = rows.find(r => r.label === 'best')
		expect(premium?.series).toBe(2)
		expect(premium?.meanSwing).toBe(40)
		expect(premium?.sharePercentMoved).toBe(100)
		expect(cheap?.meanSwing).toBe(0)
		expect(cheap?.sharePercentMoved).toBe(0)
	})

	it('groups by booking horizon', () => {
		const rows = byHorizon(stats, 2).filter(r => r.series > 0)
		expect(rows.map(r => r.label)).toEqual(['+7 d', '+56 d'])
	})

	it('groups by price band', () => {
		const rows = byPriceBand(stats, 2).filter(r => r.series > 0)
		expect(rows.map(r => r.label)).toContain('unter 25 EUR')
		expect(rows.some(r => r.label === '80-120 EUR' || r.label === 'ueber 120 EUR')).toBe(true)
	})

	it('excludes series with too few observations rather than reporting noise', () => {
		const thin = seriesStats(series([100]))
		expect(byFilter(thin, 5)[0].series).toBe(0)
		expect(byFilter(thin, 5)[0].meanSwing).toBeNull()
	})
})

describe('headline', () => {
	const samples = [
		...series([100, 140], { travelDay: '2026-08-18' }),
		...series([50, 52, 54, 56], { travelDay: '2026-09-01' }),
	]

	it('counts only priced observations and distinct journeys', () => {
		const h = headline(seriesStats(samples), samples)
		expect(h.observations).toBe(6)
		expect(h.journeys).toBe(2)
	})

	it('names the biggest swing and the most frequently repriced separately', () => {
		// 2026-08-18 swings 40 once; 2026-09-01 swings 6 but moves three times.
		const h = headline(seriesStats(samples), samples)
		expect(h.mostVolatile?.travelDay).toBe('2026-08-18')
		expect(h.mostRepriced?.travelDay).toBe('2026-09-01')
		expect(h.mostRepriced?.changes).toBe(3)
	})

	it('reports no headline series while nothing has moved yet', () => {
		// Early in a run every swing is 0. "Schwankte zwischen 79,99 und 79,99"
		// reads as a result when it is the absence of one.
		const flat = [...series([80, 80, 80], { travelDay: '2026-08-18' })]
		const h = headline(seriesStats(flat), flat)
		expect(h.mostVolatile).toBeNull()
		expect(h.mostRepriced).toBeNull()
	})

	it('reports the observation span in hours', () => {
		const h = headline(seriesStats(samples), samples)
		expect(h.hoursCovered).toBe(3)
	})

	it('survives an empty database', () => {
		const h = headline([], [])
		expect(h.observations).toBe(0)
		expect(h.mostVolatile).toBeNull()
		expect(h.hoursCovered).toBeNull()
	})
})

describe('median', () => {
	it('averages the middle pair for an even count', () => {
		expect(median([1, 2, 3, 4])).toBe(2.5)
		expect(median([3, 1, 2])).toBe(2)
	})
})

describe('watcherAdvantage - the study\'s central figure', () => {
	it('is the mean price minus the lowest price seen', () => {
		// 100, 100, 100, 60 -> mean 90, min 60, advantage 30. Someone who looked
		// once would on average have met 90; a watcher books the 60.
		const [s] = seriesStats(series([100, 100, 100, 60]))
		expect(s.mean).toBe(90)
		expect(s.watcherAdvantage).toBe(30)
	})

	it('is zero for a price that never moved, so a flat series claims nothing', () => {
		const [s] = seriesStats(series([42, 42, 42]))
		expect(s.watcherAdvantage).toBe(0)
	})

	it('never exceeds the swing, because the mean cannot be below the maximum', () => {
		const [s] = seriesStats(series([40, 60, 55, 90]))
		expect(s.watcherAdvantage).toBeLessThanOrEqual(s.swing as number)
	})

	it('aggregates across series and lands in the headline', () => {
		const samples = [
			...series([100, 100, 100, 60], { travelDay: '2026-08-18' }),
			...series([50, 50, 50, 50], { travelDay: '2026-08-19' }),
		]
		const stats = seriesStats(samples)
		// One series gains 30, the other 0 -> mean 15.
		expect(byFilter(stats, 2)[0].meanWatcherAdvantage).toBe(15)
		const h = headline(stats, samples, 2)
		expect(h.meanWatcherAdvantage).toBe(15)
		expect(h.sharePercentMoved).toBe(50)
	})

	it('reports null rather than 0 when no series is long enough to judge', () => {
		const h = headline(seriesStats(series([100])), series([100]), 5)
		expect(h.meanWatcherAdvantage).toBeNull()
		expect(h.sharePercentMoved).toBeNull()
	})
})

describe('despike - the filter that keeps a headline checkable', () => {
	it('removes a single-sample spike that reverts', () => {
		// The real case: 47,99 five times, 6,99 once, 47,99 again. That 6,99 was
		// producing a 41 EUR headline swing off one unreplicated reading.
		const { values, removed } = despike([47.99, 47.99, 6.99, 47.99, 47.99])
		expect(values).toEqual([47.99, 47.99, 47.99, 47.99, 47.99])
		expect(removed).toBe(1)
	})

	it('leaves a real step untouched - a price that moves and stays', () => {
		const { values, removed } = despike([40, 40, 60, 60, 60])
		expect(values).toEqual([40, 40, 60, 60, 60])
		expect(removed).toBe(0)
	})

	it('leaves a monotone drift untouched', () => {
		const { values, removed } = despike([10, 20, 30, 40])
		expect(values).toEqual([10, 20, 30, 40])
		expect(removed).toBe(0)
	})

	it('leaves a peak that does NOT revert - two ordinary repricings', () => {
		// 40 -> 60 -> 55 is a rise then a dip, not a bad reading. A plain median
		// filter would flatten it and understate the movement being measured.
		const { values, removed } = despike([40, 40, 60, 55])
		expect(values).toEqual([40, 40, 60, 55])
		expect(removed).toBe(0)
	})

	it('cannot filter the endpoints, which have only one neighbour', () => {
		const { values } = despike([99, 50, 50])
		expect(values[0]).toBe(99)
	})

	it('passes series too short to judge straight through', () => {
		expect(despike([5, 9])).toEqual({ values: [5, 9], removed: 0 })
		expect(despike([])).toEqual({ values: [], removed: 0 })
	})
})

describe('seriesStats after despiking', () => {
	it('does not let a one-sample spike create a swing or two repricings', () => {
		const [s] = seriesStats(series([47.99, 47.99, 6.99, 47.99, 47.99]))
		expect(s.swing).toBe(0)
		expect(s.changes).toBe(0)
		expect(s.spikes).toBe(1)
		expect(s.watcherAdvantage).toBe(0)
	})

	it('keeps the raw extremes visible so the filter can be audited', () => {
		const [s] = seriesStats(series([47.99, 47.99, 6.99, 47.99, 47.99]))
		expect(s.rawMin).toBe(6.99)
		expect(s.rawMax).toBe(47.99)
		expect(s.min).toBe(47.99)
	})

	it('still reports a genuine step in full', () => {
		const [s] = seriesStats(series([40, 40, 60, 60]))
		expect(s.swing).toBe(20)
		expect(s.changes).toBe(1)
		expect(s.spikes).toBe(0)
	})
})

describe('observedHours - the guard on any repricing-clock claim', () => {
	const at = (isoTimes: string[]): Sample[] => isoTimes.map((iso, i) => ({
		ts: iso, tsEpoch: Date.parse(iso), origin: 'A', dest: 'B', travelDay: '2026-08-18',
		filter: 'best', minPrice: 50 + i, ok: true, error: null,
		buckets: null, horizon: 7, daysUntil: 7, durSeconds: null, changes: 0,
	}))

	it('reports only the hours actually sampled, in Berlin time', () => {
		// 08:00 and 09:00 UTC in August are 10:00 and 11:00 in Berlin.
		expect(observedHours(at(['2026-08-11T08:00:00Z', '2026-08-11T09:00:00Z']))).toEqual([10, 11])
	})

	it('knows a partial day is not a full one', () => {
		// This is exactly the state the real run was in when every observed change
		// fell between 10:00 and 14:00 - a sampling window, not a finding.
		expect(coversFullDay(at(['2026-08-11T08:00:00Z', '2026-08-11T12:00:00Z']))).toBe(false)
	})

	it('recognises a full day once every hour has been seen', () => {
		const day = Array.from({ length: 24 }, (_, h) =>
			`2026-08-11T${String(h).padStart(2, '0')}:30:00Z`)
		expect(coversFullDay(at(day))).toBe(true)
	})

	it('counts nights, so one nightly batch is not mistaken for a pattern', () => {
		// 21:30 UTC = 23:30 Berlin, and 01:30 UTC = 03:30 Berlin the next morning -
		// the SAME night. The real run covered all 24 hours but only one night, and
		// found 104 of 375 repricings in a single hour; calling that a recurring
		// batch on one occurrence would be the overclaim this guards.
		expect(nightsObserved(at(['2026-08-11T21:30:00Z', '2026-08-12T01:30:00Z']))).toBe(1)
	})

	it('counts two separate nights as two', () => {
		expect(nightsObserved(at(['2026-08-11T21:30:00Z', '2026-08-12T21:30:00Z']))).toBe(2)
	})

	it('ignores daytime samples entirely', () => {
		// 10:00 UTC = 12:00 Berlin - no night covered at all.
		expect(nightsObserved(at(['2026-08-11T10:00:00Z']))).toBe(0)
	})
})

describe('repricingByHour', () => {
	/** Samples at explicit UTC instants, so the Berlin conversion is testable. */
	const at = (isoTimes: string[], prices: number[]): Sample[] => isoTimes.map((iso, i) => ({
		ts: iso, tsEpoch: Date.parse(iso),
		origin: 'A', dest: 'B', travelDay: '2026-08-18', filter: 'best',
		minPrice: prices[i], ok: true, error: null,
		buckets: null, horizon: 7, daysUntil: 7, durSeconds: null, changes: 0,
	}))

	it('returns 24 hours, all zero when nothing changed', () => {
		const rows = repricingByHour(at(['2026-08-11T10:00:00Z', '2026-08-11T11:00:00Z'], [50, 50]))
		expect(rows).toHaveLength(24)
		expect(rows.every(r => r.changes === 0)).toBe(true)
	})

	it('counts a change at the hour the NEW price was first seen, in Berlin time', () => {
		// 01:00 UTC in August is 03:00 in Berlin (CEST, UTC+2). A repricing at 3am
		// is the argument that no traveller catches these by hand.
		const rows = repricingByHour(at(['2026-08-11T00:00:00Z', '2026-08-11T01:00:00Z'], [50, 80]))
		expect(rows[3].changes).toBe(1)
		expect(rows.reduce((sum, r) => sum + r.changes, 0)).toBe(1)
	})

	it('counts each series separately rather than across journeys', () => {
		const a = at(['2026-08-11T08:00:00Z', '2026-08-11T09:00:00Z'], [50, 60])
		const b = at(['2026-08-11T08:00:00Z', '2026-08-11T09:00:00Z'], [70, 90])
			.map(s => ({ ...s, travelDay: '2026-08-19' }))
		// 09:00 UTC = 11:00 Berlin, one change from each of the two series.
		expect(repricingByHour([...a, ...b])[11].changes).toBe(2)
	})
})
