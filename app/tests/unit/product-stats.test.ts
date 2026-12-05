import { describe, expect, it } from 'vitest'
import { journeyOverviewStats, watchOverviewStats } from '../../src/lib/product-stats.js'
import type { TrackedJourney, TrackedLeg } from '../../src/lib/journeys.js'
import { defaultFareOptions, emptyWatchState, noFilters, type DayObservation, type Watch } from '../../src/lib/types.js'

const leg = (over: Partial<TrackedLeg> = {}): TrackedLeg => ({
	line: 'ICE 691',
	category: 'ICE',
	number: '691',
	from: 'Berlin Hbf',
	to: 'München Hbf',
	fromExtId: '8098160',
	toExtId: '8000261',
	departure: '2026-08-12T08:00:00+02:00',
	arrival: '2026-08-12T12:00:00+02:00',
	actualArrival: null,
	cancelled: false,
	...over,
})

const journey = (id: string, over: Partial<TrackedJourney> = {}): TrackedJourney => ({
	id,
	createdAt: Date.parse('2026-08-10T10:00:00+02:00'),
	legs: [leg()],
	farePaidEur: null,
	lastCheckedAt: null,
	...over,
})

const station = (name: string) => ({ id: `id-${name}`, extId: name, name })

const observation = (at: number, price: number): DayObservation => ({
	at,
	price,
	connection: null,
})

const watch = (
	id: string,
	observations: Record<string, DayObservation[]>,
	paused = false,
): Watch => ({
	...emptyWatchState(),
	id,
	origin: station(`${id}-from`),
	destination: station(`${id}-to`),
	options: defaultFareOptions(),
	filters: noFilters(),
	threshold: null,
	days: 1,
	dates: Object.keys(observations),
	createdAt: 0,
	paused,
	observations,
})

describe('journeyOverviewStats', () => {
	it('counts only measured arrivals when calculating punctuality', () => {
		const now = Date.parse('2026-08-13T12:00:00+02:00')
		const journeys = [
			journey('on-time', {
				legs: [leg({ actualArrival: '2026-08-12T12:05:00+02:00' })],
			}),
			journey('late', {
				legs: [
					leg({ to: 'Nürnberg Hbf', arrival: '2026-08-12T10:00:00+02:00' }),
					leg({
						from: 'Nürnberg Hbf', departure: '2026-08-12T10:20:00+02:00',
						actualArrival: '2026-08-12T12:18:00+02:00',
					}),
				],
			}),
			journey('cancelled', { legs: [leg({ cancelled: true })] }),
			journey('upcoming', {
				legs: [leg({
					departure: '2026-08-20T08:00:00+02:00',
					arrival: '2026-08-20T12:00:00+02:00',
				})],
			}),
		]

		const stats = journeyOverviewStats(journeys, now)

		// The break: treating missing realtime as zero would make the cancelled and
		// upcoming journeys look punctual and inflate the rate to 75 or 100 percent.
		expect(stats).toEqual({
			totalJourneys: 4,
			totalTrains: 5,
			measuredArrivals: 2,
			onTimeArrivals: 1,
			onTimeRate: 50,
			totalDelayMinutes: 23,
			openJourneys: 1,
			// No watches were passed, so no journey has a price series behind it.
			// Zero saved over zero measured, never a saving claimed for four trips.
			savedEur: 0,
			savingsMeasured: 0,
		})
	})

	it('leaves punctuality unknown until an arrival was captured', () => {
		const now = Date.parse('2026-08-13T12:00:00+02:00')

		expect(journeyOverviewStats([journey('missed')], now).onTimeRate).toBeNull()
	})
})

describe('watchOverviewStats', () => {
	it('reports observed drops without presenting them as booked savings', () => {
		const watches = [
			watch('w1', {
				'2026-08-20': [
					observation(1_000, 90),
					observation(2_000, 60),
					observation(3_000, 70),
					observation(4_000, 50),
				],
				'2026-08-21': [observation(1_000, 40)],
			}),
			watch('w2', {
				'2026-08-22': [observation(1_000, 100), observation(2_000, 80)],
			}, true),
		]

		// w2 is paused: its day is not among the priced days the strip credits
		// to the active alerts, while its drop still counts as observed.
		expect(watchOverviewStats(watches)).toEqual({
			totalAlerts: 2,
			activeAlerts: 1,
			pricedDays: 2,
			priceDrops: 3,
			largestDropEur: 30,
		})
	})

	it('does not invent a price drop from a single observation', () => {
		const stats = watchOverviewStats([
			watch('w1', { '2026-08-20': [observation(1_000, 49.99)] }),
		])

		expect(stats.priceDrops).toBe(0)
		expect(stats.largestDropEur).toBeNull()
	})

	it('does not count an ended alert as active for the displayed day', () => {
		const stats = watchOverviewStats([
			watch('ended', { '2026-08-01': [observation(1_000, 49.99)] }),
		], '2026-08-18')

		expect(stats.activeAlerts).toBe(0)
	})
})
