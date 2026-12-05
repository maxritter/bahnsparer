import { describe, expect, it, vi } from 'vitest'
import type { BoardRow, RunStop, TrainRun, VendoApi } from '../../src/lib/db-vendo.js'
import { refreshTrackedJourney } from '../../src/lib/journey-refresh.js'
import type { TrackedJourney, TrackedLeg } from '../../src/lib/journeys.js'
import { defaultFareOptions } from '../../src/lib/types.js'

const leg = (over: Partial<TrackedLeg> = {}): TrackedLeg => ({
	line: 'ICE 691',
	category: 'ICE',
	number: '691',
	from: 'Berlin Hbf',
	to: 'M\u00fcnchen Hbf',
	fromExtId: '8011160',
	toExtId: '8000261',
	departure: '2026-08-12T08:00:00+02:00',
	arrival: '2026-08-12T12:00:00+02:00',
	fromPlatform: '7',
	toPlatform: '12',
	actualArrival: null,
	cancelled: false,
	...over,
})

const journey = (over: Partial<TrackedJourney> = {}): TrackedJourney => ({
	id: 'journey-1',
	createdAt: 1,
	legs: [leg()],
	farePaidEur: 39.99,
	lastCheckedAt: null,
	options: defaultFareOptions(),
	...over,
})

const stop = (over: Partial<RunStop>): RunStop => ({
	name: 'Berlin Hbf',
	evaNr: '8011160',
	arrival: null,
	arrivalActual: null,
	departure: '2026-08-12T08:00:00+02:00',
	departureActual: null,
	platform: '7',
	platformActual: null,
	cancelled: false,
	additional: false,
	occupancy: null,
	delayMinutes: null,
	lat: null,
	lon: null,
	...over,
})

const trainRun = (stops: RunStop[]): TrainRun => ({
	line: 'ICE 691',
	number: '691',
	category: 'ICE',
	destination: 'M\u00fcnchen Hbf',
	stops,
	notices: [],
	polyline: [],
})

const boardRow = (): BoardRow => ({
	zuglaufId: 'run-1',
	line: 'ICE 691',
	towards: 'M\u00fcnchen Hbf',
	platform: '7',
	platformActual: null,
	time: '2026-08-12T08:00:00+02:00',
	timeActual: null,
	delayMinutes: null,
	cancelled: false,
	notes: [],
	hasCoachSequence: false,
})

const api = (run: TrainRun | null): VendoApi => ({
	searchStations: vi.fn(async () => []),
	nearbyStations: vi.fn(async () => []),
	departures: vi.fn(async () => run ? [boardRow()] : []),
	arrivals: vi.fn(async () => []),
	trainRun: vi.fn(async () => run ?? trainRun([])),
})

describe('explicitly re-reading a tracked connection', () => {
	it('reports a cancelled booked stop without overwriting the booked timetable', async () => {
		const run = trainRun([
			stop({ occupancy: { first: 1, second: 2 } }),
			stop({
				name: 'M\u00fcnchen Hbf',
				evaNr: '8000261',
				arrival: '2026-08-12T12:00:00+02:00',
				departure: null,
				platform: '12',
				cancelled: true,
				occupancy: { first: 2, second: 3 },
			}),
		])

		const refreshed = await refreshTrackedJourney(api(run), journey(), 100)

		expect(refreshed.legs[0].arrival).toBe('2026-08-12T12:00:00+02:00')
		expect(refreshed.legs[0].occupancy).toEqual({ first: 2, second: 3 })
		expect(refreshed.connectionCheck).toMatchObject({ checkedAt: 100, resolvedLegs: 1, totalLegs: 1 })
		expect(refreshed.connectionCheck?.changes).toContainEqual({
			kind: 'stop-cancelled', legIndex: 0, station: 'M\u00fcnchen Hbf',
		})
	})

	it('records changed live times and platforms relative to the booked connection', async () => {
		const run = trainRun([
			stop({ departureActual: '2026-08-12T08:15:00+02:00', platformActual: '8' }),
			stop({
				name: 'M\u00fcnchen Hbf', evaNr: '8000261',
				arrival: '2026-08-12T12:00:00+02:00', arrivalActual: '2026-08-12T12:20:00+02:00',
				departure: null, platform: '12', platformActual: '14',
			}),
		])

		const refreshed = await refreshTrackedJourney(api(run), journey(), 100)

		expect(refreshed.connectionCheck?.changes.map(change => change.kind)).toEqual([
			'departure-time', 'departure-platform', 'arrival-time', 'arrival-platform',
		])
		expect(refreshed.legs[0]).toMatchObject({ fromPlatformActual: '8', toPlatformActual: '14' })
	})

	it('reports a booked stop that disappeared from the current train run', async () => {
		const refreshed = await refreshTrackedJourney(api(trainRun([stop({})])), journey(), 100)

		expect(refreshed.connectionCheck?.changes).toContainEqual({
			kind: 'stop-missing', legIndex: 0, station: 'M\u00fcnchen Hbf',
		})
	})

	it('keeps the connection intact when DB cannot resolve the train', async () => {
		const original = journey()
		const refreshed = await refreshTrackedJourney(api(null), original, 100)

		expect(refreshed.legs).toEqual(original.legs)
		expect(refreshed.connectionCheck).toEqual({
			checkedAt: 100, resolvedLegs: 0, totalLegs: 1, changes: [],
		})
	})
})
