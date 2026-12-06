import { describe, expect, it } from 'vitest'
import { journeyWatch, journeyWatchOrigin, journeyWatchPlan, type JourneyWatchProfile } from '../../src/lib/journey-watch.js'
import type { TrackedJourney, TrackedLeg } from '../../src/lib/journeys.js'
import { defaultFareOptions, type Traveller } from '../../src/lib/types.js'
import { watchedDays } from '../../src/lib/watch-check.js'

// Erkner -> Berlin Hbf on RE 1 with the Deutschlandticket, then the paid
// ICE 1507 to Nuernberg Hbf, on Monday 30 November 2026.
const feeder = (over: Partial<TrackedLeg> = {}): TrackedLeg => ({
	line: 'RE 1', category: 'RE', number: '1',
	from: 'Erkner', to: 'Berlin Hbf', fromExtId: '8010113', toExtId: '8011160',
	departure: '2026-11-30T06:52:00+01:00', arrival: '2026-11-30T07:16:00+01:00',
	actualArrival: '2026-11-30T07:16:00+01:00', cancelled: false,
	...over,
})

const ice = (over: Partial<TrackedLeg> = {}): TrackedLeg => ({
	line: 'ICE 1507', category: 'ICE', number: '1507',
	from: 'Berlin Hbf', to: 'Nürnberg Hbf', fromExtId: '8011160', toExtId: '8000284',
	departure: '2026-11-30T07:30:00+01:00', arrival: '2026-11-30T10:24:00+01:00',
	actualArrival: '2026-11-30T10:24:00+01:00', cancelled: false,
	...over,
})

const BC25: Traveller = { type: 'ERWACHSENER', bahncard: 'BC25_2', deutschlandTicket: true }

const journey = (over: Partial<TrackedJourney> = {}): TrackedJourney => ({
	id: 'commute', createdAt: 0, legs: [feeder(), ice()], farePaidEur: 34.99, lastCheckedAt: null,
	options: { ...defaultFareOptions(), travellers: [BC25] },
	...over,
})

const profile = (over: Partial<JourneyWatchProfile> = {}): JourneyWatchProfile => ({
	travellers: [BC25], firstClass: false, ...over,
})

const TODAY = '2026-12-06'

describe('a price alert from a travelled commute', () => {
	it('watches only the paid ICE from the node, on the trip weekday, around the booked train', () => {
		const plan = journeyWatchPlan(journey(), profile())
		expect(plan).not.toBeNull()
		const watch = journeyWatch(plan!, { id: 'w1', createdAt: 1, today: TODAY })

		expect(watch.origin).toEqual({ id: 'A=1@O=Berlin Hbf@L=8011160@', extId: '8011160', name: 'Berlin Hbf' })
		expect(watch.destination).toMatchObject({ extId: '8000284', name: 'Nürnberg Hbf' })
		// Monday, eight weeks ahead like a hand-made weekday rule.
		expect(watch.repeat).toEqual({ weekdays: [0], weeks: 8 })
		expect(watchedDays(watch, TODAY)).toEqual([
			'2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28',
			'2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25',
		])
		// 30 minutes either side of the 07:30 departure.
		expect(watch.filters.departureAfterMinutes).toBe(7 * 60)
		expect(watch.filters.departureBeforeMinutes).toBe(8 * 60)
		expect(watch.filters.arrivalBeforeMinutes).toBeNull()
		// The trip's class and BahnCard; no limit; nothing of the full route.
		expect(watch.options.firstClass).toBe(false)
		expect(watch.options.travellers).toEqual([BC25])
		expect(watch.options.deutschlandTicketOnly).toBe(false)
		expect(watch.options.via).toEqual([])
		expect(watch.threshold).toBeNull()
		expect(watch.fromJourney).toEqual({
			origin: 'Erkner', destination: 'Nürnberg Hbf', feeder: ['RE 1'], node: 'Berlin Hbf',
		})
	})

	it('keeps the weekdays and limit chosen in the sheet', () => {
		const plan = journeyWatchPlan(journey(), profile())!
		const watch = journeyWatch(plan, { id: 'w1', createdAt: 1, today: TODAY, weekdays: [4, 0, 4], threshold: 29.99 })
		expect(watch.repeat?.weekdays).toEqual([0, 4])
		expect(watch.threshold).toBe(29.99)
	})

	it('takes first class from a DB booking recorded without search options', () => {
		const plan = journeyWatchPlan(journey({ options: undefined, booking: { travelClass: 'first' } }), profile())
		expect(plan?.options.firstClass).toBe(true)
		expect(plan?.options.travellers).toEqual([BC25])
	})

	it('reads the booked route, not a rescue connection taken later', () => {
		const rescued = journey({ legs: [feeder(), ice({ line: 'ICE 1509', departure: '2026-11-30T08:30:00+01:00' })], bookedLegs: [feeder(), ice()] })
		expect(journeyWatchPlan(rescued, profile())?.departureMinutes).toBe(7 * 60 + 30)
	})

	it('clamps the window at midnight', () => {
		const late = journey({ legs: [feeder(), ice({ departure: '2026-11-30T00:10:00+01:00' })] })
		const plan = journeyWatchPlan(late, profile())!
		expect(plan.filters.departureAfterMinutes).toBe(0)
		expect(plan.filters.departureBeforeMinutes).toBe(40)
	})
})

