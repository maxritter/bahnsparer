import { describe, expect, it } from 'vitest'
import {
	addDays, berlinOffsetMs, buildGrid, clampReturnWindow, clampWindow, daysBetween, daysInRange,
	defaultRange, defaultReturnWindow, gridSpan, markCheapest, MAX_RANGE_DAYS, priceStats, scanDays,
	switchWindowKind, todayInBerlin, upcomingDays, windowFloor, type SearchWindow,
} from '../../src/lib/calendar.js'
import type { CalendarCell } from '../../src/lib/types.js'
import { makeCalendarCell } from '../support/factories.js'

const HOUR = 3600_000

describe('berlinOffsetMs', () => {
	// The Background Runner has no Intl, so this arithmetic replaces
	// Intl.DateTimeFormat entirely. If it drifts, every date in the app drifts.
	it('is +1h in winter and +2h in summer', () => {
		expect(berlinOffsetMs(new Date('2026-01-15T12:00:00Z'))).toBe(HOUR)
		expect(berlinOffsetMs(new Date('2026-07-15T12:00:00Z'))).toBe(2 * HOUR)
	})

	it('switches exactly at 01:00 UTC on the last Sunday in March', () => {
		expect(berlinOffsetMs(new Date('2026-03-29T00:59:59Z'))).toBe(HOUR)
		expect(berlinOffsetMs(new Date('2026-03-29T01:00:00Z'))).toBe(2 * HOUR)
	})

	it('switches back exactly at 01:00 UTC on the last Sunday in October', () => {
		expect(berlinOffsetMs(new Date('2026-10-25T00:59:59Z'))).toBe(2 * HOUR)
		expect(berlinOffsetMs(new Date('2026-10-25T01:00:00Z'))).toBe(HOUR)
	})

	it('tracks the moving transition date across years', () => {
		// 2027: last Sunday in March is the 28th, in October the 31st.
		expect(berlinOffsetMs(new Date('2027-03-28T00:59:59Z'))).toBe(HOUR)
		expect(berlinOffsetMs(new Date('2027-03-28T01:00:00Z'))).toBe(2 * HOUR)
		expect(berlinOffsetMs(new Date('2027-10-31T01:00:00Z'))).toBe(HOUR)
	})

	it('agrees with Intl for every hour of a year', () => {
		// Intl is unavailable in the runner but correct here, so it is the oracle.
		const oracle = new Intl.DateTimeFormat('en-CA', {
			timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
		})
		let mismatches = 0
		for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += HOUR) {
			const at = new Date(t)
			if (todayInBerlin(at) !== oracle.format(at)) mismatches++
		}
		expect(mismatches).toBe(0)
	})
})

describe('todayInBerlin', () => {
	it('reports the next day once Berlin has passed midnight but UTC has not', () => {
		// 23:30 UTC on 5 July is 01:30 on 6 July in Berlin.
		expect(todayInBerlin(new Date('2026-07-05T23:30:00Z'))).toBe('2026-07-06')
	})

	it('still reports the current day just before Berlin midnight', () => {
		expect(todayInBerlin(new Date('2026-07-05T21:30:00Z'))).toBe('2026-07-05')
	})
})

describe('addDays', () => {
	it('crosses month and year boundaries', () => {
		expect(addDays('2026-01-31', 1)).toBe('2026-02-01')
		expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
		expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
	})

	it('is unaffected by the DST transition day', () => {
		expect(addDays('2026-03-28', 1)).toBe('2026-03-29')
		expect(addDays('2026-03-29', 1)).toBe('2026-03-30')
	})
})

