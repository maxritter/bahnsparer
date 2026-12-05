import { describe, expect, it } from 'vitest'
import {
	bookingGuidance, SIGNIFICANT_PRICE_GAP_RATIO,
} from '../../src/lib/booking-guidance.js'
import { CACHE_MINUTES } from '../../src/lib/history.js'
import {
	defaultFareOptions, emptyWatchState, noFilters,
	type DayObservation, type Watch,
} from '../../src/lib/types.js'

const DAY = '2026-09-04'
const NOW = new Date('2026-08-19T09:00:00Z').getTime()

const points = (...prices: number[]): DayObservation[] =>
	prices.map((price, index) => ({ at: index + 1, price, connection: null }))

const watch = (over: Partial<Watch> = {}): Watch => ({
	id: 'w1',
	origin: { id: 'berlin', extId: '8011160', name: 'Berlin Hbf' },
	destination: { id: 'munich', extId: '8000261', name: 'Muenchen Hbf' },
	options: defaultFareOptions(),
	filters: noFilters(),
	threshold: null,
	days: 1,
	dates: [DAY],
	createdAt: 0,
	...emptyWatchState(),
	...over,
})

describe('bookingGuidance', () => {
	it('surfaces a second chance when a fixed day returns to its earlier low', () => {
		const lastSeenAt = NOW - 10 * 60_000
		const guidance = bookingGuidance(watch({
			observations: { [DAY]: points(40, 60, 40) },
			lastSeenAt: { [DAY]: lastSeenAt },
		}), DAY, NOW)

		expect(guidance).toEqual({
			kind: 'returned-low', current: 40, low: 40, previous: 60,
			observations: 3, lastSeenAt,
		})
	})

	it('surfaces only a meaningful gap above the earlier low', () => {
		const lastSeenAt = NOW - 10 * 60_000
		const guidance = bookingGuidance(watch({
			observations: { [DAY]: points(40, 60, 48) },
			lastSeenAt: { [DAY]: lastSeenAt },
		}), DAY, NOW)

		expect(SIGNIFICANT_PRICE_GAP_RATIO).toBe(1.2)
		expect(guidance).toEqual({
			kind: 'above-prior-low', current: 48, low: 40, difference: 8,
			observations: 3, lastSeenAt,
		})
	})

	it('stays quiet when the row already compares the current price directly with the low', () => {
		expect(bookingGuidance(watch({
			observations: { [DAY]: points(40, 48) },
			lastSeenAt: { [DAY]: NOW },
		}), DAY, NOW)).toBeNull()
	})

	it('stays quiet for a first new low already explained by the price move', () => {
		expect(bookingGuidance(watch({
			observations: { [DAY]: points(55, 40) },
			lastSeenAt: { [DAY]: NOW },
		}), DAY, NOW)).toBeNull()
	})

	it('stays quiet for a small gap that would add noise, not a decision', () => {
		expect(bookingGuidance(watch({
			observations: { [DAY]: points(40, 47.99) },
			lastSeenAt: { [DAY]: NOW },
		}), DAY, NOW)).toBeNull()
	})

	it('stays quiet until the exact day has enough fresh history', () => {
		expect(bookingGuidance(watch({
			observations: { [DAY]: points(40) },
			lastSeenAt: { [DAY]: NOW },
		}), DAY, NOW)).toBeNull()
		expect(bookingGuidance(watch({
			observations: { [DAY]: points(40, 60, 40) },
			lastSeenAt: { [DAY]: NOW - CACHE_MINUTES * 60_000 - 1 },
		}), DAY, NOW)).toBeNull()
	})

	it('stays out of flexible and recurring watches', () => {
		expect(bookingGuidance(watch({
			dates: [DAY, '2026-09-05'], days: 2,
			observations: { [DAY]: points(40, 60, 40) },
			lastSeenAt: { [DAY]: NOW },
		}), DAY, NOW)).toBeNull()
		expect(bookingGuidance(watch({
			repeat: { weekdays: [1], weeks: 4 },
			observations: { [DAY]: points(40, 60, 40) },
			lastSeenAt: { [DAY]: NOW },
		}), DAY, NOW)).toBeNull()
	})
})
