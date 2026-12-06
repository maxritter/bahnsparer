import { describe, expect, it } from 'vitest'
import {
	createDelayTable, decodeRecentRow, decodeRow, delayKey, type RawDelayTable,
} from '../../src/lib/delay-table.js'
import type { Leg } from '../../src/lib/types.js'

const leg = (over: Partial<Leg> = {}): Leg => ({
	line: 'ICE 1005',
	product: 'ICE',
	category: 'ICE',
	number: '1005',
	from: 'Berlin Hbf',
	to: 'München Hbf',
	fromExtId: '8098160',
	toExtId: '8000261',
	departure: '2026-09-14T08:36:00',
	arrival: '2026-09-14T12:46:00',
	fromPlatform: '4',
	toPlatform: '20',
	fromUic: null,
	toUic: null,
	fromPlatformActual: null,
	toPlatformActual: null,
	departureRealtime: null,
	arrivalRealtime: null,
	samePlatformAfter: false,
	direction: 'München Hbf',
	amenities: [],
	occupancy: null,
	cancelled: false,
	...over,
})

const raw = (): RawDelayTable => ({
	von: '2026-01',
	bis: '2026-07',
	quelle: 'Deutsche Bahn, Timetables API, via piebro/deutsche-bahn-data',
	lizenz: 'CC BY 4.0',
	minBeobachtungen: 30,
	puenktlichUnterMinuten: 6,
	felder: ['ankunftPuenktlich', 'ankunftP90', 'ankunftMedian', 'abfahrtPuenktlich',
		'ausfall', 'beobachtungen'],
	zuege: {
		// 51 punctual on arrival, p90 22 min, median 8 min; 55 on departure;
		// 5% cancelled, 209 stops.
		'8000261': { ICE1005: '1f.m.8.1j.5.5t' },
		'8098160': { ICE1005: '1t.9.4.1u.3.5u' },
	},
	basis: {
		// The category layer at Munich: RE trains, 74 punctual on arrival.
		'8000261': { RE: '22.e.3.20.2.a9', ICE: '1n.k.9.1l.4.2s' },
	},
	// The last 30 days disagree about this train at Munich: median 21 min rather
	// than 8, from a much thinner 14 observations.
	aktuell: {
		tage: 30,
		bis: '2026-08-01',
		minBeobachtungen: 10,
		felder: ['ankunftMedian', 'ankunftPuenktlich', 'beobachtungen'],
		zuege: { '8000261': { ICE1005: 'l.u.e' } },
		basis: {},
	},
})

describe('decodeRow', () => {
	it('unpacks base36 values in the documented field order', () => {
		// The builder writes base36 because plain arrays cost 643 KB against 595 KB
		// packed, and the shipped table has a 700 KB ceiling. If this drifts from
		// scripts/build-delay-table.py, every figure in the app is silently wrong.
		expect(decodeRow('1f.m.8.1j.5.5t')).toEqual({
			arrivalPunctualPercent: 51,
			arrivalP90Minutes: 22,
			arrivalMedianMinutes: 8,
			departurePunctualPercent: 55,
			cancelledPercent: 5,
			observations: 209,
		})
	})

	it('round-trips the encoder for every value a percentage can take', () => {
		const encode = (value: number): string => {
			const digits = '0123456789abcdefghijklmnopqrstuvwxyz'
			let out = ''
			let rest = Math.max(0, value)
			do {
				out = digits[rest % 36] + out
				rest = Math.floor(rest / 36)
			} while (rest > 0)
			return out
		}
		for (let percent = 0; percent <= 100; percent++) {
			const packed = [percent, 0, 0, percent, 0, 30].map(encode).join('.')
			expect(decodeRow(packed)?.arrivalPunctualPercent).toBe(percent)
		}
	})

	it('rejects a row with the wrong number of fields rather than guessing', () => {
		expect(decodeRow('1f.m')).toBeNull()
		expect(decodeRow('')).toBeNull()
	})
})

describe('delayKey', () => {
	it('uses the category and number, not the product group', () => {
		// A Nightjet is produktGattung EC_IC but kategorie NJ.
		expect(delayKey(leg({ category: 'NJ', number: '40490', product: 'EC_IC' }))).toBe('NJ40490')
	})

	it('has no key for a walking section', () => {
		expect(delayKey(leg({ category: null, number: null, product: 'WALK' }))).toBeNull()
	})
})

