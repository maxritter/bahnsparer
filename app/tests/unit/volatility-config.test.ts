// Tests for loading and validating the experiment definition.
//
// The validation exists because the DB API accepts an unknown product code and
// prices something else rather than rejecting it (bahnsparer-db-api.md), so a
// typo in scenarios.json would produce a run that looks healthy for a week and
// answers a different question. These tests are what make that guarantee real.

import { describe, expect, it } from 'vitest'
import {
	budget, daysUntil, journeysDueOnCycle, loadScenarios, seriesList, travelDate, validateScenarios,
} from '../../scripts/volatility/config.ts'
import type { Scenarios } from '../../scripts/volatility/types.ts'

/** A minimal valid document; each test breaks exactly one thing. */
const valid = (): Record<string, unknown> => ({
	intervalMinutes: 15,
	horizons: [{ days: 7, everyNCycles: 1 }, { days: 28, everyNCycles: 4 }],
	corridors: [{ from: 'A Hbf', to: 'B Hbf', hours: 4 }],
	windows: { all: null, midday: ['10', '13', '16'] },
	profiles: [{
		key: 'ice', products: ['ICE'], maxTransfers: 0,
		series: [{ key: 'ice_midday', window: 'midday', label: 'ICE mittags' }],
	}],
})

const withDoc = (mutate: (d: Record<string, unknown>) => void): (() => Scenarios) => {
	const doc = valid()
	mutate(doc)
	return () => validateScenarios(doc)
}

describe('validateScenarios rejects definitions that would silently mismeasure', () => {
	it('rejects a product code DB does not define', () => {
		// The whole point: DB accepts this and prices something else.
		expect(withDoc(d => {
			(d.profiles as { products: string[] }[])[0].products = ['ICE', 'FERNBUS']
		})).toThrow(/FERNBUS/)
	})

	it('rejects a departure window naming an hour that is not a real bucket', () => {
		expect(withDoc(d => { (d.windows as Record<string, unknown>).odd = ['09'] })).toThrow(/09/)
	})

	it('rejects a series pointing at a window that does not exist', () => {
		expect(withDoc(d => {
			(d.profiles as { series: { window: string }[] }[])[0].series[0].window = 'evening'
		})).toThrow(/evening/)
	})

	it('rejects two series sharing a key, which would merge two scenarios', () => {
		expect(withDoc(d => {
			(d.profiles as { series: unknown[] }[])[0].series.push({ key: 'ice_midday', window: 'all', label: 'dup' })
		})).toThrow(/duplicate series key/)
	})

	it('rejects a duplicate corridor and a self-referencing one', () => {
		expect(withDoc(d => {
			(d.corridors as unknown[]).push({ from: 'A Hbf', to: 'B Hbf', hours: 4 })
		})).toThrow(/duplicate corridor/)
		expect(withDoc(d => {
			(d.corridors as { to: string }[])[0].to = 'A Hbf'
		})).toThrow(/same origin and destination/)
	})

	it('rejects duplicate horizons and a non-positive cadence', () => {
		expect(withDoc(d => { (d.horizons as unknown[]).push({ days: 7, everyNCycles: 2 }) })).toThrow(/duplicate horizon/)
		expect(withDoc(d => { (d.horizons as { everyNCycles: number }[])[0].everyNCycles = 0 })).toThrow(/everyNCycles/)
	})

	it('rejects empty required collections', () => {
		expect(withDoc(d => { d.corridors = [] })).toThrow(/corridors/)
		expect(withDoc(d => { d.profiles = [] })).toThrow(/profiles/)
		expect(withDoc(d => { d.horizons = [] })).toThrow(/horizons/)
	})

	it('accepts the valid document, keeping maxTransfers 0 distinct from null', () => {
		const s = validateScenarios(valid())
		expect(s.profiles[0].maxTransfers).toBe(0)
		const unconstrained = valid()
		;(unconstrained.profiles as { maxTransfers: number | null }[])[0].maxTransfers = null
		expect(validateScenarios(unconstrained).profiles[0].maxTransfers).toBeNull()
	})
})

describe('the shipped scenarios.json', () => {
	it('loads and validates', () => {
		expect(() => loadScenarios()).not.toThrow()
	})

	it('defines a mid-day scenario, which is the one a real traveller books', () => {
		const s = loadScenarios()
		const keys = seriesList(s).map(x => x.key)
		expect(keys).toContain('ice_direct_midday')
		// Every series key is unique, so a filter identifies exactly one scenario.
		expect(new Set(keys).size).toBe(keys.length)
	})

	it('stays within the request rate measured safe over 16 h (216/cycle, zero 429s)', () => {
		const cost = budget(loadScenarios())
		expect(cost.average).toBeLessThanOrEqual(216)
		expect(cost.peak).toBeLessThanOrEqual(400)
	})
})

describe('travel dates and lead time', () => {
	it('derives an absolute travel date from the anchor', () => {
		expect(travelDate('2026-08-11', 7)).toBe('2026-08-18')
		expect(travelDate('2026-08-11', 28)).toBe('2026-09-08')
	})

	it('crosses a month and a year boundary correctly', () => {
		expect(travelDate('2026-12-28', 7)).toBe('2027-01-04')
		expect(travelDate('2026-02-27', 3)).toBe('2026-03-02')
	})

	it('counts whole days to departure', () => {
		expect(daysUntil('2026-08-18', '2026-08-11')).toBe(7)
		expect(daysUntil('2026-08-11', '2026-08-11')).toBe(0)
	})
})

describe('journeysDueOnCycle', () => {
	const s = validateScenarios(valid())
	const anchor = '2026-08-11'
	const today = '2026-08-11'

	it('samples every horizon on cycle 0', () => {
		const due = journeysDueOnCycle(s, anchor, today, 0)
		expect(due.map(j => j.horizon).sort((a, b) => a - b)).toEqual([7, 28])
	})

	it('samples only the every-cycle horizon in between', () => {
		// +28 d has everyNCycles 4, so cycles 1-3 must skip it. This is what keeps
		// the request budget flat as corridors are added.
		for (const cycle of [1, 2, 3]) {
			expect(journeysDueOnCycle(s, anchor, today, cycle).map(j => j.horizon)).toEqual([7])
		}
		expect(journeysDueOnCycle(s, anchor, today, 4).map(j => j.horizon).sort((a, b) => a - b)).toEqual([7, 28])
	})

	it('drops a travel date once it is today or past', () => {
		// Standing on the +7 date itself: that journey is gone, +28 remains.
		const due = journeysDueOnCycle(s, anchor, '2026-08-18', 0)
		expect(due.map(j => j.horizon)).toEqual([28])
	})

	it('crosses every corridor with every due horizon', () => {
		const two = valid()
		;(two.corridors as unknown[]).push({ from: 'C Hbf', to: 'D Hbf', hours: 5 })
		expect(journeysDueOnCycle(validateScenarios(two), anchor, today, 0)).toHaveLength(4)
	})
})

describe('budget', () => {
	it('averages the tiered horizons rather than assuming every cycle is full', () => {
		// 1 corridor x 1 profile x (1/1 + 1/4 horizons) = 1.25 -> 1 average, 2 peak.
		const cost = budget(validateScenarios(valid()))
		expect(cost.peak).toBe(2)
		expect(cost.average).toBeLessThan(cost.peak)
	})
})
