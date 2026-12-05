import { describe, expect, it } from 'vitest'
import {
	alertFound, alertPromise, coverage, heldLabel, historyStats, lastMove, rateLabel, sinceLabel,
	watchDayRows, watchGridCells, watchSeries,
} from '../../src/lib/watch-view.js'
import { defaultFareOptions, emptyWatchState, noFilters, type DayObservation, type Watch } from '../../src/lib/types.js'

const TODAY = '2026-08-07'
const DAY = 86400_000

const station = (name: string) => ({ id: `id-${name}`, extId: name, name })

const point = (at: number, price: number): DayObservation => ({
	at,
	price,
	connection: {
		departure: '2026-08-20T09:00:00',
		arrival: '2026-08-20T13:00:00',
		durationMs: 4 * 3600_000,
		changes: 0,
		lines: ['ICE 1000'],
		occupancy: 2,
		disruption: null,
	},
})

const watchWith = (
	dates: string[],
	observations: Record<string, DayObservation[]>,
): Watch => ({
	...emptyWatchState(),
	id: 'w1',
	origin: station('a'),
	destination: station('b'),
	options: defaultFareOptions(),
	filters: noFilters(),
	threshold: null,
	days: dates.length,
	dates,
	createdAt: 0,
	observations,
})

describe('watchDayRows', () => {
	it('lists every watched day, including one the run has not reached', () => {
		const watch = watchWith(['2026-08-20', '2026-08-21'], {
			'2026-08-20': [point(1000, 49.99)],
		})

		const rows = watchDayRows(watch, TODAY)

		// The break: reading Object.keys(observations) instead of watchedDays would
		// drop 21 August entirely, and a day the run simply has not priced yet
		// would look like a day that does not exist.
		expect(rows.map(row => row.isoDay)).toEqual(['2026-08-20', '2026-08-21'])
		expect(rows[1].observation).toBeNull()
	})

	it('marks the cheapest priced day, not the first one', () => {
		const watch = watchWith(['2026-08-20', '2026-08-21', '2026-08-22'], {
			'2026-08-20': [point(1000, 89.99)],
			'2026-08-21': [point(1000, 39.99)],
			'2026-08-22': [point(1000, 59.99)],
		})

		const rows = watchDayRows(watch, TODAY)

		expect(rows.filter(row => row.cheapest).map(row => row.isoDay)).toEqual(['2026-08-21'])
	})

	it('carries the price the day moved away from, not the first one ever seen', () => {
		const watch = watchWith(['2026-08-20'], {
			'2026-08-20': [point(1000, 99.99), point(2000, 69.99), point(3000, 49.99)],
		})

		expect(watchDayRows(watch, TODAY)[0].previousPrice).toBe(69.99)
	})

	it('leaves the previous price unset while a day has only ever shown one', () => {
		const watch = watchWith(['2026-08-20'], { '2026-08-20': [point(1000, 49.99)] })

		expect(watchDayRows(watch, TODAY)[0].previousPrice).toBeNull()
	})
})

describe('lastMove', () => {
	it('says nothing at all while only one price has been seen', () => {
		const watch = watchWith(['2026-08-20'], { '2026-08-20': [point(1000, 49.99)] })

		// Not a delta of zero: nothing has been measured twice, and 0,00 would read
		// as a measurement.
		expect(lastMove(watchSeries(watch, TODAY))).toBeNull()
	})

	it('reports a fall as a negative delta away from the older price', () => {
		const watch = watchWith(['2026-08-20'], {
			'2026-08-20': [point(1000, 69.99), point(5000, 49.99)],
		})

		const move = lastMove(watchSeries(watch, TODAY))

		expect(move).not.toBeNull()
		expect((move as { delta: number }).delta).toBeCloseTo(-20, 5)
		expect((move as { from: number }).from).toBe(69.99)
		expect((move as { at: number }).at).toBe(5000)
	})

	it('follows the window low across days, not one day in isolation', () => {
		const watch = watchWith(['2026-08-20', '2026-08-21'], {
			'2026-08-20': [point(1000, 59.99)],
			'2026-08-21': [point(2000, 39.99)],
		})

		const move = lastMove(watchSeries(watch, TODAY))

		expect((move as { delta: number }).delta).toBeCloseTo(-20, 5)
	})
})

