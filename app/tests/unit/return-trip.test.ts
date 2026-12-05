import { describe, expect, it } from 'vitest'
import { bestTripPairs, naiveTotal } from '../../src/lib/return-trip.js'
import type { CalendarCell } from '../../src/lib/types.js'

const day = (isoDay: string, price: number | null, past = false): CalendarCell =>
	({ isoDay, past, price })

describe('bestTripPairs', () => {
	// The whole reason this function exists: the two individually cheapest days
	// fall the wrong way round, so nobody could take that trip.
	const outbound = [
		day('2026-08-03', 60),
		day('2026-08-04', 20),
		day('2026-08-05', 55),
	]
	const inbound = [
		day('2026-08-02', 10),
		day('2026-08-06', 50),
		day('2026-08-07', 45),
	]

	it('never proposes a return that leaves before the departure', () => {
		const pairs = bestTripPairs(outbound, inbound)
		expect(pairs.length).toBeGreaterThan(0)
		for (const pair of pairs) {
			expect(pair.nights).toBeGreaterThanOrEqual(0)
			expect(pair.inboundDay >= pair.outboundDay).toBe(true)
		}
	})

	it('picks the cheapest takeable combination, not the cheapest single days', () => {
		const [best] = bestTripPairs(outbound, inbound)
		expect(best.outboundDay).toBe('2026-08-04')
		expect(best.inboundDay).toBe('2026-08-07')
		expect(best.total).toBe(65)
		// The naive answer would be 20 + 10 = 30, which is not a trip.
		expect(naiveTotal(outbound, inbound)).toBe(30)
	})

	it('offers one alternative per outbound day rather than five near-identical ones', () => {
		const pairs = bestTripPairs(outbound, inbound, { limit: 5 })
		expect(new Set(pairs.map(pair => pair.outboundDay)).size).toBe(pairs.length)
	})

	/**
	 * Every departure day the search priced gets a row.
	 *
	 * The cap used to be five, which is fine for "suggest something" and wrong for
	 * "let me compare". The traveller who searched four flexible weeks in both
	 * directions asked precisely this question, and the answer is already in
	 * memory - truncating it spends 56 requests and then shows a tenth of them.
	 */
	it('covers every outbound day that has a takeable return, uncapped', () => {
		const outs = Array.from({ length: 20 }, (_, i) => day(`2026-09-${String(i + 1).padStart(2, '0')}`, 20 + i))
		const backs = Array.from({ length: 20 }, (_, i) => day(`2026-09-${String(i + 1).padStart(2, '0')}`, 40 - i))
		const pairs = bestTripPairs(outs, backs)

		expect(pairs).toHaveLength(20)
		expect(new Set(pairs.map(pair => pair.outboundDay)).size).toBe(20)
	})

	it('still honours an explicit limit, for a caller that wants one answer', () => {
		const outs = Array.from({ length: 20 }, (_, i) => day(`2026-09-${String(i + 1).padStart(2, '0')}`, 20 + i))
		const backs = Array.from({ length: 20 }, (_, i) => day(`2026-09-${String(i + 1).padStart(2, '0')}`, 40 - i))
		expect(bestTripPairs(outs, backs, { limit: 1 })).toHaveLength(1)
	})

	it('orders the whole list by total price', () => {
		const pairs = bestTripPairs(outbound, inbound)
		const totals = pairs.map(pair => pair.total)
		expect(totals).toEqual([...totals].sort((a, b) => a - b))
	})

	// A day trip is a real trip, and the ranges are what express it: both legs
	// covering the same day is the traveller saying so.
	it('allows a same-day return', () => {
		const pairs = bestTripPairs([day('2026-08-04', 20)], [day('2026-08-04', 22)])
		expect(pairs).toHaveLength(1)
		expect(pairs[0].nights).toBe(0)
		expect(pairs[0].total).toBe(42)
	})

	it('ignores past and unpriced days on both sides', () => {
		expect(bestTripPairs([day('2026-08-04', 20, true), day('2026-08-05', null)], inbound)).toEqual([])
		expect(naiveTotal([], inbound)).toBeNull()
	})

	it('returns nothing rather than a wrong pairing when every return is too early', () => {
		expect(bestTripPairs(outbound, [day('2026-08-01', 10)])).toEqual([])
	})
})

/**
 * A "Fester Termin" search scans three days either side of each named day for
 * comparison, so without pinning the panel would answer with whichever of those
 * fourteen combinations is cheapest - a trip nobody asked about, presented as
 * theirs.
 */
describe('bestTripPairs with named travel days', () => {
	const outbound = [
		day('2026-08-03', 60),
		day('2026-08-04', 20),
		day('2026-08-05', 55),
	]
	const inbound = [
		day('2026-08-06', 50),
		day('2026-08-07', 45),
		day('2026-08-08', 90),
	]

	it('prices exactly the pair the traveller named, cheaper alternatives notwithstanding', () => {
		const pairs = bestTripPairs(outbound, inbound, {
			outboundDay: '2026-08-03', inboundDay: '2026-08-08',
		})
		expect(pairs).toHaveLength(1)
		expect(pairs[0]).toMatchObject({
			outboundDay: '2026-08-03', inboundDay: '2026-08-08', total: 150, nights: 5,
		})
	})

	it('finds the cheapest partner when only the outbound day is named', () => {
		const pairs = bestTripPairs(outbound, inbound, { outboundDay: '2026-08-03' })
		expect(pairs).toHaveLength(1)
		expect(pairs[0].outboundDay).toBe('2026-08-03')
		expect(pairs[0].inboundDay).toBe('2026-08-07')
	})

	it('finds the cheapest departure when only the return day is named', () => {
		const pairs = bestTripPairs(outbound, inbound, { inboundDay: '2026-08-06' })
		expect(pairs.every(pair => pair.inboundDay === '2026-08-06')).toBe(true)
		expect(pairs[0].outboundDay).toBe('2026-08-04')
	})

	it('returns nothing when a named day has no price, rather than substituting a neighbour', () => {
		expect(bestTripPairs(outbound, inbound, {
			outboundDay: '2026-08-09', inboundDay: '2026-08-08',
		})).toEqual([])
	})

	it('rejects a named pair whose return falls before the departure', () => {
		expect(bestTripPairs(outbound, inbound, {
			outboundDay: '2026-08-05', inboundDay: '2026-08-03',
		})).toEqual([])
	})
})
