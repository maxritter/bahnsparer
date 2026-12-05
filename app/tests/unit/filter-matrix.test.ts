import { describe, expect, it } from 'vitest'
import {
	cheapestUnderFilters, filterConnections, isOvernight, matchesFilters, type PunctualLookup, type ScoreLookup,
} from '../../src/lib/filters.js'
import { noFilters, type Connection, type FareFilters, type FareInterval } from '../../src/lib/types.js'

/*
 * Every pair of filter settings over one realistic day, checked against the
 * invariants a traveller relies on. A customer found the overnight ICE hidden
 * by the default detour limit (1.27.0) only by setting a time window - a
 * combination no single-filter test exercised. These properties fail for any
 * future combination that hides, reveals or prices rows inconsistently.
 */

const leg = (product: string, departure: string, arrival: string) => ({
	line: `${product} 1`, product, from: 'A', to: 'B', departure, arrival,
	fromPlatform: null, toPlatform: null, direction: null, amenities: [], occupancy: null, cancelled: false,
}) as unknown as Connection['legs'][number]

// Berlin is UTC+1 on 2026-11-03.
const trip = (id: string, departure: string, arrival: string, over: Partial<Connection> = {}): Connection & { id: string } => ({
	id,
	departure,
	arrival,
	durationMs: Date.parse(arrival) - Date.parse(departure),
	changes: 0,
	price: 50,
	legs: [leg('ICE', departure, arrival)],
	stopovers: [],
	occupancy: null,
	notices: [],
	hasPartialPrice: false,
	cancelled: false,
	...over,
}) as Connection & { id: string }

const twoLegs = (departure: string, change: string, onward: string, arrival: string, product = 'ICE') =>
	[leg('ICE', departure, change), leg(product, onward, arrival)]

const DAY = [
	trip('early-fast', '2026-11-03T05:00:00Z', '2026-11-03T11:00:00Z', { price: 89 }),
	trip('mid-cheap', '2026-11-03T08:00:00Z', '2026-11-03T14:30:00Z', { price: 39, changes: 1,
		legs: twoLegs('2026-11-03T08:00:00Z', '2026-11-03T10:00:00Z', '2026-11-03T10:50:00Z', '2026-11-03T14:30:00Z') }),
	trip('slow-detour', '2026-11-03T10:00:00Z', '2026-11-03T18:30:00Z', { price: 29 }),
	trip('bus', '2026-11-03T12:00:00Z', '2026-11-03T18:00:00Z', { price: 25, changes: 1,
		legs: twoLegs('2026-11-03T12:00:00Z', '2026-11-03T14:00:00Z', '2026-11-03T14:10:00Z', '2026-11-03T18:00:00Z', 'BUS') }),
	trip('full', '2026-11-03T14:00:00Z', '2026-11-03T20:00:00Z', { price: 45, occupancy: { first: 2, second: 4 } }),
	trip('disrupted', '2026-11-03T15:00:00Z', '2026-11-03T21:00:00Z', { price: 35, disruption: 'HOCH' } as Partial<Connection>),
	trip('late-day', '2026-11-03T17:00:00Z', '2026-11-03T22:30:00Z', { price: 59 }),
	trip('night', '2026-11-03T20:00:00Z', '2026-11-04T06:30:00Z', { price: 19 }),
	trip('night-hop', '2026-11-03T22:40:00Z', '2026-11-03T23:20:00Z', { price: 9 }),
	trip('partial', '2026-11-03T09:00:00Z', '2026-11-03T15:00:00Z', { price: 15, hasPartialPrice: true }),
	trip('pending', '2026-11-03T11:00:00Z', '2026-11-03T17:00:00Z', { price: null, pricePending: true }),
	trip('unpriced', '2026-11-03T13:00:00Z', '2026-11-03T19:00:00Z', { price: null }),
]
const INTERVALS: FareInterval[] = [{ from: '', to: '', price: 15, isBest: true, partial: false, connections: DAY }]

const PUNCTUAL: Record<string, number> = { 'early-fast': 92, 'mid-cheap': 61, 'slow-detour': 78, 'late-day': 85 }
const punctualOf: PunctualLookup = connection => PUNCTUAL[(connection as Connection & { id: string }).id] ?? null
const scoreOf: ScoreLookup = connection => {
	const value = punctualOf(connection)
	return value === null ? null : value - 5
}

