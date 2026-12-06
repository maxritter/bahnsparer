import { describe, expect, it } from 'vitest'
import {
	cheapestUnderFilters, delayLabel, filterConnections, formatClock, formatDuration, formatDurationCell, formatDurationShort,
	isOvernight, matchesFilters, minutesIntoDay, parseTimeOfDay, sortConnections, transferWaitMinutes,
	windowLabel, type ConnectionSort,
} from '../../src/lib/filters.js'
import { hasActiveFilters, noFilters, type Connection, type FareFilters, type FareInterval } from '../../src/lib/types.js'
import { makeFareInterval, makeLeg } from '../support/factories.js'

const connection = (over: Partial<Connection> = {}): Connection => ({
	// Summer, so Berlin is UTC+2: 06:00Z is 08:00 local.
	departure: '2026-08-19T06:00:00Z',
	arrival: '2026-08-19T10:00:00Z',
	durationMs: 4 * 3600_000,
	changes: 0,
	price: 40,
	legs: [makeLeg({ line: 'ICE 1', product: 'ICE', from: 'A', to: 'B', departure: '', arrival: '' })],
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

describe('parseTimeOfDay', () => {
	it('accepts hours and hours:minutes', () => {
		expect(parseTimeOfDay('9')).toBe(540)
		expect(parseTimeOfDay('09:30')).toBe(570)
		expect(parseTimeOfDay('23:59')).toBe(1439)
	})

	it('rejects out-of-range and malformed values', () => {
		for (const bad of ['24:00', '9:60', '-1', 'abc', '9:5', '']) {
			expect(parseTimeOfDay(bad)).toBeNull()
		}
	})
})

describe('minutesIntoDay', () => {
	it('converts to Berlin local time, not UTC', () => {
		expect(minutesIntoDay('2026-08-19T06:00:00Z')).toBe(8 * 60)
		expect(minutesIntoDay('2026-01-19T06:00:00Z')).toBe(7 * 60)
	})
})

describe('matchesFilters', () => {
	it('keeps a connection when nothing is filtered', () => {
		expect(matchesFilters(connection(), noFilters())).toBe(true)
	})

	it('rejects a connection with no price', () => {
		expect(matchesFilters(connection({ price: null }), noFilters())).toBe(false)
	})

	it('keeps a connection whose fare DB is still delivering on request', () => {
		expect(matchesFilters(connection({ price: null, pricePending: true }), noFilters())).toBe(true)
	})

	it('sorts an unpriced connection after the priced ones on a price tie-break', () => {
		const pending = connection({ price: null, pricePending: true, departure: '2026-08-19T05:00:00Z' })
		const priced = connection({ price: 60, departure: '2026-08-19T07:00:00Z' })
		expect(sortConnections([pending, priced], 'occupancy')).toEqual([priced, pending])
	})

	it('keeps a confirmed covered connection while its mixed-party fare is pending', () => {
		expect(matchesFilters(connection({
			price: null,
			deutschlandTicketCovered: true,
		}), noFilters())).toBe(true)
	})

	it('applies the duration limit at the boundary', () => {
		expect(matchesFilters(connection(), { ...noFilters(), maxDurationHours: 4 })).toBe(true)
		expect(matchesFilters(connection(), { ...noFilters(), maxDurationHours: 3 })).toBe(false)
	})

	it('applies the change limit at the boundary', () => {
		const twoChanges = connection({ changes: 2 })
		// The change cap moved to FareOptions.maxTransfers, which DB applies
		// server-side and which surfaces cheaper direct fares a local filter
		// could never see. Occupancy took its place as the local cap.
		expect(matchesFilters(twoChanges, noFilters())).toBe(true)
		expect(matchesFilters(
			connection({ occupancy: { first: 1, second: 3 } }),
			{ ...noFilters(), maxOccupancy: 2 },
		)).toBe(false)
		expect(matchesFilters(
			connection({ occupancy: { first: 1, second: 2 } }),
			{ ...noFilters(), maxOccupancy: 2 },
		)).toBe(true)
		// No forecast yet must never hide a connection: DB publishes occupancy
		// late, so filtering on it weeks ahead would empty the whole list.
		expect(matchesFilters(connection({ occupancy: null }), { ...noFilters(), maxOccupancy: 1 })).toBe(true)
	})

	it('applies the earliest-departure limit in Berlin time', () => {
		// Departure is 08:00 local.
		expect(matchesFilters(connection(), { ...noFilters(), departureAfterMinutes: 8 * 60 })).toBe(true)
		expect(matchesFilters(connection(), { ...noFilters(), departureAfterMinutes: 8 * 60 + 1 })).toBe(false)
	})

	it('applies the latest-arrival limit in Berlin time', () => {
		// Arrival is 12:00 local.
		expect(matchesFilters(connection(), { ...noFilters(), arrivalBeforeMinutes: 12 * 60 })).toBe(true)
		expect(matchesFilters(connection(), { ...noFilters(), arrivalBeforeMinutes: 12 * 60 - 1 })).toBe(false)
	})

	it('rejects an overnight connection under a latest-arrival limit', () => {
		// Departs 23:00 local, arrives 06:00 local the NEXT day. A naive
		// comparison would see "06:00 <= 08:00" and wrongly accept it.
		const overnight = connection({
			departure: '2026-08-19T21:00:00Z',
			arrival: '2026-08-20T04:00:00Z',
			durationMs: 7 * 3600_000,
		})
		expect(matchesFilters(overnight, { ...noFilters(), arrivalBeforeMinutes: 8 * 60 })).toBe(false)
	})

	it('excludes bus connections only when asked', () => {
		const byBus = connection({
			legs: [makeLeg({ line: 'FlixBus', product: 'BUS', category: null, number: null, from: 'A', to: 'B', departure: '', arrival: '' })],
		})
		expect(matchesFilters(byBus, noFilters())).toBe(true)
		expect(matchesFilters(byBus, { ...noFilters(), excludeBus: true })).toBe(false)
	})

	it('keeps a connection whose duration or times are unreadable under every limit', () => {
		// A limit rejects only a value known to break it. NaN breaks none, so an
		// unparseable timestamp or duration stays listed rather than vanishing.
		const unreadable = connection({ durationMs: Number.NaN, departure: 'unknown', arrival: 'unknown' })
		expect(matchesFilters(unreadable, {
			...noFilters(),
			maxDurationHours: 3,
			departureBeforeMinutes: 7 * 60,
			arrivalAfterMinutes: 13 * 60,
			arrivalBeforeMinutes: 11 * 60,
		})).toBe(true)
		expect(matchesFilters(connection({ durationMs: Number.NaN }), { ...noFilters(), maxDurationHours: 3 })).toBe(true)
		expect(matchesFilters(connection(), { ...noFilters(), minScore: 50 }, false, undefined, () => Number.NaN)).toBe(true)
	})

	it('treats an unreadable limit as no limit', () => {
		expect(matchesFilters(connection(), {
			...noFilters(),
			maxDurationHours: Number.NaN,
			departureBeforeMinutes: Number.NaN,
			arrivalAfterMinutes: Number.NaN,
			maxOccupancy: Number.NaN,
			maxTransferWaitMinutes: Number.NaN,
		})).toBe(true)
	})

	it('rejects a value exactly one step over each limit and keeps the boundary', () => {
		const base = connection()
		const hours = base.durationMs / 3_600_000
		expect(matchesFilters(base, { ...noFilters(), maxDurationHours: hours })).toBe(true)
		expect(matchesFilters(base, { ...noFilters(), maxDurationHours: hours - 0.01 })).toBe(false)
	})
})

describe('cheapestUnderFilters', () => {
	const intervals = (connections: Connection[], headline: number | null = null): FareInterval[] => ([
		makeFareInterval({ from: '', to: '', price: headline, connections }),
	])

	it('returns the cheapest matching connection', () => {
		const best = cheapestUnderFilters(
			intervals([connection({ price: 40 }), connection({ price: 25 }), connection({ price: 60 })]),
			noFilters(),
		)
		expect(best?.price).toBe(25)
	})

	it('falls back to the interval headline price when no connection detail exists', () => {
		const best = cheapestUnderFilters(intervals([], 33), noFilters())
		expect(best?.price).toBe(33)
	})

	it('returns null rather than the headline price when a filter is active', () => {
		// Falling back here would report a fare that does not satisfy the filter,
		// which would make the whole filter meaningless.
		const best = cheapestUnderFilters(intervals([], 33), { ...noFilters(), maxDurationHours: 1 })
		expect(best).toBeNull()
	})

	it('returns null when nothing matches and nothing is priced', () => {
		expect(cheapestUnderFilters(intervals([]), noFilters())).toBeNull()
	})

	it('does not cast a pending mixed-party Deutschlandticket fare to zero', () => {
		const pending = connection({ price: null, deutschlandTicketCovered: true })
		expect(cheapestUnderFilters(intervals([pending]), noFilters())).toBeNull()
	})
})

describe('filterConnections', () => {
	it('flattens every interval before filtering', () => {
		const result = filterConnections([
			makeFareInterval({ from: '', to: '', connections: [connection({ price: 10 })] }),
			makeFareInterval({ from: '', to: '', connections: [connection({ price: 20 })] }),
		], noFilters())
		expect(result.map(c => c.price)).toEqual([10, 20])
	})

	it('keeps only the allowed extra time above the fastest otherwise matching connection', () => {
		const fast = connection({ durationMs: 2 * 3600_000, price: 60 })
		const boundary = connection({ durationMs: 3 * 3600_000, price: 30 })
		const tooSlow = connection({ durationMs: 3 * 3600_000 + 60_000, price: 20 })
		const result = filterConnections([{
			from: '', to: '', price: 20, isBest: true, partial: false,
			connections: [fast, boundary, tooSlow],
		}], { ...noFilters(), maxExtraDurationMinutes: 60 })
		expect(result).toEqual([fast, boundary])
	})

	it('takes the fastest connection after the independent filters as its baseline', () => {
		const early = connection({ durationMs: 60 * 60_000, price: 60, departure: '2026-08-19T04:00:00Z' })
		const fastEligible = connection({ durationMs: 2 * 3600_000, price: 50, departure: '2026-08-19T08:00:00Z' })
		const cheapEligible = connection({ durationMs: 3 * 3600_000, price: 20, departure: '2026-08-19T09:00:00Z' })
		const result = filterConnections([{
			from: '', to: '', price: 20, isBest: true, partial: false,
			connections: [early, fastEligible, cheapEligible],
		}], {
			...noFilters(), departureAfterMinutes: 9 * 60, maxExtraDurationMinutes: 60,
		})
		expect(result).toEqual([fastEligible, cheapEligible])
	})

	it('keeps night trips under the detour limit and out of its baseline', () => {
		// Kempten -> Osnabrueck (customer mail, 1.27.0): the overnight ICE was the
		// day's cheapest fare and appeared only once a 20-24 h window removed the
		// faster daytime trains from the baseline.
		const day = connection({ durationMs: 7 * 3600_000, price: 80 })
		const night = connection({
			departure: '2026-08-19T19:00:00Z',
			arrival: '2026-08-20T05:30:00Z',
			durationMs: 10.5 * 3600_000,
			price: 40,
		})
		const interval: FareInterval = { from: '', to: '', price: 40, isBest: true, partial: false, connections: [day, night] }
		const filters = { ...noFilters(), maxExtraDurationMinutes: 60 }
		expect(filterConnections([interval], filters)).toEqual([day, night])
		expect(cheapestUnderFilters([interval], filters)?.connection).toBe(night)

		// A short night hop is not a fast day train: the daytime limit still holds.
		const hop = connection({ departure: '2026-08-19T21:40:00Z', arrival: '2026-08-19T22:20:00Z', durationMs: 40 * 60_000 })
		const slowDay = connection({ durationMs: 8 * 3600_000 + 60_000 })
		expect(filterConnections([{ ...interval, connections: [hop, day, slowDay] }], filters)).toEqual([hop, day])
	})
})

/**
 * One behavioral case for every order the Zug sheet exposes.
 *
 * The component tests own the labels and click wiring; this table owns the
 * actual ranking contract, including unknown data moving behind known values.
 * `Record<ConnectionSort, ...>` makes a newly added sort a compile-time test
 * failure until its behavior is specified here.
 */
describe('every connection sort, field by field', () => {
	const withWait = (
		id: string,
		departure: string,
		price: number,
		durationMs: number,
		occupancy: number | null,
		waitMinutes: number,
	): Connection => {
		const start = new Date(departure).getTime()
		const arrival = new Date(start + durationMs).toISOString()
		const firstArrival = new Date(start + 60 * 60_000).toISOString()
		const legs = waitMinutes === 0
			? [{
				...connection().legs[0], line: id, departure, arrival,
			}]
			: [{
				...connection().legs[0], line: `${id}-1`, departure, arrival: firstArrival,
			}, {
				...connection().legs[0], line: `${id}-2`,
				departure: new Date(Date.parse(firstArrival) + waitMinutes * 60_000).toISOString(),
				arrival,
			}]
		return connection({
			departure,
			arrival,
			durationMs,
			changes: legs.length - 1,
			price,
			occupancy: occupancy === null ? null : { first: occupancy, second: occupancy },
			legs,
			refreshToken: id,
		})
	}

	const a = withWait('A', '2026-08-19T09:00:00Z', 30, 3 * 3600_000, 3, 20)
	const b = withWait('B', '2026-08-19T06:00:00Z', 50, 2 * 3600_000, 1, 0)
	const c = withWait('C', '2026-08-19T08:00:00Z', 40, 4 * 3600_000, null, 10)
	const input = [a, b, c]
	const context: Parameters<typeof sortConnections>[2] = {
		punctualOf: found => new Map<Connection, number | null>([
			[a, 40], [b, 80], [c, null],
		]).get(found) ?? null,
		scoreOf: found => new Map<Connection, number | null>([
			[a, 90], [b, 40], [c, null],
		]).get(found) ?? null,
		transferOf: found => new Map<Connection, number | null>([
			[a, 0.3], [b, 1], [c, null],
		]).get(found) ?? null,
		// C's Flexpreis is not in yet, so it sorts last despite its fare.
		flexOf: found => new Map<Connection, number | null>([
			[a, 90], [b, 60], [c, null],
		]).get(found) ?? null,
	}
	const expected: Record<ConnectionSort, Connection[]> = {
		price: [a, c, b],
		flexpreis: [b, a, c],
		departure: [b, c, a],
		late: [a, c, b],
		duration: [b, a, c],
		occupancy: [b, a, c],
		punctual: [b, a, c],
		score: [a, b, c],
		connection: [b, a, c],
	}

	it.each(Object.entries(expected) as Array<[ConnectionSort, Connection[]]>)('%s', (sort, order) => {
		expect(sortConnections(input, sort, context)).toEqual(order)
	})
})

describe('formatting', () => {
	it('formats durations in hours and minutes', () => {
		expect(formatDuration(90 * 60_000)).toBe('1 h 30 min')
		expect(formatDuration(45 * 60_000)).toBe('45 min')
		expect(formatDuration(null)).toBe('')
	})

	// The calendar column is about 50px wide. The long form wrapped onto two
	// lines in every cell, which doubled the height of every row in the month.
	it('formats a compact duration that fits a calendar column', () => {
		expect(formatDurationShort(90 * 60_000)).toBe('1:30 h')
		expect(formatDurationShort(7 * 3600_000 + 18 * 60_000)).toBe('7:18 h')
		expect(formatDurationShort(45 * 60_000)).toBe('45 min')
		expect(formatDurationShort(null)).toBe('')
	})

	it('pads the minutes, so the column stays the same width all month', () => {
		expect(formatDurationShort(4 * 3600_000 + 4 * 60_000)).toBe('4:04 h')
		expect(formatDurationShort(4 * 3600_000)).toBe('4:00 h')
	})

	it('formats clock times in Berlin local time', () => {
		expect(formatClock('2026-08-19T06:05:00Z')).toBe('08:05')
	})

	it('names a time-of-day band in Berlin hours, not UTC', () => {
		// DB's first band runs 00-07 Berlin time; read as UTC it said "22-05".
		expect(windowLabel('2026-09-03T00:00:00+02:00', '2026-09-03T07:00:00+02:00')).toBe('00–07')
		expect(windowLabel('2026-09-03T19:00:00+02:00', '2026-09-04T00:00:00+02:00')).toBe('19–24')
	})
})

describe('partial fares', () => {
	const complete = connection({ price: 63.99, hasPartialPrice: false })
	const part = connection({ price: 39.99, hasPartialPrice: true, departure: '2026-08-19T07:00:00Z' })

	it('prefers a complete fare over a cheaper one that covers half the journey', () => {
		// Measured: routing Berlin-Muenchen via Leipzig produced a 39.99 EUR
		// interval flagged teilpreis against a 63.99 EUR through fare. Showing
		// the 39.99 as the day's price sends the traveller to a dearer checkout.
		const best = cheapestUnderFilters(
			[{ from: '', to: '', price: 39.99, isBest: true, partial: true, connections: [part, complete] }],
			noFilters(),
		)
		expect(best?.price).toBe(63.99)
		expect(best?.partial).toBe(false)
	})

	it('still shows a partial fare when it is the only one, and says so', () => {
		const best = cheapestUnderFilters(
			[{ from: '', to: '', price: 39.99, isBest: true, partial: true, connections: [part] }],
			noFilters(),
		)
		expect(best?.price).toBe(39.99)
		expect(best?.partial).toBe(true)
	})

	it('carries the flag through the headline fallback, where there is no connection detail', () => {
		const best = cheapestUnderFilters(
			[{ from: '', to: '', price: 39.99, isBest: true, partial: true, connections: [] }],
			noFilters(),
		)
		expect(best?.price).toBe(39.99)
		expect(best?.partial).toBe(true)
		expect(best?.connection).toBeNull()
	})
})

describe('the headline fallback, where there is no connection detail', () => {
	// This path runs for every day restored from the cache, so the partial-fare
	// rule has to hold here too - not only where connections exist.
	const headline = (price: number, partial: boolean) =>
		({ from: '', to: '', price, isBest: false, partial, connections: [] })

	it('prefers a complete interval over a cheaper partial one', () => {
		const best = cheapestUnderFilters([headline(39.99, true), headline(63.99, false)], noFilters())
		expect(best?.price).toBe(63.99)
		expect(best?.partial).toBe(false)
	})

	it('uses a partial interval only when nothing complete exists, and says so', () => {
		const best = cheapestUnderFilters([headline(39.99, true)], noFilters())
		expect(best?.price).toBe(39.99)
		expect(best?.partial).toBe(true)
	})
})

describe('filtering and sorting by punctuality', () => {
	// The lookup is injected rather than imported, so these exercise the real
	// wiring without pulling the 315 KB table into a unit test.
	const punctualOf = (map: Record<string, number>) =>
		(connection: Connection) => map[connection.departure] ?? null

	const at = (departure: string, price: number, occupancy: number | null = null) =>
		connection({
			departure,
			price,
			occupancy: occupancy === null ? null : { first: occupancy, second: occupancy },
		})

	const punctual = punctualOf({
		'2026-08-19T06:00:00Z': 39,
		'2026-08-19T07:00:00Z': 81,
	})

	it('drops a connection below the minimum', () => {
		const filters = { ...noFilters(), minPunctualPercent: 60 }
		expect(matchesFilters(at('2026-08-19T07:00:00Z', 40), filters, false, punctual)).toBe(true)
		expect(matchesFilters(at('2026-08-19T06:00:00Z', 40), filters, false, punctual)).toBe(false)
	})

	it('keeps a connection the table knows nothing about', () => {
		// The table covers ICE, IC and EC only. Treating "no record" as a miss
		// would empty a regional list, which is worse than showing it unranked.
		const filters = { ...noFilters(), minPunctualPercent: 80 }
		expect(matchesFilters(at('2026-08-19T09:00:00Z', 40), filters, false, punctual)).toBe(true)
	})

	it('is inert when no lookup is supplied, which is how the runner sees it', () => {
		const filters = { ...noFilters(), minPunctualPercent: 80 }
		expect(matchesFilters(at('2026-08-19T06:00:00Z', 40), filters)).toBe(true)
	})

	it('counts as an active filter, so the cache is not reused across it', () => {
		expect(hasActiveFilters({ ...noFilters(), minPunctualPercent: 60 })).toBe(true)
		expect(hasActiveFilters(noFilters())).toBe(false)
	})

	it('sorts the most punctual first and pushes unknowns to the end', () => {
		const known = at('2026-08-19T06:00:00Z', 40)
		const best = at('2026-08-19T07:00:00Z', 90)
		const unknown = at('2026-08-19T09:00:00Z', 10)
		const order = sortConnections([known, unknown, best], 'punctual', { punctualOf: punctual })
		expect(order.map(c => c.departure)).toEqual([best.departure, known.departure, unknown.departure])
	})

	it('sorts direct trains and the safest measured transfer first', () => {
		const direct = at('2026-08-19T06:00:00Z', 70)
		const safe = at('2026-08-19T07:00:00Z', 90)
		const risky = at('2026-08-19T08:00:00Z', 40)
		const unknown = at('2026-08-19T09:00:00Z', 10)
		const transferOf = (found: Connection): number | null => new Map<Connection, number | null>([
			[direct, 1], [safe, 0.86], [risky, 0.41], [unknown, null],
		]).get(found) ?? null

		const order = sortConnections([risky, unknown, safe, direct], 'connection', { transferOf })
		expect(order.map(found => found.departure)).toEqual([
			direct.departure, safe.departure, risky.departure, unknown.departure,
		])
	})

	it('sorts the latest departure first', () => {
		const early = at('2026-08-19T06:00:00Z', 70)
		const noon = at('2026-08-19T12:00:00Z', 40)
		const late = at('2026-08-19T21:30:00Z', 90)
		const order = sortConnections([noon, early, late], 'late')
		expect(order.map(found => found.departure)).toEqual([late.departure, noon.departure, early.departure])
	})

	it('sorts the emptiest train first and pushes unknown occupancy to the end', () => {
		const busy = at('2026-08-19T06:00:00Z', 40, 3)
		const empty = at('2026-08-19T07:00:00Z', 90, 1)
		const unknown = at('2026-08-19T09:00:00Z', 10, null)
		const order = sortConnections([busy, unknown, empty], 'occupancy')
		expect(order.map(c => c.departure)).toEqual([empty.departure, busy.departure, unknown.departure])
	})
})

describe('waiting time and night trips', () => {
	const withLegs = (legs: Array<{ departure: string, arrival: string }>, over: Partial<Connection> = {}) =>
		connection({
			departure: legs[0].departure,
			arrival: legs[legs.length - 1].arrival,
			changes: legs.length - 1,
			legs: legs.map(leg => ({
				line: 'ICE 1', product: 'ICE', from: 'A', to: 'B',
				departure: leg.departure, arrival: leg.arrival,
				fromPlatform: null, toPlatform: null, direction: null,
				amenities: [], occupancy: null, cancelled: false,
			})),
			...over,
		} as Partial<Connection>)

	// One change with an 84 minute wait, the case bahnscanner makes visible and a
	// list of departure times hides.
	const longWait = withLegs([
		{ departure: '2026-08-19T19:29:00Z', arrival: '2026-08-19T20:24:00Z' },
		{ departure: '2026-08-19T21:48:00Z', arrival: '2026-08-20T04:30:00Z' },
	])
	const shortWait = withLegs([
		{ departure: '2026-08-19T06:00:00Z', arrival: '2026-08-19T07:00:00Z' },
		{ departure: '2026-08-19T07:12:00Z', arrival: '2026-08-19T09:00:00Z' },
	])
	const direct = withLegs([{ departure: '2026-08-19T06:00:00Z', arrival: '2026-08-19T10:00:00Z' }])

	it('adds up the minutes spent standing, not the whole journey', () => {
		expect(transferWaitMinutes(longWait)).toBe(84)
		expect(transferWaitMinutes(shortWait)).toBe(12)
		expect(transferWaitMinutes(direct)).toBe(0)
	})

	it('drops a connection that waits longer than allowed', () => {
		const filters = { ...noFilters(), maxTransferWaitMinutes: 30 }
		expect(matchesFilters(shortWait, filters)).toBe(true)
		expect(matchesFilters(longWait, filters)).toBe(false)
		expect(matchesFilters(direct, filters)).toBe(true)
	})

	it('reads a night trip from the calendar day, not from how long it takes', () => {
		// A four-hour daytime run is not a night trip; a short hop over midnight is.
		expect(isOvernight(direct)).toBe(false)
		expect(isOvernight(longWait)).toBe(true)
		const midnightHop = withLegs([{ departure: '2026-08-19T21:40:00Z', arrival: '2026-08-19T22:20:00Z' }])
		expect(isOvernight(midnightHop)).toBe(true)
	})

	it('keeps or drops night trips as asked', () => {
		expect(matchesFilters(longWait, { ...noFilters(), overnight: 'exclude' })).toBe(false)
		expect(matchesFilters(direct, { ...noFilters(), overnight: 'exclude' })).toBe(true)
		expect(matchesFilters(longWait, { ...noFilters(), overnight: 'only' })).toBe(true)
		expect(matchesFilters(direct, { ...noFilters(), overnight: 'only' })).toBe(false)
	})

	it('breaks an equal transfer chance by the shorter wait', () => {
		// No measured chance at all: every row ranks alike, so the waiting time
		// decides - the least standing around first.
		const order = sortConnections([longWait, direct, shortWait], 'connection')
		expect(order.map(transferWaitMinutes)).toEqual([0, 12, 84])
	})
})

/**
 * DB attaches its own severity to a journey (`ereignisZusammenfassung`), and it
 * is the difference between news and noise: on Berlin -> Muenchen for 9 Aug 2026
 * a cancellation came through as HOCH while a Bauarbeiten notice naming lines
 * the journey never touches came through as NIEDRIG, riding on every connection
 * of the day. A filter that respected both would empty the calendar.
 */
describe('the disruption filter', () => {
	const disrupted = (priority: Connection['disruption']): Connection =>
		({ ...connection({ price: 30 }), disruption: priority })

	it('is off by default, so a disrupted day still shows its price', () => {
		expect(matchesFilters(disrupted('HOCH'), noFilters())).toBe(true)
	})

	it('drops a connection DB flags as a major disruption', () => {
		const filters = { ...noFilters(), excludeDisrupted: true }
		expect(matchesFilters(disrupted('HOCH'), filters)).toBe(false)
	})

	it('keeps routine notices, which ride on every connection of the day', () => {
		const filters = { ...noFilters(), excludeDisrupted: true }
		expect(matchesFilters(disrupted('MITTEL'), filters)).toBe(true)
		expect(matchesFilters(disrupted('NIEDRIG'), filters)).toBe(true)
		expect(matchesFilters(disrupted(null), filters)).toBe(true)
	})

	it('counts as an active filter, so the cache steps aside for it', () => {
		expect(hasActiveFilters({ ...noFilters(), excludeDisrupted: true })).toBe(true)
		expect(hasActiveFilters(noFilters())).toBe(false)
	})
})

describe('delayLabel', () => {
	// A tester asked for hours once a delay passes one (2026-08-20); below the
	// hour the plain minutes stay, and a round figure drops the "00 min".
	it('keeps sub-hour delays in plain minutes', () => {
		expect(delayLabel(59)).toBe('59 min')
		expect(delayLabel(1)).toBe('1 min')
	})

	it('says hours and minutes past the hour', () => {
		expect(delayLabel(73)).toBe('1 h 13 min')
		expect(delayLabel(163)).toBe('2 h 43 min')
	})

	it('drops the empty minutes on a round hour', () => {
		expect(delayLabel(60)).toBe('1 h')
		expect(delayLabel(120)).toBe('2 h')
	})
})

/**
 * One row per filter field: the value that drops a connection, the connection
 * it keeps, and the proof that the field's default is inert. The rows are
 * checked against `noFilters()` so a filter added later cannot ship without
 * one - a filter that is set and ignored is the shape of bug a user reported
 * for the Deutschlandticket on 2026-08-27.
 */
describe('every instant filter, field by field', () => {
	const busLeg = { ...connection().legs[0], product: 'BUS' }
	const longWait = connection({
		changes: 1,
		legs: [
			{ ...connection().legs[0], departure: '2026-08-19T06:00:00Z', arrival: '2026-08-19T07:00:00Z' },
			{ ...connection().legs[0], departure: '2026-08-19T08:24:00Z', arrival: '2026-08-19T10:00:00Z' },
		],
	})
	const overnight = connection({ arrival: '2026-08-20T04:30:00Z' })
	const punctualOf = (connection: Connection) => (connection.price === 40 ? 50 : 90)
	const scoreOf = (connection: Connection) => (connection.price === 40 ? 40 : 80)

	const rows: Array<{
		key: keyof FareFilters
		active: Partial<FareFilters>
		dropped: Connection
		kept: Connection
	}> = [
		{ key: 'maxDurationHours', active: { maxDurationHours: 3 },
			dropped: connection(), kept: connection({ durationMs: 2 * 3600_000 }) },
		{ key: 'departureAfterMinutes', active: { departureAfterMinutes: 9 * 60 },
			dropped: connection(), kept: connection({ departure: '2026-08-19T08:00:00Z' }) },
		{ key: 'departureBeforeMinutes', active: { departureBeforeMinutes: 7 * 60 },
			dropped: connection(), kept: connection({ departure: '2026-08-19T04:00:00Z' }) },
		{ key: 'arrivalAfterMinutes', active: { arrivalAfterMinutes: 13 * 60 },
			dropped: connection(), kept: connection({ arrival: '2026-08-19T14:00:00Z' }) },
		{ key: 'arrivalBeforeMinutes', active: { arrivalBeforeMinutes: 11 * 60 },
			dropped: connection(), kept: connection({ arrival: '2026-08-19T08:00:00Z' }) },
		{ key: 'excludeBus', active: { excludeBus: true },
			dropped: connection({ legs: [busLeg] }), kept: connection() },
		{ key: 'maxOccupancy', active: { maxOccupancy: 2 },
			dropped: connection({ occupancy: { first: 1, second: 3 } }),
			kept: connection({ occupancy: { first: 3, second: 1 } }) },
		{ key: 'minPunctualPercent', active: { minPunctualPercent: 70 },
			dropped: connection(), kept: connection({ price: 41 }) },
		{ key: 'minScore', active: { minScore: 60 },
			dropped: connection(), kept: connection({ price: 41 }) },
		{ key: 'maxTransferWaitMinutes', active: { maxTransferWaitMinutes: 30 },
			dropped: longWait, kept: connection() },
		{ key: 'overnight', active: { overnight: 'exclude' },
			dropped: overnight, kept: connection() },
		{ key: 'excludeDisrupted', active: { excludeDisrupted: true },
			dropped: connection({ disruption: 'HOCH' }), kept: connection({ disruption: 'NIEDRIG' }) },
	]

	it.each(rows)('$key drops what it names and keeps the rest', ({ active, dropped, kept }) => {
		const filters = { ...noFilters(), ...active }
		expect(matchesFilters(dropped, filters, false, punctualOf, scoreOf)).toBe(false)
		expect(matchesFilters(kept, filters, false, punctualOf, scoreOf)).toBe(true)
	})

	it.each(rows)('$key is inert at its default', ({ dropped }) => {
		expect(matchesFilters(dropped, noFilters(), false, punctualOf, scoreOf)).toBe(true)
	})

	it.each(rows)('$key alone counts as an active filter', ({ active }) => {
		expect(hasActiveFilters({ ...noFilters(), ...active })).toBe(true)
	})

	it('keeps only night trips when asked the other way round', () => {
		const filters = { ...noFilters(), overnight: 'only' as const }
		expect(matchesFilters(overnight, filters)).toBe(true)
		expect(matchesFilters(connection(), filters)).toBe(false)
	})

	it('caps the extra time above the fastest match, which needs the whole day', () => {
		const fast = connection({ durationMs: 2 * 3600_000, price: 60 })
		const interval: FareInterval = { from: '', to: '', price: 40, isBest: true, partial: false, connections: [connection(), fast] }
		expect(filterConnections([interval], { ...noFilters(), maxExtraDurationMinutes: 60 })).toEqual([fast])
		expect(filterConnections([interval], noFilters())).toHaveLength(2)
		expect(hasActiveFilters({ ...noFilters(), maxExtraDurationMinutes: 60 })).toBe(true)
	})

	it('leaves hidden operators to the registry-aware callers, by design', () => {
		const filters = { ...noFilters(), hiddenOperators: ['flixtrain'] }
		expect(matchesFilters(connection(), filters)).toBe(true)
		expect(hasActiveFilters(filters)).toBe(false)
	})

	it('has a row for every filter field', () => {
		const covered = [...rows.map(row => row.key), 'maxExtraDurationMinutes', 'hiddenOperators']
		expect(covered.sort()).toEqual(Object.keys(noFilters()).sort())
	})
})

describe('the Flexpreis order', () => {
	it('ranks by the ladder\'s Flexpreis and pushes rows without one to the end', () => {
		const a = connection({ departure: '2026-08-20T08:00:00+02:00', price: 30 })
		const b = connection({ departure: '2026-08-20T09:00:00+02:00', price: 40 })
		const c = connection({ departure: '2026-08-20T10:00:00+02:00', price: 20 })
		const flex = new Map<Connection, number | null>([[a, 90], [b, 70], [c, null]])
		expect(sortConnections([a, b, c], 'flexpreis', { flexOf: connection => flex.get(connection) ?? null }))
			.toEqual([b, a, c])
		// Without a lookup the Sparpreis breaks every tie.
		expect(sortConnections([a, b, c], 'flexpreis')).toEqual([c, a, b])
	})
})

describe('the calendar cell duration', () => {
	it('shows whole hours from ten hours on and the exact time below', () => {
		expect(formatDurationCell(11 * 3600_000 + 37 * 60_000)).toBe('12 h')
		expect(formatDurationCell(10 * 3600_000 + 2 * 60_000)).toBe('10 h')
		expect(formatDurationCell(7 * 3600_000 + 28 * 60_000)).toBe('7:28 h')
		expect(formatDurationCell(45 * 60_000)).toBe('45 min')
		expect(formatDurationCell(null)).toBe('')
	})
})