describe('buildGrid', () => {
	it('starts on the Monday of the week containing the first day', () => {
		// 2026-08-05 is a Wednesday.
		const grid = buildGrid(2, '2026-08-05', { today: '2026-08-05' })
		expect(grid[0].isoDay).toBe('2026-08-03')
		expect(grid).toHaveLength(14)
	})

	// DB's tagesbestpreis returns zero intervals for the current day on every
	// route tested - Sparpreise are not sold for same-day travel. Fetching today
	// therefore spends a request that can never yield a fare, and then reports
	// the day as missing, which reads as a failure.
	it('marks today unfetchable along with the days before it', () => {
		const grid = buildGrid(2, '2026-08-05', { today: '2026-08-05' })
		expect(grid.filter(cell => cell.past).map(cell => cell.isoDay))
			.toEqual(['2026-08-03', '2026-08-04', '2026-08-05'])
		expect(grid.find(cell => cell.isoDay === '2026-08-06')?.past).toBe(false)
	})

	it('still marks today unfetchable when today is a Monday', () => {
		const grid = buildGrid(1, '2026-08-03', { today: '2026-08-03' })
		expect(grid.filter(cell => cell.past).map(cell => cell.isoDay)).toEqual(['2026-08-03'])
		expect(grid.find(cell => cell.isoDay === '2026-08-04')?.past).toBe(false)
	})

	it('keeps today fetchable when the caller explicitly includes it', () => {
		const grid = buildGrid(1, '2026-08-03', { today: '2026-08-03', includeToday: true })
		expect(grid.find(cell => cell.isoDay === '2026-08-03')?.past).toBe(false)
	})

	// A future window must NOT inherit "everything up to the anchor is past".
	// Marking the first day of a chosen month unfetchable would silently drop it
	// from the scan, and the month would open with a blank cell nobody can fill.
	it('keeps a future window fetchable from its very first day', () => {
		const grid = buildGrid(1, '2026-09-01', { until: '2026-09-30', today: '2026-08-05' })
		expect(grid[0].isoDay).toBe('2026-08-31')
		expect(grid.find(cell => cell.isoDay === '2026-08-31')?.past).toBe(true)
		expect(grid.find(cell => cell.isoDay === '2026-09-01')?.past).toBe(false)
	})

	it('excludes days past the end of the window', () => {
		const grid = buildGrid(2, '2026-09-01', { until: '2026-09-06', today: '2026-08-05' })
		expect(grid.find(cell => cell.isoDay === '2026-09-06')?.past).toBe(false)
		expect(grid.find(cell => cell.isoDay === '2026-09-07')?.past).toBe(true)
	})

	/**
	 * A weekday the traveller cannot travel on is bookable and simply not asked
	 * about, which is a different fact from `past` - so it gets its own flag. Were
	 * it folded into `past`, the grid would call a bookable day unbookable and
	 * erase the visual distinction between skipped and unavailable.
	 */
	describe('with only some weekdays selected', () => {
		// 2026-09-07 is a Monday, so this grid is exactly Mo 07-09 to So 13-09.
		const week = (weekdays: number[]): CalendarCell[] =>
			buildGrid(1, '2026-09-07', { today: '2026-08-05', weekdays })

		it('marks the other weekdays skipped rather than past', () => {
			const grid = week([5, 6])
			expect(grid.filter(cell => cell.skipped === true).map(cell => cell.isoDay))
				.toEqual(['2026-09-07', '2026-09-08', '2026-09-09', '2026-09-10', '2026-09-11'])
			expect(grid.every(cell => cell.past === false)).toBe(true)
		})

		it('leaves the selected weekdays untouched', () => {
			const grid = week([5, 6])
			const weekend = grid.filter(cell => cell.isoDay >= '2026-09-12')
			expect(weekend.map(cell => cell.isoDay)).toEqual(['2026-09-12', '2026-09-13'])
			expect(weekend.every(cell => cell.skipped === undefined)).toBe(true)
		})

		// A day already outside the window is not "skipped by choice" - saying both
		// would make the grid claim the traveller excluded a day DB never sold.
		it('never marks an unfetchable day skipped as well', () => {
			const grid = buildGrid(1, '2026-08-03', { today: '2026-08-05', weekdays: [5, 6] })
			expect(grid.filter(cell => cell.past).every(cell => cell.skipped === undefined)).toBe(true)
		})

		it('treats every weekday as selected when none is named', () => {
			expect(buildGrid(1, '2026-09-07', { today: '2026-08-05' }).some(cell => cell.skipped)).toBe(false)
			expect(week([0, 1, 2, 3, 4, 5, 6]).some(cell => cell.skipped)).toBe(false)
		})
	})
})