describe('no node, no alert (fail closed)', () => {
	it.each([
		['the profile has no Deutschlandticket', journey(), profile({ travellers: [{ ...BC25, deutschlandTicket: false }] })],
		['only one of two profile travellers holds one', journey(),
			profile({ travellers: [BC25, { type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false }] })],
		['the journey starts with the paid train', journey({ legs: [ice()] }), profile()],
		['the first train has an unknown category', journey({ legs: [feeder({ category: 'XYZ' }), ice()] }), profile()],
		['the first train has no category', journey({ legs: [feeder({ category: null }), ice()] }), profile()],
		['every train is covered', journey({ legs: [feeder(), feeder({ from: 'Berlin Hbf', to: 'Potsdam Hbf', fromExtId: '8011160', toExtId: '8012666' })] }), profile()],
		['the feeder crosses the border', journey({
			legs: [feeder({ from: 'Děčín', fromExtId: '5455602', to: 'Dresden Hbf', toExtId: '8010085' }),
				ice({ from: 'Dresden Hbf', fromExtId: '8010085' })],
		}), profile()],
		['the node has no DB station id', journey({ legs: [feeder({ toExtId: null }), ice({ fromExtId: null })] }), profile()],
		['the departure is unreadable', journey({ legs: [feeder(), ice({ departure: 'unbekannt' })] }), profile()],
	])('%s', (_case, trip, owner) => {
		expect(journeyWatchPlan(trip, owner)).toBeNull()
	})

	it('moves the node before a train whose category proves nothing', () => {
		const unknown = feeder({ line: 'XYZ 9', category: 'XYZ', from: 'Berlin Hbf', to: 'Berlin Südkreuz', fromExtId: '8011160', toExtId: '8011113' })
		const plan = journeyWatchPlan(journey({
			legs: [feeder(), unknown, ice({ from: 'Berlin Südkreuz', fromExtId: '8011113' })],
		}), profile())
		expect(plan?.node.name).toBe('Berlin Hbf')
		expect(plan?.paidLeg.line).toBe('XYZ 9')
	})

	it('reads a stored origin line defensively', () => {
		expect(journeyWatchOrigin({ origin: 'Erkner', destination: 'N', feeder: ['RE 1'], node: 'B' })).not.toBeNull()
		expect(journeyWatchOrigin({ origin: 'Erkner', destination: 'N', feeder: 'RE 1', node: 'B' })).toBeNull()
		expect(journeyWatchOrigin(undefined)).toBeNull()
	})
})
