// Which connection a day should open on.
//
// The rule is a swap, not a score: take the cheapest, and trade up only when a
// small surcharge buys a journey that is meaningfully better. A weighted score
// would decide the same cases with three constants nobody can defend and no
// sentence to show the traveller - and the sentence IS the feature. Every
// threshold below is one the reason text can name out loud.

import { describe, expect, it } from 'vitest'
import { cheapestUnderFilters } from '../../src/lib/filters.js'
import { recommendConnection, recommendExistingTicketConnection } from '../../src/lib/recommend.js'
import { noFilters, type Connection } from '../../src/lib/types.js'

const HOUR = 3600_000

const trip = (over: Partial<Connection> & { price: number }): Connection => ({
	departure: '2026-09-12T08:00:00Z',
	arrival: '2026-09-12T12:00:00Z',
	durationMs: 4 * HOUR,
	changes: 0,
	legs: [],
	stopovers: [],
	occupancy: null,
	departureRealtime: null,
	arrivalRealtime: null,
	disruption: null,
	notices: [],
	hasPartialPrice: false,
	cancelled: false,
	...over,
})

describe('recommendConnection', () => {
	it('answers nothing for a day with no priced connection', () => {
		const unpriced = { ...trip({ price: 30 }), price: null }
		expect(recommendConnection([])).toBeNull()
		expect(recommendConnection([unpriced, { ...unpriced }])).toBeNull()
	})

	it('ignores an unpriced connection beside priced ones', () => {
		const unpriced = { ...trip({ price: 30 }), price: null }
		const cheap = trip({ price: 30, changes: 1, durationMs: 5 * HOUR })
		expect(recommendConnection([unpriced, cheap])?.cheapest).toBe(cheap)
	})

	describe('when the cheapest is also the best journey', () => {
		it('recommends it and gives no reason, because there is no trade to explain', () => {
			const cheap = trip({ price: 29.9, changes: 0, durationMs: 4 * HOUR })
			const dear = trip({ price: 89.9, changes: 2, durationMs: 6 * HOUR })
			const answer = recommendConnection([dear, cheap])

			expect(answer?.connection).toBe(cheap)
			expect(answer?.cheapest).toBe(cheap)
			expect(answer?.reason).toBeNull()
		})
	})

	describe('when a small surcharge buys a better journey', () => {
		it('trades up for a saved change and says what it cost', () => {
			const cheap = trip({ price: 30, changes: 2, durationMs: 5 * HOUR })
			const better = trip({ price: 32, changes: 0, durationMs: 5 * HOUR })
			const answer = recommendConnection([cheap, better])

			expect(answer?.connection).toBe(better)
			expect(answer?.cheapest).toBe(cheap)
			expect(answer?.reason).toBe('2,00 € mehr, dafür ohne Umstieg.')
		})

		it('trades up for saved time and says how much', () => {
			const cheap = trip({ price: 30, changes: 1, durationMs: 8 * HOUR })
			const better = trip({ price: 32, changes: 1, durationMs: 5 * HOUR })

			expect(recommendConnection([cheap, better])?.reason)
				.toBe('2,00 € mehr, dafür 3:00 h kürzer.')
		})

		it('names both when both improve', () => {
			const cheap = trip({ price: 30, changes: 3, durationMs: 8 * HOUR })
			const better = trip({ price: 31.5, changes: 0, durationMs: 6.5 * HOUR })

			expect(recommendConnection([cheap, better])?.reason)
				.toBe('1,50 € mehr, dafür ohne Umstieg und 1:30 h kürzer.')
		})

		// Same money, better journey - the case that needs no trade-off wording at
		// all, and would read as nonsense as "0,00 EUR mehr".
		it('says so plainly when the better journey costs nothing extra', () => {
			const cheap = trip({ price: 30, changes: 2, durationMs: 5 * HOUR })
			const better = trip({ price: 30, changes: 0, durationMs: 5 * HOUR })

			expect(recommendConnection([cheap, better])?.reason)
				.toBe('Gleicher Preis, dafür ohne Umstieg.')
		})

		it('says "1 Umstieg weniger" when changes drop but do not reach zero', () => {
			const cheap = trip({ price: 30, changes: 3, durationMs: 5 * HOUR })
			const better = trip({ price: 31, changes: 2, durationMs: 5 * HOUR })

			expect(recommendConnection([cheap, better])?.reason)
				.toBe('1,00 € mehr, dafür 1 Umstieg weniger.')
		})
	})

	describe('the surcharge ceiling', () => {
		// Both halves bind: a tenth of a cheap fare is small money, a tenth of an
		// expensive one is not. Either alone lets through the surcharge the other
		// exists to stop.
		it('refuses a surcharge above a tenth of the cheapest fare', () => {
			const cheap = trip({ price: 30, changes: 3, durationMs: 8 * HOUR })
			const better = trip({ price: 33.5, changes: 0, durationMs: 5 * HOUR })

			expect(recommendConnection([cheap, better])?.connection).toBe(cheap)
		})

		it('refuses a surcharge above five euro however large the fare', () => {
			const cheap = trip({ price: 200, changes: 3, durationMs: 9 * HOUR })
			const better = trip({ price: 206, changes: 0, durationMs: 5 * HOUR })

			expect(recommendConnection([cheap, better])?.connection).toBe(cheap)
		})

		it('accepts a surcharge that clears both halves', () => {
			const cheap = trip({ price: 200, changes: 3, durationMs: 9 * HOUR })
			const better = trip({ price: 205, changes: 0, durationMs: 5 * HOUR })

			expect(recommendConnection([cheap, better])?.connection).toBe(better)
		})
	})

	describe('what counts as meaningfully better', () => {
		it('ignores a surcharge that buys under half an hour', () => {
			const cheap = trip({ price: 30, changes: 1, durationMs: 5 * HOUR })
			const better = trip({ price: 31, changes: 1, durationMs: 4.6 * HOUR })

			expect(recommendConnection([cheap, better])?.connection).toBe(cheap)
		})

		// A change saved is worth paying for, but not at the price of an hour on a
		// platform - that is the same trade the traveller was avoiding.
		it('ignores a saved change that costs more travel time', () => {
			const cheap = trip({ price: 30, changes: 2, durationMs: 5 * HOUR })
			const slower = trip({ price: 31, changes: 0, durationMs: 6 * HOUR })

			expect(recommendConnection([cheap, slower])?.connection).toBe(cheap)
		})

		// The same rule the other way round, and the one that keeps the sentence
		// honest: a recommendation that bought time with an extra change would say
		// "45 min kuerzer" and never mention what it cost.
		it('ignores saved time that costs an extra change', () => {
			const cheap = trip({ price: 30, changes: 0, durationMs: 5 * HOUR })
			const faster = trip({ price: 31, changes: 1, durationMs: 4 * HOUR })

			const answer = recommendConnection([cheap, faster])
			expect(answer?.connection).toBe(cheap)
			expect(answer?.reason).toBeNull()
		})

		it('refuses it even when the extra change is free', () => {
			const cheap = trip({ price: 30, changes: 1, durationMs: 6 * HOUR })
			const faster = trip({ price: 30, changes: 3, durationMs: 4 * HOUR })

			expect(recommendConnection([cheap, faster])?.connection).toBe(cheap)
		})

		it('accepts a saved change at equal travel time', () => {
			const cheap = trip({ price: 30, changes: 2, durationMs: 5 * HOUR })
			const direct = trip({ price: 31, changes: 0, durationMs: 5 * HOUR })

			expect(recommendConnection([cheap, direct])?.connection).toBe(direct)
		})
	})

	describe('picking among several qualifying connections', () => {
		it('takes the fewest changes, then the shortest, then the cheapest', () => {
			const cheap = trip({ price: 30, changes: 3, durationMs: 9 * HOUR })
			const oneChange = trip({ price: 31, changes: 1, durationMs: 6 * HOUR })
			const direct = trip({ price: 32, changes: 0, durationMs: 6 * HOUR })
			const directFaster = trip({ price: 32.5, changes: 0, durationMs: 5 * HOUR })

			expect(recommendConnection([cheap, oneChange, direct, directFaster])?.connection).toBe(directFaster)
		})

		it('uses travel time when a faster and a more reliable option both qualify', () => {
			const cheap = trip({ price: 40, changes: 0, durationMs: 6 * HOUR })
			const faster = trip({ price: 42, changes: 0, durationMs: 5 * HOUR })
			const moreReliable = trip({ price: 42, changes: 0, durationMs: 6 * HOUR })
			const scores = new Map([[cheap, 70], [faster, 70], [moreReliable, 90]])
			const scoreOf = (connection: Connection): number | null => scores.get(connection) ?? null

			const answer = recommendConnection([cheap, moreReliable, faster], scoreOf)
			expect(answer?.connection).toBe(faster)
			expect(answer?.reason).toBe('2,00 \u20ac mehr, daf\u00fcr 1:00 h k\u00fcrzer.')
		})
	})

	// The rule that outranks every other in this codebase: a fare covering half
	// the route is not a cheaper fare. Letting the recommendation promote one
	// would reintroduce the trap through the back door.
	describe('partial fares', () => {
		it('never measures a surcharge against a partial fare', () => {
			const partial = trip({ price: 20, changes: 0, durationMs: 4 * HOUR, hasPartialPrice: true })
			const complete = trip({ price: 60, changes: 2, durationMs: 6 * HOUR })
			const better = trip({ price: 63, changes: 0, durationMs: 6 * HOUR })
			const answer = recommendConnection([partial, complete, better])

			expect(answer?.cheapest).toBe(complete)
			expect(answer?.connection).toBe(better)
		})

		it('falls back to partial fares only when nothing else is on sale', () => {
			const partial = trip({ price: 20, changes: 2, durationMs: 4 * HOUR, hasPartialPrice: true })
			expect(recommendConnection([partial])?.connection).toBe(partial)
		})
	})

	/**
	 * Reliability is the third axis, and it binds in both directions.
	 *
	 * Injected rather than imported, exactly like the punctuality lookup in
	 * `filters.ts`: `recommend.ts` runs in the Background Runner's engine too,
	 * and the runner does not carry the 595 KB delay table.
	 */
	describe('when a Zuverlaessigkeits-Score is available', () => {
		const scoreBy = (scores: Map<Connection, number | null>) =>
			(connection: Connection) => scores.get(connection) ?? null

		it('refuses a faster train that is materially less reliable', () => {
			// Without the score this swap happens: 2 EUR more for 1 h saved. The
			// point of the axis is that saving an hour on a train that strands you
			// is the trade the traveller was trying to avoid.
			const cheap = trip({ price: 40, durationMs: 6 * HOUR })
			const fast = trip({ price: 42, durationMs: 5 * HOUR })
			const scores = new Map([[cheap, 80], [fast, 55]])

			expect(recommendConnection([cheap, fast])?.connection).toBe(fast)
			expect(recommendConnection([cheap, fast], scoreBy(scores))?.connection).toBe(cheap)
		})

		it('swaps to a materially more reliable train that costs no time', () => {
			const cheap = trip({ price: 40, durationMs: 5 * HOUR })
			const solid = trip({ price: 42, durationMs: 5 * HOUR })
			const scores = new Map([[cheap, 55], [solid, 80]])

			// Nothing else separates these two, so without the score there is no swap.
			expect(recommendConnection([cheap, solid])?.connection).toBe(cheap)
			const picked = recommendConnection([cheap, solid], scoreBy(scores))
			expect(picked?.connection).toBe(solid)
			expect(picked?.reason).toMatch(/25 Punkte zuverl/)
		})

		it('ignores a difference smaller than the model can resolve', () => {
			// Under 10 points is inside the score's own per-band calibration error.
			const cheap = trip({ price: 40, durationMs: 5 * HOUR })
			const other = trip({ price: 42, durationMs: 5 * HOUR })
			const scores = new Map([[cheap, 70], [other, 77]])
			expect(recommendConnection([cheap, other], scoreBy(scores))?.connection).toBe(cheap)
		})

		it('does not compare a scored train against an unscoreable one', () => {
			// Otherwise the recommendation drifts toward whichever train we happen
			// to hold data for, which is this feature's standing failure mode.
			const cheap = trip({ price: 40, durationMs: 6 * HOUR })
			const fast = trip({ price: 42, durationMs: 5 * HOUR })
			const scores = new Map<Connection, number | null>([[cheap, 90], [fast, null]])
			// Falls back to the plain time-and-changes rule, which swaps.
			expect(recommendConnection([cheap, fast], scoreBy(scores))?.connection).toBe(fast)
		})
	})

	/**
	 * The baseline has to be the very fare the grid printed on that day.
	 *
	 * If the two disagreed, the list would mark one row "Bestpreis" and measure
	 * the surcharge against another - so the sentence would quote a difference
	 * the traveller cannot find on screen. Pinned rather than assumed, because
	 * the agreement lives in two files.
	 */
	describe('agreement with the fare the grid shows', () => {
		const cases: Array<[string, Connection[]]> = [
			['a tie on price', [
				trip({ price: 30, changes: 2, durationMs: 5 * HOUR }),
				trip({ price: 30, changes: 0, durationMs: 5 * HOUR }),
			]],
			['a partial fare undercutting a complete one', [
				trip({ price: 20, changes: 0, durationMs: 4 * HOUR, hasPartialPrice: true }),
				trip({ price: 60, changes: 2, durationMs: 6 * HOUR }),
			]],
			['a plain cheapest', [
				trip({ price: 80, changes: 0, durationMs: 4 * HOUR }),
				trip({ price: 45, changes: 1, durationMs: 5 * HOUR }),
			]],
		]

		for (const [name, connections] of cases) {
			it(`picks the same baseline as cheapestUnderFilters for ${name}`, () => {
				const intervals = [{ from: '', to: '', price: null, isBest: false, partial: false, connections }]
				expect(recommendConnection(connections)?.cheapest)
					.toBe(cheapestUnderFilters(intervals, noFilters())?.connection)
			})
		}
	})
})