describe('scanDays', () => {
	// The figure the search form promises before the traveller commits to it, so
	// it has to be the same number the scan then spends.
	it('counts the days a span will actually ask DB about', () => {
		const span = { anchor: '2026-09-07', from: '2026-09-07', until: '2026-10-04', weeks: 4 }
		expect(scanDays(span, null)).toBe(28)
		expect(scanDays(span, [5, 6])).toBe(8)
		expect(scanDays(span, [0])).toBe(4)
		expect(scanDays(span, [])).toBe(0)
	})
})

describe('gridSpan', () => {
	/**
	 * A range is the traveller's own first and last possible departure day, so
	 * what matters is that the grid covers exactly those days - no fewer, or the
	 * search silently answers a narrower question, and no more, because every
	 * extra day is another request.
	 */
	describe('a range', () => {
		it('covers exactly the days between the two ends', () => {
			expect(gridSpan({ kind: 'range', from: '2026-08-10', to: '2026-08-16' }, { today: '2026-08-05' }))
				.toEqual({ anchor: '2026-08-10', from: '2026-08-10', until: '2026-08-16', weeks: 1 })
		})

		it('grows a row when the range straddles a Monday', () => {
			// 2026-08-14 is a Friday, so a nine-day range runs into the next week.
			expect(gridSpan({ kind: 'range', from: '2026-08-14', to: '2026-08-22' }, { today: '2026-08-05' }).weeks).toBe(2)
		})

		it('renders every day it claims to cover, across a year of start days', () => {
			for (let offset = 1; offset <= 365; offset += 7) {
				const from = addDays('2026-01-02', offset)
				const to = addDays(from, 13)
				const span = gridSpan({ kind: 'range', from, to }, { today: '2026-01-01' })
				const grid = buildGrid(span.weeks, span.from, { until: span.until, today: '2026-01-01' })
				expect(grid.some(cell => cell.isoDay === span.until), from).toBe(true)
				expect(grid.filter(cell => !cell.past), from).toHaveLength(14)
			}
		})

		it('allows a flexible range to start today', () => {
			expect(gridSpan({ kind: 'range', from: '2026-08-05', to: '2026-08-09' }, { today: '2026-08-05' }).from)
				.toBe('2026-08-05')
		})

		it('caps at two weeks, however far the second date is typed', () => {
			// The cap is the request budget: 14 days is 14 requests one way and 28
			// for a round trip, which is already the most one tap spends.
			const span = gridSpan({ kind: 'range', from: '2026-08-10', to: '2027-03-01' }, { today: '2026-08-05' })
			expect(span.until).toBe('2026-08-23')
			expect(daysBetween(span.from, span.until) + 1).toBe(MAX_RANGE_DAYS)
		})

		it('stops at the last day DB is selling', () => {
			const span = gridSpan(
				{ kind: 'range', from: '2026-08-10', to: '2026-09-06' },
				{ today: '2026-08-05', horizon: '2026-08-20' },
			)
			expect(span.until).toBe('2026-08-20')
		})

		it('does not invert its own window when the ends are the wrong way round', () => {
			// Reachable through a stale stored window or a hand-edited date field.
			const span = gridSpan({ kind: 'range', from: '2026-08-20', to: '2026-08-10' }, { today: '2026-08-05' })
			expect(span.until).toBe('2026-08-20')
			expect(span.weeks).toBeGreaterThanOrEqual(1)
		})
	})

	/**
	 * A named travel day. The traveller asked about ONE date; the neighbours are
	 * context, and the request budget is what makes them affordable - so the
	 * count of days actually fetched is the thing worth asserting.
	 */
	describe('a named day', () => {
		it('covers the day plus three either side', () => {
			const span = gridSpan({ kind: 'day', day: '2026-08-20' }, { today: '2026-08-05' })
			expect(span.from).toBe('2026-08-17')
			expect(span.until).toBe('2026-08-23')
		})

		it('spends seven requests, not twenty-eight', () => {
			const span = gridSpan({ kind: 'day', day: '2026-08-20' }, { today: '2026-08-05' })
			const grid = buildGrid(span.weeks, span.from, { until: span.until, today: '2026-08-05' })
			expect(grid.filter(cell => !cell.past)).toHaveLength(7)
		})

		/*
		 * "Wenn ich weiss, dass ich an einem bestimmten Tag fahren muss, dann
		 * brauche ich den Preisvergleich fuer drei Tage davor und drei Tage
		 * danach nicht" - reported 2026-08-19. Six of the seven requests were
		 * spent on fares that traveller could not book.
		 */
		it('covers the named day alone when the comparison is switched off', () => {
			const span = gridSpan({ kind: 'day', day: '2026-08-20' }, { today: '2026-08-05', contextDays: 0 })
			expect(span.from).toBe('2026-08-20')
			expect(span.until).toBe('2026-08-20')
		})

		it('spends ONE request with the comparison off', () => {
			const span = gridSpan({ kind: 'day', day: '2026-08-20' }, { today: '2026-08-05', contextDays: 0 })
			const grid = buildGrid(span.weeks, span.from, { until: span.until, today: '2026-08-05' })
			expect(grid.filter(cell => !cell.past)).toHaveLength(1)
		})

		it('still honours the return floor with the comparison off', () => {
			const span = gridSpan(
				{ kind: 'day', day: '2026-08-20' },
				{ today: '2026-08-05', notBefore: '2026-08-25', contextDays: 0 },
			)
			expect(span.from).toBe('2026-08-25')
			expect(span.until).toBe('2026-08-25')
		})

		/*
		 * The return leg's floor.
		 *
		 * Clamping the WINDOW is not enough: the named-day span spreads
		 * DAY_CONTEXT either side afterwards, which reaches back past the
		 * outbound again. Those days cost a request each and can never be part
		 * of the trip, so the traveller watches the scan crawl through them and
		 * land on a dash.
		 */
		it('never starts before the day the outbound leaves', () => {
			const span = gridSpan({ kind: 'day', day: '2026-08-22' }, { today: '2026-08-05', notBefore: '2026-08-20' })
			expect(span.from).toBe('2026-08-20')
			expect(span.until).toBe('2026-08-25')
		})

		it('allows coming back on the outbound day itself', () => {
			const span = gridSpan({ kind: 'day', day: '2026-08-20' }, { today: '2026-08-05', notBefore: '2026-08-20' })
			expect(span.from).toBe('2026-08-20')
		})

		it('spends no request on a day before the outbound', () => {
			const span = gridSpan({ kind: 'day', day: '2026-08-22' }, { today: '2026-08-05', notBefore: '2026-08-20' })
			const grid = buildGrid(span.weeks, span.from, { until: span.until, today: '2026-08-05' })
			const fetched = grid.filter(cell => !cell.past).map(cell => cell.isoDay)
			expect(fetched.filter(day => day < '2026-08-20')).toEqual([])
			expect(fetched).toHaveLength(6)
		})

		/*
		 * The floor has to be the outbound's own day, not its grid's first day -
		 * a named outbound already starts DAY_CONTEXT earlier, so passing the
		 * span's `from` leaves exactly the gap this whole floor exists to close.
		 * Measured in the browser against the real API before this was caught.
		 */
		it('takes its floor from the outbound window, not the outbound grid', () => {
			const outbound: SearchWindow = { kind: 'day', day: '2026-08-20' }
			const outSpan = gridSpan(outbound, { today: '2026-08-05' })
			expect(outSpan.from).toBe('2026-08-17')

			const wired = gridSpan({ kind: 'day', day: '2026-08-22' }, { today: '2026-08-05', notBefore: windowFloor(outbound) })
			expect(wired.from).toBe('2026-08-20')

			const naive = gridSpan({ kind: 'day', day: '2026-08-22' }, { today: '2026-08-05', notBefore: outSpan.from })
			expect(naive.from).toBe('2026-08-19')
		})

		it('always contains the day that was asked about', () => {
			// Across a whole month of anchor dates, including the ones whose window
			// straddles a Monday boundary and a month end.
			for (let offset = 1; offset <= 40; offset++) {
				const day = addDays('2026-08-05', offset)
				const span = gridSpan({ kind: 'day', day }, { today: '2026-08-05' })
				const grid = buildGrid(span.weeks, span.from, { until: span.until, today: '2026-08-05' })
				const cell = grid.find(item => item.isoDay === day)
				expect(cell, day).toBeDefined()
				expect(cell?.past, day).toBe(false)
			}
		})

		it('includes today as context for a nearby named day', () => {
			const span = gridSpan({ kind: 'day', day: '2026-08-06' }, { today: '2026-08-05' })
			expect(span.from).toBe('2026-08-05')
			const grid = buildGrid(span.weeks, span.from, {
				until: span.until, today: '2026-08-05', includeToday: true,
			})
			expect(grid.filter(cell => !cell.past).map(cell => cell.isoDay))
				.toEqual(['2026-08-05', '2026-08-06', '2026-08-07', '2026-08-08', '2026-08-09'])
		})

		it('stops at the last day DB is selling', () => {
			// Naming the final bookable day would otherwise spend three more
			// requests on days that are guaranteed to come back empty - and twice
			// that with a return trip. The horizon is only known after a scan has
			// reported it, so it is optional.
			const span = gridSpan({ kind: 'day', day: '2026-12-12' }, { today: '2026-08-05', horizon: '2026-12-12' })
			expect(span.until).toBe('2026-12-12')
			const grid = buildGrid(span.weeks, span.from, { until: span.until, today: '2026-08-05' })
			expect(grid.filter(cell => !cell.past)).toHaveLength(4)
		})

		it('is unaffected by a horizon beyond its own reach', () => {
			const span = gridSpan({ kind: 'day', day: '2026-08-20' }, { today: '2026-08-05', horizon: '2026-12-12' })
			expect(span.until).toBe('2026-08-23')
		})

		it('does not invert its own window for a date in the past', () => {
			// Reachable through a stale stored window or a hand-edited date field.
			// A negative span would make `weeks` zero and render nothing at all.
			const span = gridSpan({ kind: 'day', day: '2026-07-01' }, { today: '2026-08-05' })
			expect(span.weeks).toBeGreaterThanOrEqual(1)
			expect(daysBetween(span.from, span.until)).toBeGreaterThanOrEqual(0)
		})
	})
})