describe('historyStats', () => {
	it('weights the average by how long each price held', () => {
		const start = 0
		const watch = watchWith(['2026-08-20'], {
			'2026-08-20': [point(start, 40), point(start + 10 * DAY, 80)],
		})
		const now = start + 11 * DAY

		const stats = historyStats(watchSeries(watch, TODAY), now)

		// 40 held for ten days, 80 for one: (40*10 + 80*1) / 11 = 43.63...
		// A plain mean of the two points would say 60, which describes a fare
		// nobody could have bought.
		expect((stats as { average: number }).average).toBeCloseTo(43.636, 2)
		expect((stats as { low: number }).low).toBe(40)
		expect((stats as { high: number }).high).toBe(80)
		expect((stats as { current: number }).current).toBe(80)
		expect((stats as { spanDays: number }).spanDays).toBe(11)
	})

	it('has nothing to say about a watch that has never been priced', () => {
		expect(historyStats([], 1000)).toBeNull()
	})
})

describe('coverage', () => {
	it('counts the days that carry a price, not the days that are watched', () => {
		const watch = watchWith(['2026-08-20', '2026-08-21', '2026-08-22'], {
			'2026-08-20': [point(1000, 49.99)],
		})

		expect(coverage(watchDayRows(watch, TODAY))).toEqual({ priced: 1, total: 3 })
	})
})

describe('rateLabel', () => {
	// The mock names the day of the ECB rate in words where the day is near,
	// and by date where it is not; the reader should never have to compute it.
	it('says today, yesterday, or the date of the rate', () => {
		expect(rateLabel('2026-10-02', '2026-10-02')).toBe('EZB-Kurs von heute')
		expect(rateLabel('2026-10-01', '2026-10-02')).toBe('EZB-Kurs von gestern')
		expect(rateLabel('2026-09-28', '2026-10-02')).toBe('EZB-Kurs vom 28. Sep.')
	})
})

describe('how long a price held', () => {
	// Minutes and hours inside a day, then days in words - "seit gestern" is
	// what the list says, never "vor 25 h".
	it('reads minutes, hours and days off the last change', () => {
		const now = Date.parse('2026-08-18T10:00:00Z')
		expect(heldLabel(now - 5 * 60_000, now)).toBe('seit 5 min')
		expect(heldLabel(now - 3 * 3600_000, now)).toBe('seit 3 h')
		expect(heldLabel(now - 1 * DAY - 3600_000, now)).toBe('seit gestern')
		expect(heldLabel(now - 3 * DAY, now)).toBe('seit 3 Tagen')
		expect(sinceLabel(now - 3 * DAY, now)).toBe('seit 3 Tagen')
		expect(sinceLabel(now - 1 * DAY, now)).toBe('seit gestern')
		expect(sinceLabel(now - 20_000, now)).toBe('vor 1 min')
		expect(sinceLabel(now - 5 * 3600_000, now)).toBe('vor 5 h')
	})
})

describe('what a watch promises', () => {
	const base = watchWith(['2026-08-20'], {})

	// Read off `alertsOn`: a limit reports lows under it, no limit reports every
	// new low, and only exact dates or a weekday rule also report a rise.
	it('derives the message from the shape of the watch', () => {
		expect(alertPromise({ ...base, threshold: 30 }, true)).toBe(
			'Meldung unter deinem Limit. Auch ab 20 % Preisanstieg.',
		)
		expect(alertPromise({ ...base, threshold: null, dates: undefined, days: 28 }, true)).toBe(
			'Meldung bei neuem Tiefstpreis.',
		)
		expect(alertPromise({ ...base, threshold: null, repeat: { weekdays: [0, 3], weeks: 6 } }, true)).toMatch(
			/^Je Termin bei neuem Tiefstpreis\. Auch ab 20 % Preisanstieg\.$/,
		)
	})

	it('promises no background schedule where there is none', () => {
		const promise = alertPromise({ ...base, threshold: 30 }, false)
		expect(promise).not.toMatch(/15 Minuten/)
		expect(promise).toBe('Meldung unter deinem Limit. Auch ab 20 % Preisanstieg.')
	})
})

