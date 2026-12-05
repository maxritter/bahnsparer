// Scan orchestration: how many requests a search costs, and the guarantee that
// changing a filter never costs another one. The request budget is the scarce
// resource in this product, so these are correctness tests, not perf tests.

import { describe, expect, it, vi } from 'vitest'
import {
	addDays, applyFilters, buildGrid, gridSpan, MAX_RANGE_DAYS, scanCalendar, todayInBerlin, weekdayIndex,
} from '../../src/lib/calendar.js'
import { defaultFareOptions, noFilters, type Connection, type DayFares, type FareFilters } from '../../src/lib/types.js'
import type { DbApi } from '../../src/lib/db-api.js'

const OPTIONS = defaultFareOptions()

/**
 * Every scan below pins its window to tomorrow.
 *
 * Without a `startDay`, `buildGrid` aligns to the CURRENT week's Monday, so a
 * one-week grid run on a Sunday is seven past days and nothing is scanned -
 * these tests then failed on the weekday rather than on the code. Pinning the
 * start makes them say the same thing every day of the week.
 */
const SCAN_START = addDays(todayInBerlin(), 1)

const connection = (over: Partial<Connection> = {}): Connection => ({
	departure: '2026-08-19T06:00:00Z',
	arrival: '2026-08-19T10:00:00Z',
	durationMs: 4 * 3600_000,
	changes: 0,
	price: 40,
	legs: [{ line: 'ICE 1', product: 'ICE', from: 'A', to: 'B', departure: '', arrival: '', fromPlatform: null, toPlatform: null, direction: null, amenities: [], occupancy: null, cancelled: false }],
	stopovers: [],
	occupancy: null,
	notices: [],
	hasPartialPrice: false,
	cancelled: false,
	...over,
})

/** Every day returns the same set of connections. */
const apiWith = (connections: Connection[]): DbApi => ({
	locations: vi.fn(),
	journeysAt: vi.fn(),
	bestPriceForDay: vi.fn(async (_from, _to, isoDay): Promise<DayFares> => ({
		isoDay,
		messages: [],
		lastBookableDay: null,
		intervals: [{ from: '', to: '', price: 40, isBest: false, partial: false, connections }],
	})),
})