describe('window arithmetic', () => {
	describe('defaultRange', () => {
		it('starts tomorrow and runs the requested number of weeks', () => {
			expect(defaultRange(2, '2026-08-05')).toEqual({ kind: 'range', from: '2026-08-06', to: '2026-08-19' })
		})

		it('never opens on a window the search would immediately clip', () => {
			const opening = defaultRange(52, '2026-08-05')
			expect(opening.kind).toBe('range')
			if (opening.kind !== 'range') return
			expect(daysBetween(opening.from, opening.to) + 1).toBe(MAX_RANGE_DAYS)
		})
	})

	describe('clampWindow', () => {
		it('pulls a day inside the sales window at both ends', () => {
			expect(clampWindow({ kind: 'day', day: '2026-08-01' }, '2026-08-06', '2026-12-12'))
				.toEqual({ kind: 'day', day: '2026-08-06' })
			expect(clampWindow({ kind: 'day', day: '2027-03-01' }, '2026-08-06', '2026-12-12'))
				.toEqual({ kind: 'day', day: '2026-12-12' })
		})

		it('caps a range at two weeks', () => {
			expect(clampWindow({ kind: 'range', from: '2026-08-10', to: '2026-11-01' }, '2026-08-06', null))
				.toEqual({ kind: 'range', from: '2026-08-10', to: '2026-08-23' })
		})

		// Identity matters: the clamp runs in an effect that writes state back, so
		// a fresh object every render would re-render forever.
		it('returns the same object when nothing needs changing', () => {
			const window: SearchWindow = { kind: 'range', from: '2026-08-10', to: '2026-08-16' }
			expect(clampWindow(window, '2026-08-06', '2026-12-12')).toBe(window)
		})
	})

	describe('switchWindowKind', () => {
		it('keeps the chosen day when a fixed date becomes a range', () => {
			expect(switchWindowKind({ kind: 'day', day: '2026-09-14' }, 'range', 2, null))
				.toEqual({ kind: 'range', from: '2026-09-14', to: '2026-09-27' })
		})

		it('keeps the first day when a range becomes a fixed date', () => {
			expect(switchWindowKind({ kind: 'range', from: '2026-09-14', to: '2026-09-27' }, 'day', 2, null))
				.toEqual({ kind: 'day', day: '2026-09-14' })
		})

		it('leaves a window that is already the requested kind untouched', () => {
			const window: SearchWindow = { kind: 'day', day: '2026-09-14' }
			expect(switchWindowKind(window, 'day', 2, null)).toBe(window)
		})
	})

	describe('defaultReturnWindow', () => {
		it('offers a week away for a named travel day', () => {
			expect(defaultReturnWindow({ kind: 'day', day: '2026-09-14' }, null))
				.toEqual({ kind: 'day', day: '2026-09-21' })
		})

		it('shifts a whole range by the same week', () => {
			expect(defaultReturnWindow({ kind: 'range', from: '2026-09-14', to: '2026-09-20' }, null))
				.toEqual({ kind: 'range', from: '2026-09-21', to: '2026-09-27' })
		})

		it('does not propose a return DB has not opened for sale', () => {
			expect(defaultReturnWindow({ kind: 'day', day: '2026-12-10' }, '2026-12-12'))
				.toEqual({ kind: 'day', day: '2026-12-12' })
		})
	})

	describe('clampReturnWindow', () => {
		it('pushes a return that would leave before the outbound', () => {
			expect(clampReturnWindow({ kind: 'day', day: '2026-09-14' }, { kind: 'day', day: '2026-09-10' }))
				.toEqual({ kind: 'day', day: '2026-09-14' })
		})

		// A same-day return is a real trip, so the floor is the outbound day
		// itself rather than the day after it.
		it('allows a return on the day of departure', () => {
			const sameDay: SearchWindow = { kind: 'day', day: '2026-09-14' }
			expect(clampReturnWindow({ kind: 'day', day: '2026-09-14' }, sameDay)).toBe(sameDay)
		})

		it('moves a range forward without shrinking it below one day', () => {
			expect(clampReturnWindow(
				{ kind: 'range', from: '2026-09-14', to: '2026-09-20' },
				{ kind: 'range', from: '2026-09-01', to: '2026-09-05' },
			)).toEqual({ kind: 'range', from: '2026-09-14', to: '2026-09-14' })
		})
	})
})

