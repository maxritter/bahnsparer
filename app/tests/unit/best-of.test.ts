import { describe, expect, it } from 'vitest'
import { BEST_MARK_LABELS, bestOfMarks, marksInOrder } from '../../src/lib/best-of.js'
import type { Recommendation } from '../../src/lib/recommend.js'
import type { Connection } from '../../src/lib/types.js'

const HOUR = 3_600_000

const conn = (over: Partial<Connection> = {}): Connection => ({
	departure: '2026-08-19T08:00:00+02:00',
	arrival: '2026-08-19T12:00:00+02:00',
	durationMs: 4 * HOUR,
	changes: 0,
	price: 40,
	legs: [],
	stopovers: [],
	occupancy: null,
	departureRealtime: null,
	arrivalRealtime: null,
	disruption: null,
	notices: [],
	hasPartialPrice: false,
	cancelled: false,
	runsOn: null,
	...over,
})

describe('bestOfMarks', () => {
	it('calls the reliability winner Zuverl\u00e4ssigste everywhere in the UI contract', () => {
		expect(BEST_MARK_LABELS.safest).toBe('Zuverl\u00e4ssigste')
	})

	it('marks the strict cheapest, fastest and clearly-safest', () => {
		const cheap = conn({ price: 20, durationMs: 5 * HOUR })
		const fast = conn({ price: 60, durationMs: 3 * HOUR })
		const safe = conn({ price: 45, durationMs: 4 * HOUR })
		const scores = new Map([[cheap, 60], [fast, 70], [safe, 90]])
		const marks = bestOfMarks([cheap, fast, safe], connection => scores.get(connection) ?? null, null)
		expect(marks.get(cheap)).toEqual(['cheapest'])
		expect(marks.get(fast)).toEqual(['fastest'])
		expect(marks.get(safe)).toEqual(['safest']) // 90 vs next-best 70, a 20-point lead
	})

	it('marks nothing on a tie', () => {
		const a = conn({ price: 30, durationMs: 4 * HOUR })
		const b = conn({ price: 30, durationMs: 4 * HOUR })
		const marks = bestOfMarks([a, b], () => null, null)
		expect(marks.get(a)).toBeUndefined()
		expect(marks.get(b)).toBeUndefined()
	})

	it('breaks a price tie by duration, the way free Deutschlandticket chains tie', () => {
		// Entwurf E6 (2026-09-07): three chains at 0 EUR would otherwise leave
		// the day without a cheapest mark; the quickest of them carries it.
		const quick = conn({ price: 0, durationMs: 6 * HOUR, deutschlandTicketCovered: true })
		const slow = conn({ price: 0, durationMs: 7 * HOUR, deutschlandTicketCovered: true })
		const ice = conn({ price: 50, durationMs: 4 * HOUR })
		const marks = bestOfMarks([slow, quick, ice], () => null, null)
		expect(marks.get(quick)).toEqual(['cheapest'])
		expect(marks.get(slow)).toBeUndefined()
		expect(marks.get(ice)).toEqual(['fastest'])
	})

	it('still marks nothing when paid fares tie, whatever their durations', () => {
		// DB prices a whole time band at one figure; a tie-break there would
		// hand "Guenstigste" to half the lists in the app.
		const a = conn({ price: 30, durationMs: 4 * HOUR })
		const b = conn({ price: 30, durationMs: 5 * HOUR })
		const marks = bestOfMarks([a, b], () => null, null)
		expect(marks.get(a)).toEqual(['fastest'])
		expect(marks.get(b)).toBeUndefined()
	})

	it('withholds safest when the lead is under the calibration gap', () => {
		const a = conn({ price: 20, durationMs: 3 * HOUR })
		const b = conn({ price: 40, durationMs: 4 * HOUR })
		const scores = new Map([[a, 85], [b, 80]]) // 5-point lead, under MIN_SCORE_GAP (10)
		const marks = bestOfMarks([a, b], connection => scores.get(connection) ?? null, null)
		expect(marks.get(a)).toEqual(['cheapest', 'fastest'])
		expect([...marks.values()].flat()).not.toContain('safest')
	})

	it('marks a compromise only when the recommendation swapped away from the cheapest', () => {
		const cheap = conn({ price: 20, durationMs: 5 * HOUR, changes: 2 })
		const better = conn({ price: 24, durationMs: 3 * HOUR, changes: 0 })
		const rec: Recommendation = { connection: better, cheapest: cheap, reason: 'Gleicher Preis, dafuer schneller.' }
		const marks = bestOfMarks([cheap, better], () => null, rec)
		expect(marks.get(better)).toContain('compromise')
		expect(marks.get(cheap)).toEqual(['cheapest'])
	})

	it('does not mark a compromise when the recommendation IS the cheapest', () => {
		const cheap = conn({ price: 20, durationMs: 3 * HOUR })
		const other = conn({ price: 40, durationMs: 4 * HOUR })
		const rec: Recommendation = { connection: cheap, cheapest: cheap, reason: null }
		const marks = bestOfMarks([cheap, other], () => null, rec)
		expect([...marks.values()].flat()).not.toContain('compromise')
	})

	it('ignores a part-route fare against a complete one', () => {
		const partial = conn({ price: 10, hasPartialPrice: true })
		const complete = conn({ price: 30, hasPartialPrice: false })
		const marks = bestOfMarks([partial, complete], () => null, null)
		expect(marks.get(complete)).toContain('cheapest')
		expect(marks.get(partial)?.includes('cheapest')).toBeFalsy()
	})

	it('does nothing with a single connection', () => {
		const only = conn()
		expect(bestOfMarks([only], () => 90, null).size).toBe(0)
	})

	it('marks safest at exactly the MIN_SCORE_GAP boundary (>=, not >)', () => {
		const dearSafe = conn({ price: 40, durationMs: 4 * HOUR })
		const cheapFast = conn({ price: 20, durationMs: 3 * HOUR })
		const scores = new Map([[dearSafe, 90], [cheapFast, 80]]) // exactly a 10-point lead
		const marks = bestOfMarks([dearSafe, cheapFast], connection => scores.get(connection) ?? null, null)
		expect(marks.get(dearSafe)).toContain('safest')
	})

	it('marks the cheaper of two part-route fares when nothing complete exists', () => {
		const dearPartial = conn({ price: 40, hasPartialPrice: true, durationMs: 4 * HOUR })
		const cheapPartial = conn({ price: 25, hasPartialPrice: true, durationMs: 5 * HOUR })
		const marks = bestOfMarks([dearPartial, cheapPartial], () => null, null)
		expect(marks.get(cheapPartial)).toContain('cheapest')
	})
})

describe('marksInOrder', () => {
	it('always orders compromise, cheapest, fastest, safest', () => {
		expect(marksInOrder(['safest', 'compromise', 'cheapest'])).toEqual(['compromise', 'cheapest', 'safest'])
		expect(marksInOrder(undefined)).toEqual([])
	})
})