/** Two or three meaningful settings per field; null/default is the third. */
const VARIANTS: { [K in keyof FareFilters]?: FareFilters[K][] } = {
	maxDurationHours: [6, 9],
	maxExtraDurationMinutes: [60, 120],
	departureAfterMinutes: [9 * 60, 20 * 60],
	departureBeforeMinutes: [12 * 60, 23 * 60 + 59],
	arrivalAfterMinutes: [15 * 60],
	arrivalBeforeMinutes: [18 * 60, 23 * 60 + 59],
	excludeBus: [true],
	maxOccupancy: [2, 3],
	minPunctualPercent: [70, 90],
	minScore: [70],
	maxTransferWaitMinutes: [30, 60],
	overnight: ['exclude', 'only'],
	excludeDisrupted: [true],
}
type Setting = { key: keyof FareFilters, value: unknown }
const SETTINGS: Setting[] = Object.entries(VARIANTS)
	.flatMap(([key, values]) => (values as unknown[]).map(value => ({ key: key as keyof FareFilters, value })))

const apply = (...settings: Setting[]): FareFilters =>
	settings.reduce<FareFilters>((filters, { key, value }) => ({ ...filters, [key]: value }), noFilters())
const ids = (filters: FareFilters): string[] =>
	filterConnections(INTERVALS, filters, false, punctualOf, scoreOf).map(row => (row as Connection & { id: string }).id)
const label = (settings: Setting[]) => settings.map(({ key, value }) => `${key}=${String(value)}`).join(' + ')

const PAIRS: Setting[][] = SETTINGS.flatMap((first, index) =>
	SETTINGS.slice(index + 1).filter(second => second.key !== first.key).map(second => [first, second]))

describe('every pair of filter settings', () => {
	const unfiltered = ids(noFilters())

	it('starts from every bookable row, including pending fares, and never an unpriced one', () => {
		expect(unfiltered).toContain('pending')
		expect(unfiltered).not.toContain('unpriced')
	})

	it('only ever removes rows, so the hidden count is never negative', () => {
		for (const pair of PAIRS) {
			const shown = ids(apply(...pair))
			expect(shown.every(id => unfiltered.includes(id)), label(pair)).toBe(true)
		}
	})

	it('keeps only rows that every individual setting accepts', () => {
		for (const pair of PAIRS) {
			for (const id of ids(apply(...pair))) {
				const row = DAY.find(candidate => candidate.id === id) as Connection
				for (const setting of pair) {
					if (setting.key === 'maxExtraDurationMinutes') continue
					expect(matchesFilters(row, apply(setting), false, punctualOf, scoreOf), `${id}: ${label(pair)}`).toBe(true)
				}
			}
		}
	})

	it('narrows monotonically when a setting is added, except through the detour baseline', () => {
		for (const pair of PAIRS) {
			if (pair.some(setting => setting.key === 'maxExtraDurationMinutes')) continue
			const both = ids(apply(...pair))
			for (const single of pair) {
				const alone = ids(apply(single))
				expect(both.every(id => alone.includes(id)), label(pair)).toBe(true)
			}
		}
	})

	it('never lets the detour limit hide a night trip', () => {
		for (const pair of PAIRS) {
			if (!pair.some(setting => setting.key === 'maxExtraDurationMinutes')) continue
			const withoutDetour = pair.filter(setting => setting.key !== 'maxExtraDurationMinutes')
			const nightBefore = ids(apply(...withoutDetour)).filter(id => isOvernight(DAY.find(row => row.id === id) as Connection))
			const after = ids(apply(...pair))
			expect(nightBefore.every(id => after.includes(id)), label(pair)).toBe(true)
		}
	})

	it('prices the day with the cheapest complete row that is actually listed', () => {
		for (const pair of [...PAIRS, ...SETTINGS.map(setting => [setting])]) {
			const filters = apply(...pair)
			const listed = filterConnections(INTERVALS, filters)
			const best = cheapestUnderFilters(INTERVALS, filters)
			const complete = listed.filter(row => typeof row.price === 'number' && !row.hasPartialPrice)
			if (complete.length === 0) continue
			const cheapest = Math.min(...complete.map(row => row.price as number))
			expect(best?.price, label(pair)).toBe(cheapest)
			expect(best?.partial, label(pair)).toBe(false)
			expect(listed, label(pair)).toContain(best?.connection)
		}
	})
})

describe('the default search filters', () => {
	it('list the cheap night train and price the day with it', () => {
		const defaults = apply({ key: 'maxExtraDurationMinutes', value: 60 })
		expect(ids(defaults)).toEqual(expect.arrayContaining(['night', 'night-hop', 'early-fast', 'mid-cheap']))
		expect(ids(defaults)).not.toContain('slow-detour')
		expect(cheapestUnderFilters(INTERVALS, defaults)?.price).toBe(9)
	})
})