describe('the line a tapped alert lands on', () => {
	const found = (price: number, threshold: number | null, previous: number | null = null) => {
		const watch = { ...watchWith(['2026-08-20'], {
			'2026-08-20': previous === null ? [point(1000, price)] : [point(1000, previous), point(2000, price)],
		}), threshold }
		return alertFound(watch, watchDayRows(watch, TODAY)[0])
	}

	it('names the new low and how far under the limit it sits', () => {
		expect(found(15.99, 16.99, 17.99)).toEqual({
			lead: 'Neuer Tiefstpreis',
			price: 15.99,
			previousPrice: 17.99,
			limitNote: '1,00 \u20ac unter deinem Limit.',
		})
	})

	it('does not invent a distance to a limit the price only met', () => {
		expect(found(16.99, 16.99)?.limitNote).toBe('genau dein Limit.')
	})

	it('says nothing about a limit that was not reached, and nothing without a price', () => {
		expect(found(20, 16.99)?.limitNote).toBeNull()
		expect(found(20, null)?.limitNote).toBeNull()
		const watch = watchWith(['2026-08-20'], {})
		expect(alertFound(watch, watchDayRows(watch, TODAY)[0])).toBeNull()
	})
})

describe('watchGridCells', () => {
	// Tuesday 18 August: the grid starts on the Monday before and fills the week.
	it('pads the watched days to whole weeks and tells past from unasked days', () => {
		const watch = watchWith(['2026-08-20', '2026-08-21'], {
			'2026-08-20': [point(1000, 49.99)],
		})
		const cells = watchGridCells(watchDayRows(watch, '2026-08-18'), '2026-08-18')

		expect(cells.map(cell => cell.isoDay)).toEqual([
			'2026-08-17', '2026-08-18', '2026-08-19', '2026-08-20', '2026-08-21', '2026-08-22', '2026-08-23',
		])
		expect(cells[0].past).toBe(true)
		expect(cells[1].past).toBe(true)
		// A day after today the watch does not cover was never a candidate.
		expect(cells[2]).toMatchObject({ past: false, blocked: true })
		expect(cells[3]).toMatchObject({ price: 49.99, resolved: true, durationMs: 4 * 3600_000, changes: 0 })
		// Watched but not priced yet: pending, never a dash that reads as "no fare".
		expect(cells[4]).toMatchObject({ pending: true, past: false })
		expect(cells[4].skipped).toBeUndefined()
		expect(cells[6].blocked).toBe(true)
	})

	it('marks days outside a dated watch as unasked, not as a deselected weekday', () => {
		// Only a recurring weekday rule earns the deselected-day hatch; applying it
		// to the days around a fixed range would claim the traveller excluded them.
		const watch = watchWith(['2026-08-20', '2026-08-21'], {})
		const cells = watchGridCells(watchDayRows(watch, '2026-08-18'), '2026-08-18')
		const byDay = Object.fromEntries(cells.map(cell => [cell.isoDay, cell]))

		expect(byDay['2026-08-19'].blocked).toBe(true)
		expect(byDay['2026-08-19'].skipped).toBeUndefined()
		expect(byDay['2026-08-22'].blocked).toBe(true)
	})

	it('keeps the deselected-weekday hatch for a recurring rule', () => {
		const watch = {
			...watchWith(['2026-08-20', '2026-08-27'], {}),
			repeat: { weekdays: [3], weeks: 2 },
		}
		const cells = watchGridCells(watchDayRows(watch, '2026-08-18'), '2026-08-18', { recurring: true })
		const byDay = Object.fromEntries(cells.map(cell => [cell.isoDay, cell]))

		expect(byDay['2026-08-19'].skipped).toBe(true)
		expect(byDay['2026-08-19'].blocked).toBeUndefined()
	})

	it('bands the priced days the way the search calendar does', () => {
		const watch = watchWith(['2026-08-20', '2026-08-21', '2026-08-22'], {
			'2026-08-20': [point(1000, 89.99)],
			'2026-08-21': [point(1000, 39.99)],
			'2026-08-22': [point(1000, 59.99)],
		})
		const cells = watchGridCells(watchDayRows(watch, '2026-08-18'), '2026-08-18')
		const byDay = Object.fromEntries(cells.map(cell => [cell.isoDay, cell]))

		expect(byDay['2026-08-21'].priceTier).toBe('cheap')
		expect(byDay['2026-08-21'].isCheapest).toBe(true)
		expect(byDay['2026-08-20'].priceTier).toBe('dear')
	})
})
