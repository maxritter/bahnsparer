import { describe, expect, it } from 'vitest'
import type { TrackedJourney, TrackedLeg } from '../../src/lib/journeys.js'
import type { Watch } from '../../src/lib/types.js'
import { journeySaving } from '../../src/lib/journey-stats.js'

const trackedLeg = (over: Partial<TrackedLeg> = {}): TrackedLeg => ({
	line: 'ICE 1005',
	category: 'ICE',
	number: '1005',
	from: 'Berlin Hbf',
	to: 'München Hbf',
	fromExtId: '8011160',
	toExtId: '8000261',
	departure: '2026-07-03T08:00:00+02:00',
	arrival: '2026-07-03T12:00:00+02:00',
	actualArrival: null,
	cancelled: false,
	...over,
})

const journey = (over: Partial<TrackedJourney> = {}): TrackedJourney => ({
	id: 'j1',
	// After both observations below, so a baseline is admissible at all.
	createdAt: Date.parse('2026-07-02T10:00:00+02:00'),
	legs: [trackedLeg()],
	farePaidEur: null,
	lastCheckedAt: null,
	options: { firstClass: false, travellers: [{ type: 'ERWACHSENER', bahncard: null }] },
	...over,
} as unknown as TrackedJourney)

/** A watch on the same route, carrying an observed price series for 3 July. */
const watch = (prices: Array<[number, number]>, over: Partial<Watch> = {}): Watch => ({
	id: 'w1',
	origin: { id: 'A=1@L=8011160@', extId: '8011160', name: 'Berlin Hbf' },
	destination: { id: 'A=1@L=8000261@', extId: '8000261', name: 'München Hbf' },
	options: { firstClass: false, travellers: [{ type: 'ERWACHSENER', bahncard: null }] },
	filters: {},
	threshold: null,
	days: 28,
	knownPrices: {},
	notifiedPrices: {},
	cursor: 0,
	observations: {
		'2026-07-03': prices.map(([at, price]) => ({ at, price, connection: null })),
	},
	...over,
} as unknown as Watch)

const AT_JUNE = Date.parse('2026-06-02T09:00:00+02:00')
const AT_JULY = Date.parse('2026-07-01T09:00:00+02:00')

describe('journeySaving', () => {
	it('measures what was paid against the HIGHEST price seen for that day', () => {
		const saving = journeySaving(
			journey({ farePaidEur: 39.99 }),
			[watch([[AT_JUNE, 79.99], [AT_JULY, 49.99]])],
		)

		expect(saving).not.toBeNull()
		expect(saving?.baselineEur).toBe(79.99)
		expect(saving?.baselineAt).toBe(AT_JUNE)
		expect(saving?.savedEur).toBeCloseTo(40, 2)
	})

	it('is null when the traveller never said what they paid', () => {
		// Half a subtraction is not a saving.
		expect(journeySaving(journey(), [watch([[AT_JUNE, 79.99]])])).toBeNull()
	})

	it('is null when no watch ever priced that day, never zero', () => {
		// No baseline is not "you saved nothing" - nobody looked.
		expect(journeySaving(journey({ farePaidEur: 39.99 }), [])).toBeNull()
	})

	it('does not borrow a baseline from a different route', () => {
		const elsewhere = watch([[AT_JUNE, 120]], {
			origin: { id: 'x', extId: '8000105', name: 'Frankfurt (Main) Hbf' },
		} as unknown as Partial<Watch>)

		expect(journeySaving(journey({ farePaidEur: 39.99 }), [elsewhere])).toBeNull()
	})

	it('does not borrow a baseline from a different travel day', () => {
		const otherDay = watch([], {
			observations: { '2026-08-03': [{ at: AT_JUNE, price: 99, connection: null }] },
		} as unknown as Partial<Watch>)

		expect(journeySaving(journey({ farePaidEur: 39.99 }), [otherDay])).toBeNull()
	})

	it('ignores a price that only appeared AFTER the journey was recorded', () => {
		// The normal case, not an edge one: a Sparpreis contingent sells out as the
		// day approaches, so the highest price ever seen is usually a late one. A
		// 199.99 Flexpreis in July is not money saved on a fare bought in June -
		// the traveller could never have paid it instead.
		const bookedAt = Date.parse('2026-06-10T10:00:00+02:00')
		const saving = journeySaving(
			journey({ farePaidEur: 49.99, createdAt: bookedAt }),
			[watch([[AT_JUNE, 55.99], [AT_JULY, 199.99]])],
		)

		expect(saving?.baselineEur).toBe(55.99)
		expect(saving?.savedEur).toBeCloseTo(6, 2)
	})

	it('uses the real DB booking time instead of the later import time', () => {
		const saving = journeySaving(
			journey({
				farePaidEur: 49.99,
				bookedAt: Date.parse('2026-06-01T10:00:00+02:00'),
				createdAt: Date.parse('2026-08-01T10:00:00+02:00'),
			}),
			[watch([[AT_JUNE, 55.99]])],
		)

		expect(saving).toBeNull()
	})

	it('is null when every observation postdates the booking', () => {
		// Not a saving of zero - there is no admissible baseline at all.
		const saving = journeySaving(
			journey({ farePaidEur: 49.99, createdAt: Date.parse('2026-06-01T10:00:00+02:00') }),
			[watch([[AT_JULY, 199.99]])],
		)

		expect(saving).toBeNull()
	})

	it('does not borrow a baseline from a watch priced under different options', () => {
		// mergeConfigs treats a stored price as belonging to the query that found
		// it. A first-class watch's 189.99 is not the alternative to a
		// second-class 49.99 fare, and reporting 140 EUR saved would be a lie.
		const firstClass = watch([[AT_JUNE, 189.99]], {
			options: { firstClass: true, travellers: [{ type: 'ERWACHSENER', bahncard: null }] },
		} as unknown as Partial<Watch>)

		expect(journeySaving(journey({ farePaidEur: 49.99 }), [firstClass])).toBeNull()
	})

	it('does not borrow a baseline from a watch for a different party', () => {
		const twoAdults = watch([[AT_JUNE, 159.98]], {
			options: {
				firstClass: false,
				travellers: [
					{ type: 'ERWACHSENER', bahncard: null },
					{ type: 'ERWACHSENER', bahncard: null },
				],
			},
		} as unknown as Partial<Watch>)

		expect(journeySaving(journey({ farePaidEur: 49.99 }), [twoAdults])).toBeNull()
	})

	it('matches options regardless of the key order two code paths built them in', () => {
		const reordered = watch([[AT_JUNE, 79.99]], {
			options: { travellers: [{ bahncard: null, type: 'ERWACHSENER' }], firstClass: false },
		} as unknown as Partial<Watch>)

		expect(journeySaving(journey({ farePaidEur: 39.99 }), [reordered])?.savedEur).toBeCloseTo(40, 2)
	})

	it('is null for a journey that never recorded which options it was searched under', () => {
		// An unknown query cannot be matched, and the absence must not resolve to
		// a figure measured under some other query.
		const older = journey({ farePaidEur: 39.99 })
		delete (older as { options?: unknown }).options

		expect(journeySaving(older, [watch([[AT_JUNE, 79.99]])])).toBeNull()
	})

	it('reports no saving rather than a negative one when the fare beat every price seen', () => {
		const saving = journeySaving(
			journey({ farePaidEur: 89.99 }),
			[watch([[AT_JUNE, 49.99]])],
		)

		expect(saving?.savedEur).toBe(0)
	})
})
