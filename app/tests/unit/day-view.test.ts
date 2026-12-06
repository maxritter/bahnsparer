import { describe, expect, it } from 'vitest'
import {
	comparisonExtensions, comparisonPage, maskComparisonCells, missingComparisonDays,
	prepareComparisonCells, type ComparisonRange,
} from '../../src/lib/day-view.js'
import { daysInRange } from '../../src/lib/calendar.js'
import type { CalendarCell } from '../../src/lib/types.js'

const range: ComparisonRange = { from: '2026-10-01', until: '2026-10-14' }
const loaded = (): CalendarCell[] => daysInRange(range.from, range.until).map(isoDay => ({
	isoDay, past: false, resolved: true, price: 29.99,
}))

describe('day comparison', () => {
	it('keeps existing prices and converts former padding into unrequested days', () => {
		const cells = [...loaded(), { isoDay: '2026-10-15', past: true }]
		const next = prepareComparisonCells(cells, { ...range, until: '2026-10-31' }, '2026-09-11')
		expect(next.find(cell => cell.isoDay === '2026-10-01')?.price).toBe(29.99)
		expect(next.find(cell => cell.isoDay === '2026-10-15')).toMatchObject({ past: false })
		expect(next.find(cell => cell.isoDay === '2026-10-15')?.resolved).not.toBe(true)
		expect(cells.at(-1)?.past).toBe(true)
	})
	it('asks only the five missing weekend days when extending October', () => {
		const end = { ...range, until: '2026-10-31' }
		expect(missingComparisonDays(loaded(), end, [5, 6], { today: '2026-09-11' })).toEqual([
			'2026-10-17', '2026-10-18', '2026-10-24', '2026-10-25', '2026-10-31',
		])
	})
	it('does not retry an empty answer, but does retry failed and unrequested days', () => {
		const cells: CalendarCell[] = [
			{ isoDay: '2026-10-01', past: false, resolved: true, price: null },
			{ isoDay: '2026-10-02', past: false, failed: true },
			{ isoDay: '2026-10-03', past: false },
		]
		expect(missingComparisonDays(cells, { ...range, until: '2026-10-03' }, [0, 1, 2, 3, 4, 5, 6], { today: '2026-09-11' }))
			.toEqual(['2026-10-02', '2026-10-03'])
	})
	it('honours today, return-day floor and sale horizon', () => {
		expect(missingComparisonDays([], range, [0, 1, 2, 3, 4, 5, 6], { today: '2026-10-07', horizon: '2026-10-09', minDay: '2026-10-08' }))
			.toEqual(['2026-10-08', '2026-10-09'])
	})
	it('never exposes more than 14 real calendar days, including a month boundary', () => {
		const full = { from: '2026-12-20', until: '2027-01-19' }
		const cells = prepareComparisonCells([], full, '2026-12-01')
		for (const anchor of ['2026-12-20', '2027-01-08', '2027-01-19']) {
			const page = comparisonPage(cells, full, anchor)
			expect(daysInRange(page.from, page.until).length).toBeLessThanOrEqual(14)
			expect(page.cells.filter(cell => !cell.past).length).toBeLessThanOrEqual(14)
			expect(page.from <= anchor && page.until >= anchor).toBe(true)
		}
	})
	it('removes excluded weekdays from prices without destroying raw data', () => {
		const original = loaded()
		const masked = maskComparisonCells(original, [5, 6])
		expect(masked.filter(cell => typeof cell.price === 'number')).toHaveLength(4)
		expect(masked[0]).toMatchObject({ skipped: true, isCheapest: false })
		expect(original[0].price).toBe(29.99)
	})
	it('offers bounded extensions without raising the search form cap', () => {
		expect(comparisonExtensions(range, null)).toEqual([
			{ kind: 'next', until: '2026-10-28' }, { kind: 'month', until: '2026-10-31' },
		])
		expect(comparisonExtensions({ ...range, until: '2026-10-31' }, null)).toEqual([])
		expect(comparisonExtensions(range, '2026-10-17')).toEqual([{ kind: 'next', until: '2026-10-17' }])
		expect(comparisonExtensions({ from: '2026-12-20', until: '2027-01-02' }, null))
			.toEqual([{ kind: 'next', until: '2027-01-16' }])
	})
})