describe('upcomingDays', () => {
	// Same reason as buildGrid: today can never carry a Sparpreis, so a watch
	// that checked it would burn one request per run for nothing.
	it('starts tomorrow and runs forward', () => {
		expect(upcomingDays(3, '2026-08-30')).toEqual(['2026-08-31', '2026-09-01', '2026-09-02'])
	})

	it('returns exactly the requested number of days', () => {
		expect(upcomingDays(5, '2026-08-30')).toHaveLength(5)
	})
})

describe('daysInRange', () => {
	it('includes both ends', () => {
		expect(daysInRange('2026-08-30', '2026-09-02'))
			.toEqual(['2026-08-30', '2026-08-31', '2026-09-01', '2026-09-02'])
	})

	it('is a single day when both ends match', () => {
		expect(daysInRange('2026-08-30', '2026-08-30')).toEqual(['2026-08-30'])
	})

	// Guards the loop: `to` before `from` must terminate, not run forever.
	it('is empty when the range runs backwards', () => {
		expect(daysInRange('2026-09-02', '2026-08-30')).toEqual([])
	})

	it('lists exactly the days a scanned span covers', () => {
		const span = gridSpan({ kind: 'range', from: '2026-09-01', to: '2026-09-28' }, { today: '2026-08-05' })
		expect(daysInRange(span.from, span.until)).toHaveLength(MAX_RANGE_DAYS)
	})
})