describe('the delay table', () => {
	it('reads the arrival side at the station the leg arrives at', () => {
		const record = createDelayTable(raw()).lookup(leg(), 'to')
		expect(record?.arrivalPunctualPercent).toBe(51)
		expect(record?.observations).toBe(209)
		expect(record?.basis).toBe('train')
	})

	it('reads a different row at the station the leg departs from', () => {
		// The same train is a different proposition at each end of its run, and a
		// transfer needs the feeder's ARRIVAL and the connector's DEPARTURE.
		const record = createDelayTable(raw()).lookup(leg(), 'from')
		expect(record?.arrivalPunctualPercent).toBe(65)
		expect(record?.departurePunctualPercent).toBe(66)
	})

	it('falls back to the category at that station when the train is unknown', () => {
		// A regional train has no per-train row, but its category at that station
		// does - which is what stops one RE leg blanking a whole journey's score.
		const record = createDelayTable(raw()).lookup(leg({ category: 'RE', number: '4711' }), 'to')
		expect(record?.arrivalPunctualPercent).toBe(74)
		expect(record?.basis).toBe('category')
	})

	it('prefers the train row over the category row when both exist', () => {
		// Measured over the window, an individual long-distance train differs from
		// its category-at-station average by 14.9 points on average. The category
		// row is a fallback, never a substitute.
		expect(createDelayTable(raw()).lookup(leg(), 'to')?.basis).toBe('train')
	})

	it('returns null when neither layer knows the station, rather than a default', () => {
		// There is deliberately no national per-category average behind this. A
		// generic number next to a price is the silent default the score exists to
		// avoid.
		expect(createDelayTable(raw()).lookup(leg({ toExtId: '8000105' }), 'to')).toBeNull()
	})

	it('ignores a leading zero on the station id', () => {
		// The open dataset zero-pads EVA numbers to eight digits, the fare API does
		// not. A mismatch would return null for every single train.
		expect(createDelayTable(raw()).lookup(leg({ toExtId: '08000261' }), 'to')?.observations).toBe(209)
	})

	it('carries the window and the licence, which the UI has to show', () => {
		const table = createDelayTable(raw())
		expect(table.from).toBe('2026-01')
		expect(table.to).toBe('2026-07')
		expect(table.licence).toBe('CC BY 4.0')
		expect(table.source).toMatch(/Deutsche Bahn/)
		expect(table.punctualUnderMinutes).toBe(6)
		expect(table.minObservations).toBe(30)
	})
})

describe('the two windows', () => {
	it('answers both windows for the same leg, and they differ', () => {
		// The whole point of shipping a second window: over the last 30 days
		// against 2026-01..2026-07, 73 % of long-distance rows differ by at least
		// 5 points of punctuality and 46 % by at least 10. If these two ever
		// returned the same figure, the recent layer would be dead weight.
		const table = createDelayTable(raw())
		expect(table.lookup(leg(), 'to')?.arrivalMedianMinutes).toBe(8)
		expect(table.recent(leg(), 'to')?.arrivalMedianMinutes).toBe(21)
		expect(table.recent(leg(), 'to')?.observations).toBe(14)
	})

	it('prefers the recent figure, because a shipped recent row means disagreement', () => {
		// The build writes a recent row ONLY where it disagrees with the season
		// row by >= 5 points or >= 3 min, so its presence is the signal.
		expect(createDelayTable(raw()).lateness(leg(), 'to')).toEqual({
			minutes: 21, window: 'recent', observations: 14, basis: 'train',
			days: 30, until: '2026-08-01',
		})
	})

	it('falls back to the season figure where the recent window agrees', () => {
		// The Berlin end has no recent row. That is not "unknown" - it says the
		// last 30 days look like the season, so the season figure stands and the
		// UI must be able to say which window it is showing.
		expect(createDelayTable(raw()).lateness(leg(), 'from')).toEqual({
			minutes: 4, window: 'season', observations: 210, basis: 'train',
			from: '2026-01', to: '2026-07',
		})
	})

	it('states the recent window rather than implying "now"', () => {
		// A figure over "the last 30 days" is only honest with the days and the
		// end date beside it - the data lags the clock by up to a day.
		const table = createDelayTable(raw())
		expect(table.recentDays).toBe(30)
		expect(table.recentUntil).toBe('2026-08-01')
		expect(table.recentMinObservations).toBe(10)
	})

	it('degrades to the season window when the table predates the recent layer', () => {
		// An app updated ahead of its data must not throw, and must not pretend.
		const { aktuell: _dropped, ...older } = raw()
		const table = createDelayTable(older)
		expect(table.recentDays).toBeNull()
		expect(table.recent(leg(), 'to')).toBeNull()
		expect(table.lateness(leg(), 'to')?.window).toBe('season')
	})
})