describe('scanCalendar', () => {
	describe('deliberately requested days', () => {
		const scan = {
			from: 'a', to: 'b', weeks: 2, options: OPTIONS, spacingMs: 0,
			startDay: '2026-09-14', untilDay: '2026-09-27', now: new Date('2026-09-11T10:00:00Z'),
		}

		it('queues only the requested dates once and leaves the other days untouched', async () => {
			const api = apiWith([connection()])
			const onCell = vi.fn()
			const onProgress = vi.fn()
			const result = await scanCalendar(api, {
				...scan, onlyDays: ['2026-09-15', '2026-09-18', '2026-09-15', '2026-09-30'], onCell, onProgress,
			})
			expect(vi.mocked(api.bestPriceForDay).mock.calls.map(call => call[2])).toEqual(['2026-09-15', '2026-09-18'])
			expect(result.requested).toBe(2)
			expect(onProgress.mock.calls.map(call => call.slice(0, 2))).toEqual([[0, 2], [1, 2], [2, 2]])
			expect(onCell.mock.calls.map(call => call[0].isoDay)).toEqual(['2026-09-15', '2026-09-18'])
			for (const cell of result.cells.filter(cell => !['2026-09-15', '2026-09-18'].includes(cell.isoDay))) {
				expect(cell.pending).toBeUndefined()
				expect(cell.resolved).toBeUndefined()
				expect(cell.failed).toBeUndefined()
				expect(cell.price).toBeUndefined()
			}
		})

		it('spends no requests for an empty explicit selection', async () => {
			const api = apiWith([connection()])
			const result = await scanCalendar(api, { ...scan, onlyDays: [] })
			expect(api.bestPriceForDay).not.toHaveBeenCalled()
			expect(result.requested).toBe(0)
			expect(result.cells.every(cell => !cell.pending && !cell.resolved && !cell.failed)).toBe(true)
		})

		it('keeps past and excluded weekday gates even for explicitly requested or cached dates', async () => {
			const api = apiWith([connection()])
			const result = await scanCalendar(api, {
				...scan, startDay: '2026-09-07', untilDay: '2026-09-20', weekdays: [5, 6],
				onlyDays: ['2026-09-10', '2026-09-12', '2026-09-13', '2026-09-14'],
				cached: {
					'2026-09-10': { price: 10, durationMs: null, changes: null, partial: false, intervals: [] },
					'2026-09-14': { price: 10, durationMs: null, changes: null, partial: false, intervals: [] },
				},
			})
			expect(vi.mocked(api.bestPriceForDay).mock.calls.map(call => call[2])).toEqual(['2026-09-12', '2026-09-13'])
			expect(result.cells.find(cell => cell.isoDay === '2026-09-10')?.past).toBe(true)
			expect(result.cells.find(cell => cell.isoDay === '2026-09-14')?.skipped).toBe(true)
			expect(result.cells.filter(cell => cell.past || cell.skipped).every(cell => !cell.resolved && !cell.failed)).toBe(true)
		})

		it('restores cached days outside the explicit selection without requesting them', async () => {
			const api = apiWith([connection()])
			const result = await scanCalendar(api, {
				...scan, onlyDays: ['2026-09-14', '2026-09-16'],
				cached: {
					'2026-09-14': { price: 20, durationMs: null, changes: null, partial: false, intervals: [] },
					'2026-09-15': { price: 25, durationMs: null, changes: null, partial: false, intervals: [] },
				},
			})
			expect(vi.mocked(api.bestPriceForDay).mock.calls.map(call => call[2])).toEqual(['2026-09-16'])
			expect(result.cells.filter(cell => cell.fromCache).map(cell => cell.isoDay)).toEqual(['2026-09-14', '2026-09-15'])
			expect(result.requested).toBe(1)
		})

		it('distinguishes a failed request, an empty resolved day and an unrequested day', async () => {
			const api = apiWith([])
			vi.mocked(api.bestPriceForDay).mockResolvedValue({ isoDay: '2026-09-15', intervals: [], messages: [], lastBookableDay: null })
			vi.mocked(api.bestPriceForDay).mockRejectedValueOnce(new Error('unavailable'))
			const onCell = vi.fn()
			const result = await scanCalendar(api, { ...scan, onlyDays: ['2026-09-14', '2026-09-15'], onCell })
			const failed = result.cells.find(cell => cell.isoDay === '2026-09-14')
			expect(failed).toMatchObject({ failed: true, pending: false })
			expect(failed?.resolved).not.toBe(true)
			expect(onCell).toHaveBeenCalledWith(expect.objectContaining({ isoDay: '2026-09-14', failed: true, pending: false }))
			expect(result.cells.find(cell => cell.isoDay === '2026-09-15')).toMatchObject({ resolved: true, failed: false, price: null })
			const unrequested = result.cells.find(cell => cell.isoDay === '2026-09-16')
			expect(unrequested?.failed).toBeUndefined()
			expect(unrequested?.resolved).toBeUndefined()
			expect(result.errors).toHaveLength(1)
		})

		it('does not mark queued days cancelled before their request as failed', async () => {
			const api = apiWith([connection()])
			const signal = { aborted: false }
			const result = await scanCalendar(api, {
				...scan, onlyDays: ['2026-09-14', '2026-09-15'], concurrency: 1, signal,
				onCell: () => { signal.aborted = true },
			})
			expect(vi.mocked(api.bestPriceForDay).mock.calls.map(call => call[2])).toEqual(['2026-09-14'])
			const cancelled = result.cells.find(cell => cell.isoDay === '2026-09-15')
			expect(cancelled?.pending).toBe(false)
			expect(cancelled?.failed).not.toBe(true)
			expect(cancelled?.resolved).not.toBe(true)
		})
	})

	it('issues exactly one request per future day', async () => {
		const api = apiWith([connection()])
		const result = await scanCalendar(api, {
			from: 'a', to: 'b', weeks: 2, options: OPTIONS, spacingMs: 0, startDay: SCAN_START,
		})
		// Two weeks of grid, minus whatever is already past this week.
		expect(api.bestPriceForDay).toHaveBeenCalledTimes(result.requested)
		expect(result.requested).toBeGreaterThan(0)
		expect(result.requested).toBeLessThanOrEqual(14)
	})

	it('never requests a past day', async () => {
		const api = apiWith([connection()])
		const result = await scanCalendar(api, { from: 'a', to: 'b', weeks: 1, options: OPTIONS, spacingMs: 0, startDay: SCAN_START })
		const requestedDays = (api.bestPriceForDay as ReturnType<typeof vi.fn>).mock.calls.map(call => call[2])
		const pastDays = result.cells.filter(cell => cell.past).map(cell => cell.isoDay)
		for (const day of pastDays) expect(requestedDays).not.toContain(day)
	})

	/**
	 * The one change in this area that LOWERS the request bill.
	 *
	 * Fourteen consecutive days hold exactly two of each weekday, so a
	 * Saturday-and-Sunday search is four requests whatever day the test runs on -
	 * the assertion is exact rather than an upper bound on purpose.
	 */
	it('spends nothing on a weekday the traveller ruled out', async () => {
		const api = apiWith([connection()])
		const span = gridSpan(
			{ kind: 'range', from: SCAN_START, to: addDays(SCAN_START, MAX_RANGE_DAYS - 1) },
			todayInBerlin(),
		)
		const result = await scanCalendar(api, {
			from: 'a', to: 'b', options: OPTIONS, spacingMs: 0,
			weeks: span.weeks, startDay: span.from, untilDay: span.until,
			weekdays: [5, 6],
		})

		expect(result.requested).toBe(4)
		expect(api.bestPriceForDay).toHaveBeenCalledTimes(4)
		const requestedDays = (api.bestPriceForDay as ReturnType<typeof vi.fn>).mock.calls.map(call => call[2])
		expect(requestedDays.every(day => weekdayIndex(day as string) >= 5)).toBe(true)
	})

	it('still scans every day when no weekday was ruled out', async () => {
		const api = apiWith([connection()])
		const span = gridSpan(
			{ kind: 'range', from: SCAN_START, to: addDays(SCAN_START, MAX_RANGE_DAYS - 1) },
			todayInBerlin(),
		)
		const result = await scanCalendar(api, {
			from: 'a', to: 'b', options: OPTIONS, spacingMs: 0,
			weeks: span.weeks, startDay: span.from, untilDay: span.until,
		})
		expect(result.requested).toBe(MAX_RANGE_DAYS)
	})

	it('keeps the interval data so later views need no request', async () => {
		const api = apiWith([connection()])
		const result = await scanCalendar(api, { from: 'a', to: 'b', weeks: 1, options: OPTIONS, spacingMs: 0, startDay: SCAN_START })
		const priced = result.cells.filter(cell => !cell.past)
		expect(priced.every(cell => Array.isArray(cell.intervals))).toBe(true)
	})

	it('reports progress per day as it resolves', async () => {
		const seen: string[] = []
		const api = apiWith([connection()])
		await scanCalendar(api, {
			from: 'a', to: 'b', weeks: 1, options: OPTIONS, spacingMs: 0, startDay: SCAN_START,
			onCell: cell => seen.push(cell.isoDay),
		})
		expect(seen.length).toBeGreaterThan(0)
		expect(new Set(seen).size).toBe(seen.length)
	})

	it('asks for a named travel day before its surrounding context', async () => {
		const api = apiWith([connection()])
		const priorityDay = addDays(SCAN_START, 3)
		// Two weeks, not one. `buildGrid` starts at the Monday of SCAN_START's own
		// week, so a one-week grid ends on that Sunday - and from Wednesday onwards
		// SCAN_START + 3 falls past it. The scan then correctly asks for the
		// nearest day it does cover, and the assertion failed on the weekday rather
		// than on the code. Two weeks always contains SCAN_START + 3, because
		// SCAN_START is at most six days after the Monday the grid starts on.
		await scanCalendar(api, {
			from: 'a', to: 'b', weeks: 2, options: OPTIONS, spacingMs: 0,
			startDay: SCAN_START, priorityDay, concurrency: 1,
		})
		const requestedDays = (api.bestPriceForDay as ReturnType<typeof vi.fn>).mock.calls.map(call => call[2])
		// Both halves matter: that the named day was scanned at all, and that it
		// went first. Without the first, a nearest-neighbour hit would pass again.
		expect(requestedDays).toContain(priorityDay)
		expect(requestedDays[0]).toBe(priorityDay)
	})

	it('announces a scan before its first day resolves', async () => {
		const progress: Array<[number, number]> = []
		const api = apiWith([connection()])
		await scanCalendar(api, {
			from: 'a', to: 'b', weeks: 1, options: OPTIONS, spacingMs: 0, startDay: SCAN_START,
			onProgress: (done, total) => progress.push([done, total]),
		})

		expect(progress[0]?.[0]).toBe(0)
		expect(progress[0]?.[1]).toBeGreaterThan(0)
		expect(progress.at(-1)).toEqual([progress[0]?.[1], progress[0]?.[1]])
	})

	it('applies filters during the scan', async () => {
		const api = apiWith([connection({ durationMs: 9 * 3600_000, price: 10 })])
		const result = await scanCalendar(api, {
			from: 'a', to: 'b', weeks: 1, options: OPTIONS, spacingMs: 0, startDay: SCAN_START,
			filters: { ...noFilters(), maxDurationHours: 4 },
		})
		expect(result.priced).toBe(0)
		expect(result.cheapest).toBeNull()
	})

	it('survives a failing day without losing the rest', async () => {
		let calls = 0
		const api: DbApi = {
			locations: vi.fn(),
			journeysAt: vi.fn(),
			bestPriceForDay: vi.fn(async (_f, _t, isoDay): Promise<DayFares> => {
				calls++
				if (calls === 1) throw new Error('upstream hiccup')
				return { isoDay, messages: [], lastBookableDay: null, intervals: [{ from: '', to: '', price: 30, isBest: false, partial: false, connections: [connection({ price: 30 })] }] }
			}),
		}
		// Two weeks, not one: this is the only scan here that spends its FIRST
		// day on the error and then asserts a later day still priced, so it
		// needs at least two scannable days. `SCAN_START` pins the window to
		// tomorrow, but a one-week grid run on a SATURDAY has exactly one day
		// left in it - the error ate the only request and `priced` was 0. That
		// failed one day in seven; measured across all seven weekdays, two
		// weeks leaves at least eight.
		const result = await scanCalendar(api, { from: 'a', to: 'b', weeks: 2, options: OPTIONS, spacingMs: 0, startDay: SCAN_START })
		expect(result.errors).toHaveLength(1)
		expect(result.priced).toBeGreaterThan(0)
	})
})