describe('markCheapest', () => {
	const cell = (isoDay: string, price: number | null): CalendarCell => ({ isoDay, past: false, price })

	it('flags only the lowest-priced day', () => {
		const cells = [cell('2026-08-03', 40), cell('2026-08-04', 25), cell('2026-08-05', 30)]
		expect(markCheapest(cells)).toBe(25)
		expect(cells.map(c => c.isCheapest)).toEqual([false, true, false])
	})

	it('flags every day that ties for cheapest', () => {
		const cells = [cell('2026-08-03', 25), cell('2026-08-04', 25), cell('2026-08-05', 30)]
		markCheapest(cells)
		expect(cells.map(c => c.isCheapest)).toEqual([true, true, false])
	})

	it('returns null and flags nothing when no day has a price', () => {
		const cells = [cell('2026-08-03', null), cell('2026-08-04', null)]
		expect(markCheapest(cells)).toBeNull()
		expect(cells.every(c => c.isCheapest === false)).toBe(true)
	})
})

describe('price bands on awkward distributions', () => {
	const grid = (prices: number[]) =>
		prices.map((price, index) => makeCalendarCell({ isoDay: `2026-08-${String(index + 1).padStart(2, '0')}`, price }))

	it('separates the two modes of a bimodal month', () => {
		// Banding by the VALUE at the 33rd index put 59.99 there and made every
		// day in the month "cheap", so the whole grid rendered one colour.
		const cells = grid([...Array(8).fill(39.99), ...Array(20).fill(59.99)])
		markCheapest(cells)
		const cheap = cells.filter(cell => cell.priceTier === 'cheap')
		expect(cheap).toHaveLength(8)
		expect(cheap.every(cell => cell.price === 39.99)).toBe(true)
		expect(cells.filter(cell => cell.priceTier === 'dear')).toHaveLength(20)
	})

	it('bands a flat month as neither cheap nor dear', () => {
		const cells = grid(Array(10).fill(29.99))
		markCheapest(cells)
		expect(cells.every(cell => cell.priceTier === 'mid')).toBe(true)
	})

	it('still spreads an evenly distributed month across all three bands', () => {
		const cells = grid(Array.from({ length: 30 }, (_, i) => 10 + i))
		markCheapest(cells)
		for (const tier of ['cheap', 'mid', 'dear'] as const) {
			expect(cells.filter(cell => cell.priceTier === tier).length).toBeGreaterThan(0)
		}
	})
})

describe('priceStats', () => {
	const cell = (isoDay: string, price: number | null): CalendarCell =>
		({ isoDay, past: false, price } as CalendarCell)

	it('compares once there are two priced days', () => {
		const stats = priceStats([cell('2026-08-20', 49.99), cell('2026-08-21', 29.99)])
		expect(stats?.cheapest).toBe(29.99)
		expect(stats?.dearest).toBe(49.99)
		expect(stats?.cheapestDay).toBe('2026-08-21')
		expect(stats?.priced).toBe(2)
	})

	/*
	 * Every tile in the strip is a comparison, so one priced day makes all
	 * three the same number: "Guenstigster Tag 49,99 / Typischer Preis 49,99 /
	 * Spanne 49,99-49,99". A named day searched without its neighbours hits
	 * that every time.
	 */
	it('says nothing when a single day carries a price', () => {
		expect(priceStats([cell('2026-08-20', 49.99), cell('2026-08-21', null)])).toBeNull()
	})

	it('says nothing when no day carries a price', () => {
		expect(priceStats([cell('2026-08-20', null)])).toBeNull()
	})
})