describe('recommendExistingTicketConnection', () => {
	it('ignores fare differences and prefers a materially more reliable train within thirty minutes', () => {
		const faster = trip({ price: 29.9, durationMs: 4 * HOUR })
		const reliable = trip({ price: 99.9, durationMs: 4 * HOUR + 20 * 60_000 })
		const scores = new Map([[faster, 52], [reliable, 78]])

		const answer = recommendExistingTicketConnection(
			[faster, reliable],
			connection => scores.get(connection) ?? null,
		)

		expect(answer?.connection).toBe(reliable)
		expect(answer?.baseline).toBe(faster)
		expect(answer?.reason).toBe('26 Punkte zuverlässiger, 20 min länger.')
	})

	it('keeps the fastest simple journey when reliability would cost more than thirty minutes', () => {
		const faster = trip({ price: 99.9, durationMs: 4 * HOUR })
		const slow = trip({ price: 1, durationMs: 4 * HOUR + 31 * 60_000 })
		const scores = new Map([[faster, 52], [slow, 90]])

		expect(recommendExistingTicketConnection(
			[faster, slow],
			connection => scores.get(connection) ?? null,
		)?.connection).toBe(faster)
	})

	it('can recommend unpriced connections because the ticket is already paid', () => {
		const unpriced = { ...trip({ price: 29.9 }), price: null }
		expect(recommendExistingTicketConnection([unpriced])?.connection).toBe(unpriced)
	})

	it('ignores a partial-fare flag because the existing ticket, not that offer, covers the train', () => {
		const quickPartial = trip({ price: 1, durationMs: 4 * HOUR, hasPartialPrice: true })
		const slowComplete = trip({ price: 99, durationMs: 5 * HOUR, hasPartialPrice: false })

		expect(recommendExistingTicketConnection([slowComplete, quickPartial])?.connection)
			.toBe(quickPartial)
	})
})