describe('applyFilters', () => {
	it('recomputes prices without issuing any request', async () => {
		const api = apiWith([
			connection({ durationMs: 2 * 3600_000, price: 50 }),
			connection({ durationMs: 9 * 3600_000, price: 20 }),
		])
		const result = await scanCalendar(api, { from: 'a', to: 'b', weeks: 1, options: OPTIONS, spacingMs: 0, startDay: SCAN_START })
		const requestsAfterScan = (api.bestPriceForDay as ReturnType<typeof vi.fn>).mock.calls.length

		// Unfiltered, the 20 EUR nine-hour connection wins.
		expect(result.cheapest).toBe(20)

		const quickOnly: FareFilters = { ...noFilters(), maxDurationHours: 4 }
		const filtered = applyFilters(result.cells, quickOnly)

		// Now the two-hour 50 EUR connection is the only candidate...
		expect(filtered.filter(cell => typeof cell.price === 'number').every(cell => cell.price === 50)).toBe(true)
		// ...and no further request was made to work that out.
		expect((api.bestPriceForDay as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(requestsAfterScan)
	})

	it('re-marks the cheapest day after filtering', async () => {
		const api: DbApi = {
			locations: vi.fn(),
			journeysAt: vi.fn(),
			bestPriceForDay: vi.fn(async (_f, _t, isoDay): Promise<DayFares> => ({
				isoDay,
				messages: [],
				lastBookableDay: null,
				intervals: [{
					from: '', to: '', price: null, isBest: false,
					connections: isoDay.endsWith('9')
						? [connection({ price: 15, durationMs: 9 * 3600_000 })]
						: [connection({ price: 25, durationMs: 2 * 3600_000 })],
				}],
			})),
		}
		const result = await scanCalendar(api, { from: 'a', to: 'b', weeks: 2, options: OPTIONS, spacingMs: 0, startDay: SCAN_START })
		const filtered = applyFilters(result.cells, { ...noFilters(), maxDurationHours: 4 })
		const cheapestCells = filtered.filter(cell => cell.isCheapest)
		expect(cheapestCells.length).toBeGreaterThan(0)
		// The 15 EUR days took nine hours and are now excluded, so 25 wins.
		expect(cheapestCells.every(cell => cell.price === 25)).toBe(true)
	})

	it('leaves past cells alone', async () => {
		const api = apiWith([connection()])
		const result = await scanCalendar(api, { from: 'a', to: 'b', weeks: 2, options: OPTIONS, spacingMs: 0, startDay: SCAN_START })
		const filtered = applyFilters(result.cells, { ...noFilters(), maxDurationHours: 4 })
		for (const cell of filtered.filter(c => c.past)) {
			expect(cell.price ?? null).toBeNull()
		}
	})
})

describe('days restored from the stored summary', () => {
	const summary = (isoDay: string, price: number) => ({
		[isoDay]: {
			price,
			durationMs: 4 * 3600_000,
			changes: 0,
			partial: false,
			intervals: [{ from: '', to: '', price, isBest: true, partial: false }],
		},
	})

	it('fills the grid without a request and marks itself as coming from cache', async () => {
		const api = apiWith([connection()])
		// Same pin as the scan below, or the cached keys describe a different
		// week than the grid being filled and nothing is restored.
		const grid = buildGrid(1, SCAN_START)
		const future = grid.filter(cell => !cell.past).map(cell => cell.isoDay)
		const cached = future.reduce((all, isoDay) => ({ ...all, ...summary(isoDay, 19.9) }), {})

		const result = await scanCalendar(api, { from: 'a', to: 'b', weeks: 1, options: OPTIONS, spacingMs: 0, startDay: SCAN_START, cached })

		expect(api.bestPriceForDay).not.toHaveBeenCalled()
		expect(result.requested).toBe(0)
		expect(result.cheapest).toBe(19.9)
		expect(result.cells.filter(cell => cell.fromCache)).toHaveLength(future.length)
	})

	it('is not blanked by a filter it has no data to answer', async () => {
		// A summary keeps no connections, so a duration filter has nothing to
		// measure. Dropping the day would empty the month; keeping the unfiltered
		// price and saying so is the honest behaviour.
		const api = apiWith([connection()])
		// Same pin as the scan below, or the cached keys describe a different
		// week than the grid being filled and nothing is restored.
		const grid = buildGrid(1, SCAN_START)
		const future = grid.filter(cell => !cell.past).map(cell => cell.isoDay)
		const cached = future.reduce((all, isoDay) => ({ ...all, ...summary(isoDay, 19.9) }), {})
		const result = await scanCalendar(api, { from: 'a', to: 'b', weeks: 1, options: OPTIONS, spacingMs: 0, startDay: SCAN_START, cached })

		const filtered = applyFilters(result.cells, { ...noFilters(), maxDurationHours: 1 })
		expect(filtered.filter(cell => cell.price === 19.9)).toHaveLength(future.length)
	})
})

/**
 * The context a grid cell carries beyond its price.
 *
 * Both values ride in the same `tagesbestpreis` response the price comes from,
 * so they cost no request. They describe the connection the PRICE belongs to -
 * "the day is empty" would be false, because a day holds six intervals with six
 * different trains.
 */
describe('occupancy and disruption on a grid cell', () => {
	const busy = connection({ price: 40, occupancy: { first: 1, second: 3 } })
	const broken = connection({ price: 30, disruption: 'HOCH' as const })

	const scanOne = async (connections: Connection[], filters: FareFilters = noFilters()) => {
		const result = await scanCalendar(apiWith(connections), {
			from: 'a', to: 'b', weeks: 2, options: OPTIONS, spacingMs: 0, startDay: SCAN_START, filters,
		})
		return result.cells.find(cell => cell.resolved) as (typeof result.cells)[number]
	}

	it('carries the expected occupancy of the cheapest connection, for the searched class', async () => {
		const cell = await scanOne([busy])
		expect(cell.occupancy).toBe(3)
	})

	it('carries DB severity when DB reports one, and null when it does not', async () => {
		expect((await scanOne([broken])).disruption).toBe('HOCH')
		expect((await scanOne([connection({ price: 40 })])).disruption).toBeNull()
	})

	it('reports unknown occupancy as 0 rather than inventing a level', async () => {
		const cell = await scanOne([connection({ price: 40, occupancy: null })])
		expect(cell.occupancy).toBe(0)
	})

	it('follows the connection a filter change picks, without another request', async () => {
		const api = apiWith([busy, connection({ price: 55, occupancy: { first: 1, second: 1 } })])
		const scanned = await scanCalendar(api, {
			from: 'a', to: 'b', weeks: 2, options: OPTIONS, spacingMs: 0, startDay: SCAN_START,
		})
		const calls = (api.bestPriceForDay as ReturnType<typeof vi.fn>).mock.calls.length
		// Cheapest overall is the busy 40 EUR train.
		expect(scanned.cells.find(cell => cell.resolved)?.occupancy).toBe(3)

		const quiet = applyFilters(scanned.cells, { ...noFilters(), maxOccupancy: 1 }, false)
		const cell = quiet.find(item => item.resolved)
		expect(cell?.price).toBe(55)
		expect(cell?.occupancy).toBe(1)
		expect((api.bestPriceForDay as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls)
	})

	it('says unknown for a day restored from a legacy summary, never "no disruption"', async () => {
		// A summary written before this feature existed carries neither value.
		// Reading its absence as an all-clear is the failure this guards - so the
		// day is pinned into the grid rather than hoped for, and the connection
		// behind the API is disrupted, which the restored cell must NOT report.
		const day = addDays(todayInBerlin(), 3)
		const restored = await scanCalendar(apiWith([broken]), {
			from: 'a', to: 'b', weeks: 2, options: OPTIONS, spacingMs: 0, startDay: day,
			cached: { [day]: { price: 30, durationMs: null, changes: null, partial: false, intervals: [] } },
		})
		const cell = restored.cells.find(item => item.isoDay === day)
		expect(cell?.fromCache).toBe(true)
		expect(cell?.disruption ?? null).toBeNull()
		expect(cell?.occupancy ?? null).toBeNull()
	})

	it('restores both values when the summary carries them', async () => {
		const day = addDays(todayInBerlin(), 3)
		const restored = await scanCalendar(apiWith([broken]), {
			from: 'a', to: 'b', weeks: 2, options: OPTIONS, spacingMs: 0, startDay: day,
			cached: {
				[day]: {
					price: 30, durationMs: null, changes: null, partial: false, intervals: [],
					occupancy: 4, disruption: 'HOCH',
				},
			},
		})
		const cell = restored.cells.find(item => item.isoDay === day)
		expect(cell?.occupancy).toBe(4)
		expect(cell?.disruption).toBe('HOCH')
	})
})