describe('the table this app actually ships', () => {
	it('parses, and every row has the documented shape', async () => {
		// Deliberately asserts no specific figure: the file is rebuilt monthly and
		// the numbers move. Asserting one would test the data, not the code.
		const shipped = (await import('../../src/data/delays.json')).default as RawDelayTable
		const table = createDelayTable(shipped)
		expect(table.from).toMatch(/^\d{4}-\d{2}$/)
		expect(table.licence).toBe('CC BY 4.0')
		expect(shipped.felder).toEqual([
			'ankunftPuenktlich', 'ankunftP90', 'ankunftMedian', 'abfahrtPuenktlich',
			'ausfall', 'beobachtungen',
		])

		let trainRows = 0
		for (const [eva, rows] of Object.entries(shipped.zuege)) {
			expect(eva).toMatch(/^[1-9]\d*$/)
			for (const [key, packed] of Object.entries(rows)) {
				expect(key).toMatch(/^[A-Z]+\d+$/)
				const row = decodeRow(packed)
				expect(row).not.toBeNull()
				expect(row!.arrivalPunctualPercent).toBeLessThanOrEqual(100)
				expect(row!.cancelledPercent).toBeLessThanOrEqual(100)
				expect(row!.observations).toBeGreaterThanOrEqual(shipped.minBeobachtungen)
				trainRows++
			}
		}
		expect(trainRows).toBeGreaterThan(1000)

		// The base layer is long distance only and therefore SMALL. It used to
		// carry every train type, but a regional leg's fare-API category never
		// matches those keys, so ~10,700 rows were unreachable and were dropped.
		let baseRows = 0
		for (const rows of Object.values(shipped.basis)) {
			for (const [key, packed] of Object.entries(rows)) {
				expect(key).toMatch(/^(ICE|IC|EC)$/)
				expect(decodeRow(packed)).not.toBeNull()
				baseRows++
			}
		}
		expect(baseRows).toBeGreaterThan(100)

		// Breadth lives in the regional layer instead: one row per station, over
		// every non-long-distance type there. It is what stops a regional leg
		// blanking a whole journey's score.
		const regional = Object.entries(shipped.nahverkehr ?? {})
		expect(regional.length).toBeGreaterThan(3000)
		for (const [eva, packed] of regional.slice(0, 200)) {
			expect(eva).toMatch(/^[1-9]\d*$/)
			expect(decodeRow(packed)).not.toBeNull()
		}
	})

	it('ships a recent window whose rows decode and stand on their own floor', async () => {
		// Again asserting shape, not figures. The one number worth pinning is the
		// floor: the recent layer's rows are thinner than the season's by design
		// (a 30-day window gives a daily train about 30 chances, and at n >= 30 it
		// would keep 960 rows instead of 6,625), so every row must carry its own
		// n and none may sit under the floor the header declares.
		const shipped = (await import('../../src/data/delays.json')).default as RawDelayTable
		const recent = shipped.aktuell
		expect(recent).toBeDefined()
		expect(recent!.felder).toEqual(['ankunftMedian', 'ankunftPuenktlich', 'beobachtungen'])
		expect(recent!.tage).toBe(30)
		expect(recent!.bis).toMatch(/^\d{4}-\d{2}-\d{2}$/)

		let rows = 0
		for (const trains of Object.values(recent!.zuege)) {
			for (const packed of Object.values(trains)) {
				const row = decodeRecentRow(packed)
				expect(row).not.toBeNull()
				expect(row!.arrivalPunctualPercent).toBeLessThanOrEqual(100)
				expect(row!.observations).toBeGreaterThanOrEqual(recent!.minBeobachtungen)
				rows++
			}
		}
		expect(rows).toBeGreaterThan(1000)
	})
})