describe('with a Deutschlandticket in the party', () => {
	// Entwurf E6 (2026-09-07): a covered chain at 0 EUR is the day's cheapest
	// fare, and against 0 EUR no surcharge is ever affordable - so without this
	// rule Muenchen -> Berlin opened on a 6 h 40 regional chain above every ICE.
	const covered = (over: Partial<Connection> = {}): Connection => trip({
		price: 0, deutschlandTicketCovered: true, changes: 2, durationMs: 6.5 * HOUR, ...over,
	})

	it('lets the paid trains carry the recommendation when the free chain is over an hour slower', () => {
		const regional = covered()
		const ice = trip({ price: 49.99, changes: 0, durationMs: 4 * HOUR })
		const dearer = trip({ price: 59.99, changes: 0, durationMs: 4 * HOUR })
		const answer = recommendConnection([regional, dearer, ice])

		expect(answer?.connection).toBe(ice)
		// The sentence still measures against the day's true cheapest: the ticket.
		expect(answer?.cheapest).toBe(regional)
		expect(answer?.reason).toMatch(
			/^49,99 € mehr als mit deinem Deutschlandticket, dafür ohne Umstieg und .+ kürzer\.$/,
		)
	})

	it('still opens on a free chain that is at most an hour slower', () => {
		const regional = covered({ durationMs: 4.5 * HOUR })
		const ice = trip({ price: 49.99, changes: 0, durationMs: 4 * HOUR })
		const answer = recommendConnection([ice, regional])

		expect(answer?.connection).toBe(regional)
		expect(answer?.reason).toBeNull()
	})

	it('leaves a Deutschlandticket-only day to the ordinary rule', () => {
		const slow = covered({ durationMs: 8 * HOUR })
		const quick = covered({ durationMs: 6 * HOUR, changes: 1 })
		const answer = recommendConnection([slow, quick])

		expect(answer?.connection).toBe(quick)
		expect(answer?.reason).toMatch(/^Gleicher Preis, dafür /)
	})

	it('falls back to the free chain when the affordable paid train buys nothing over it', () => {
		const regional = covered({ durationMs: 6.5 * HOUR, changes: 2 })
		const sprinter = trip({ price: 199, changes: 0, durationMs: 3 * HOUR })
		const crawler = trip({ price: 49.99, changes: 3, durationMs: 8 * HOUR })
		const answer = recommendConnection([regional, sprinter, crawler])

		expect(answer?.connection).toBe(regional)
		expect(answer?.reason).toBeNull()
	})
})
