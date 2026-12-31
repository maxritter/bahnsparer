import { describe, expect, it } from 'vitest'
import { createDelayTable, type RawDelayTable } from '../../src/lib/delay-table.js'
import type { RunStop, TrainRun } from '../../src/lib/db-vendo.js'
import {
	arrivalPlanHintOf, finalFactsOf, liveArrivalFeaturesOf, roundUpToFive,
} from '../../src/components/JourneyCompanionModel.js'
import { createLiveArrivalModel } from '../../src/lib/score.js'
import type { RawLiveArrivalModel } from '../../src/lib/score-arrival-models.js'
import type { Leg } from '../../src/lib/types.js'
import { makeLeg } from '../support/factories.js'

const stop = (overrides: Partial<RunStop> & { name: string }): RunStop => ({
	evaNr: null,
	arrival: null,
	arrivalActual: null,
	departure: null,
	departureActual: null,
	platform: null,
	platformActual: null,
	cancelled: false,
	additional: false,
	occupancy: null,
	delayMinutes: null,
	arrivalDelayMinutes: null,
	departureDelayMinutes: null,
	lat: null,
	lon: null,
	...overrides,
})

const leg = (overrides: Partial<Leg> = {}): Leg => makeLeg({
	line: 'ICE 600',
	product: 'ICE',
	category: 'ICE',
	number: '600',
	from: 'Muenchen Hbf',
	to: 'Koeln Hbf',
	fromExtId: '8000261',
	toExtId: '8000207',
	departure: '2026-08-12T10:00:00+02:00',
	arrival: '2026-08-12T14:00:00+02:00',
	fromPlatform: '11',
	toPlatform: '4',
	...overrides,
})

const sampleTable = () => {
	// Packed order: arrivalPunctual.arrivalP90.arrivalMedian.departurePunctual.cancelled.observations
	const row = [72, 26, 7, 81, 4, 120].map(n => n.toString(36)).join('.')
	const raw: RawDelayTable = {
		von: '2026-01',
		bis: '2026-07',
		quelle: 'DB',
		lizenz: 'CC BY 4.0',
		minBeobachtungen: 30,
		puenktlichUnterMinuten: 6,
		felder: ['ankunftPuenktlich', 'ankunftP90', 'ankunftMedian', 'abfahrtPuenktlich', 'ausfall', 'beobachtungen'],
		zuege: { '8000207': { ICE600: row } },
		basis: {},
	}
	return createDelayTable(raw)
}

const makeRun = (stops: RunStop[]): TrainRun => ({
	line: 'ICE 600',
	number: '600',
	category: 'ICE',
	destination: stops.at(-1)?.name ?? null,
	stops,
	notices: [],
	polyline: [],
})

const sixStopRun = (): TrainRun => makeRun([
	stop({
		name: 'Muenchen Hbf',
		departure: '2026-08-12T10:00:00+02:00',
		departureActual: '2026-08-12T10:02:00+02:00',
		departureDelayMinutes: 2,
		delayMinutes: 2,
	}),
	stop({
		name: 'Ulm Hbf',
		arrival: '2026-08-12T11:10:00+02:00',
		arrivalActual: '2026-08-12T11:15:00+02:00',
		arrivalDelayMinutes: 5,
		departure: '2026-08-12T11:15:00+02:00',
		departureActual: '2026-08-12T11:22:00+02:00',
		departureDelayMinutes: 7,
		delayMinutes: 7,
	}),
	stop({
		name: 'Stuttgart Hbf',
		arrival: '2026-08-12T12:00:00+02:00',
		arrivalActual: '2026-08-12T12:10:00+02:00',
		arrivalDelayMinutes: 10,
		departure: '2026-08-12T12:06:00+02:00',
		departureActual: '2026-08-12T12:18:00+02:00',
		departureDelayMinutes: 12,
		delayMinutes: 12,
	}),
	stop({
		name: 'Mannheim Hbf',
		arrival: '2026-08-12T12:40:00+02:00',
		arrivalActual: '2026-08-12T12:55:00+02:00',
		arrivalDelayMinutes: 15,
		departure: '2026-08-12T12:45:00+02:00',
		departureActual: '2026-08-12T13:02:00+02:00',
		departureDelayMinutes: 17,
		delayMinutes: 17,
	}),
	stop({
		name: 'Frankfurt Flughafen',
		arrival: '2026-08-12T13:15:00+02:00',
		arrivalActual: '2026-08-12T13:35:00+02:00',
		arrivalDelayMinutes: 20,
		departure: '2026-08-12T13:18:00+02:00',
		departureActual: '2026-08-12T13:41:00+02:00',
		departureDelayMinutes: 23,
		delayMinutes: 23,
	}),
	stop({
		name: 'Koeln Hbf',
		arrival: '2026-08-12T14:00:00+02:00',
		arrivalActual: '2026-08-12T14:15:00+02:00',
		arrivalDelayMinutes: 15,
		delayMinutes: 15,
	}),
])

describe('liveArrivalFeaturesOf', () => {
	it('returns NaN momentum features before departure and populates DelayTable priors', () => {
		const finalLeg = leg()
		const run = sixStopRun()
		const facts = finalFactsOf([finalLeg], [run], [{ arrivalDelayMin: 15 }])
		const features = liveArrivalFeaturesOf({
			facts,
			table: sampleTable(),
			nowMs: Date.parse('2026-08-12T09:30:00+02:00'),
		})
		expect(features).not.toBeNull()
		expect(features?.forecastDelay).toBe(15)
		expect(features?.destinationStopIndex).toBe(6)
		expect(features?.histArrivalMedian).toBe(7)
		expect(features?.histArrivalP90).toBe(26)
		expect(features?.histArrivalPunctual).toBe(72)
		expect(features?.histCancelled).toBe(4)
		expect(Number.isNaN(features?.latestPassedStopDelay)).toBe(true)
		expect(Number.isNaN(features?.dbOptimismGap)).toBe(true)
		expect(Number.isNaN(features?.recentDelayDelta)).toBe(true)
		expect(features?.stopsRemaining).toBe(6)
		expect(features?.cancelledEarlierStops).toBe(0)
	})

	it('returns NaN history priors when DelayTable or destination row is missing', () => {
		const finalLeg = leg({ toExtId: '9999999' })
		const run = sixStopRun()
		const facts = finalFactsOf([finalLeg], [run], [{ arrivalDelayMin: 15 }])

		for (const table of [null, undefined, sampleTable()]) {
			const features = liveArrivalFeaturesOf({
				facts,
				table,
				nowMs: Date.parse('2026-08-12T09:30:00+02:00'),
			})
			expect(Number.isNaN(features?.histArrivalMedian)).toBe(true)
			expect(Number.isNaN(features?.histArrivalP90)).toBe(true)
			expect(Number.isNaN(features?.histArrivalPunctual)).toBe(true)
			expect(Number.isNaN(features?.histCancelled)).toBe(true)
		}
	})

	it('computes momentum across 1, 2, 4, and 5 passed stops and distinguishes dwell arrival vs departure', () => {
		const finalLeg = leg()
		const run = sixStopRun()
		const facts = finalFactsOf([finalLeg], [run], [{ arrivalDelayMin: 15 }])

		// 1 passed stop (Muenchen departed at 10:02 with +2)
		const after1 = liveArrivalFeaturesOf({ facts, nowMs: Date.parse('2026-08-12T10:30:00+02:00') })
		expect(after1?.latestPassedStopDelay).toBe(2)
		expect(after1?.dbOptimismGap).toBe(-13)
		expect(Number.isNaN(after1?.recentDelayDelta)).toBe(true)
		expect(after1?.stopsRemaining).toBe(5)

		// Dwelling at Ulm (arrived 11:15 with +5, departs 11:22 with +7) -> uses arrivalDelayMinutes (5)
		const dwelling = liveArrivalFeaturesOf({ facts, nowMs: Date.parse('2026-08-12T11:18:00+02:00') })
		expect(dwelling?.latestPassedStopDelay).toBe(5)
		expect(dwelling?.dbOptimismGap).toBe(-10)
		expect(dwelling?.recentDelayDelta).toBe(3) // 5 - 2
		expect(dwelling?.stopsRemaining).toBe(4)

		// Departed Ulm (2 passed stops: [2, 7])
		const after2 = liveArrivalFeaturesOf({ facts, nowMs: Date.parse('2026-08-12T11:30:00+02:00') })
		expect(after2?.latestPassedStopDelay).toBe(7)
		expect(after2?.recentDelayDelta).toBe(5) // d[1] - d[0] = 7 - 2
		expect(after2?.stopsRemaining).toBe(4)

		// 4 passed stops: [2, 7, 12, 17] -> delta = d[3] - d[0] = 17 - 2 = 15
		const after4 = liveArrivalFeaturesOf({ facts, nowMs: Date.parse('2026-08-12T13:05:00+02:00') })
		expect(after4?.latestPassedStopDelay).toBe(17)
		expect(after4?.dbOptimismGap).toBe(2)
		expect(after4?.recentDelayDelta).toBe(15)
		expect(after4?.stopsRemaining).toBe(2)

		// 5 passed stops: [2, 7, 12, 17, 23] -> delta = d[4] - d[max(0, 5 - 4)] = d[4] - d[1] = 23 - 7 = 16
		const after5 = liveArrivalFeaturesOf({ facts, nowMs: Date.parse('2026-08-12T13:45:00+02:00') })
		expect(after5?.latestPassedStopDelay).toBe(23)
		expect(after5?.dbOptimismGap).toBe(8)
		expect(after5?.recentDelayDelta).toBe(16)
		expect(after5?.stopsRemaining).toBe(1)
	})

	it('counts cancelled earlier stops and excludes them from observed delays', () => {
		const finalLeg = leg()
		const run = sixStopRun()
		run.stops[1] = { ...run.stops[1], cancelled: true }
		const facts = finalFactsOf([finalLeg], [run], [{ arrivalDelayMin: 15 }])

		const features = liveArrivalFeaturesOf({
			facts,
			nowMs: Date.parse('2026-08-12T11:30:00+02:00'),
		})
		expect(features?.cancelledEarlierStops).toBe(1)
		expect(features?.latestPassedStopDelay).toBe(2)
		expect(Number.isNaN(features?.recentDelayDelta)).toBe(true)
		expect(features?.stopsRemaining).toBe(5)
	})

	it('handles finalStopIndex === 0 cleanly', () => {
		const finalLeg = leg({ to: 'Muenchen Hbf' })
		const run = makeRun([
			stop({
				name: 'Muenchen Hbf',
				arrival: '2026-08-12T14:00:00+02:00',
				departure: '2026-08-12T10:00:00+02:00',
				arrivalDelayMinutes: 5,
				delayMinutes: 5,
			}),
		])
		const facts = finalFactsOf([finalLeg], [run], [{ arrivalDelayMin: 5 }])
		const features = liveArrivalFeaturesOf({
			facts,
			nowMs: Date.parse('2026-08-12T13:00:00+02:00'),
		})
		expect(features?.destinationStopIndex).toBe(1)
		expect(features?.stopsRemaining).toBe(1)
		expect(features?.cancelledEarlierStops).toBe(0)
		expect(Number.isNaN(features?.latestPassedStopDelay)).toBe(true)
	})
})

const rawV2: RawLiveArrivalModel = {
	schemaVersion: 2,
	target: 'arrival-delay-minutes-from-live-db-forecast',
	merkmale: [
		'forecastDelay', 'minutesUntilScheduledArrival', 'plannedElapsed',
		'destinationStopIndex', 'arrivalHour', 'isWeekend', 'isRegional',
		'histArrivalP90', 'dbOptimismGap', 'stopsRemaining', 'cancelledEarlierStops',
	],
	horizons: [15, 30, 60, 120, 360],
	p50: { basis: 15, baeume: [] },
	// Feature 8 is dbOptimismGap: if NaN go left (+2), else > 5 goes right (+10)
	p90: { basis: 16, baeume: [[8, 5, 2, 10, 1]] },
	p90OffsetMinutes: 0,
	runtimeContract: { p90AtLeastP50: true, dbForecastRemainsPrimary: true },
}

describe('arrivalPlanHintOf', () => {
	const at = (iso: string): number => Date.parse(iso)

	it('rounds a planning time up to the next five minutes', () => {
		expect(roundUpToFive('18:58')).toBe('19:00')
		expect(roundUpToFive('19:00')).toBe('19:00')
		expect(roundUpToFive('23:57')).toBe('00:00')
	})

	it('names the passed stop and keeps the worsening trend behind a tap', () => {
		const facts = finalFactsOf([leg()], [sixStopRun()], [{ arrivalDelayMin: 15 }])
		// After Frankfurt Flughafen (+23, DB says +15 at Koeln): gap 8 routes the
		// p90 to 26 min, 11 min after DB's time -> 14:26, shown as 14:30.
		const hint = arrivalPlanHintOf({
			model: createLiveArrivalModel(rawV2), facts, table: sampleTable(),
			nowMs: at('2026-08-12T13:45:00+02:00'), staleLive: false,
		})
		expect(hint).toEqual({
			clock: '14:30',
			reason: 'In Frankfurt Flughafen schon +23 min',
			trend: 'In den letzten 3 Halten +16 min verloren',
		})
	})

	it('stays quiet when the cautious time is under 10 min after DB', () => {
		const facts = finalFactsOf([leg()], [sixStopRun()], [{ arrivalDelayMin: 15 }])
		// Before departure the gap is unknown: p90 18 is only 3 min after DB's +15.
		expect(arrivalPlanHintOf({
			model: createLiveArrivalModel(rawV2), facts, table: sampleTable(),
			nowMs: at('2026-08-12T09:30:00+02:00'), staleLive: false,
		})).toBeNull()
	})

	it('falls back to the train\'s own record as the one reason', () => {
		const facts = finalFactsOf([leg()], [sixStopRun()], [{ arrivalDelayMin: 15 }])
		const hint = arrivalPlanHintOf({
			model: createLiveArrivalModel({ ...rawV2, p90: { basis: 30, baeume: [] } }),
			facts, table: sampleTable(),
			nowMs: at('2026-08-12T09:30:00+02:00'), staleLive: false,
		})
		expect(hint).toEqual({ clock: '14:30', reason: 'ICE 600 kam bisher meist sp\u00e4ter an', trend: null })
		// Without a table the plan line stands alone.
		expect(arrivalPlanHintOf({
			model: createLiveArrivalModel({ ...rawV2, p90: { basis: 30, baeume: [] } }),
			facts, table: null,
			nowMs: at('2026-08-12T09:30:00+02:00'), staleLive: false,
		})).toEqual({ clock: '14:30', reason: null, trend: null })
	})

	it('goes quiet with stale live data, a cancelled destination and near arrival', () => {
		const model = createLiveArrivalModel({ ...rawV2, p90: { basis: 30, baeume: [] } })
		const facts = finalFactsOf([leg()], [sixStopRun()], [{ arrivalDelayMin: 15 }])
		const nowMs = at('2026-08-12T09:30:00+02:00')
		expect(arrivalPlanHintOf({ model, facts, table: sampleTable(), nowMs, staleLive: true })).toBeNull()
		const cancelled = finalFactsOf([leg({ cancelled: true })], [sixStopRun()], [{ arrivalDelayMin: 15 }])
		expect(arrivalPlanHintOf({ model, facts: cancelled, table: sampleTable(), nowMs, staleLive: false })).toBeNull()
		expect(arrivalPlanHintOf({
			model, facts, table: sampleTable(), nowMs: at('2026-08-12T13:50:00+02:00'), staleLive: false,
		})).toBeNull()
	})

	it('uses past arrivals before the live window while DB reports under +5 min', () => {
		const model = createLiveArrivalModel(rawV2)
		// Eight hours ahead: outside the model's 360 min and before any train run.
		const nowMs = at('2026-08-12T06:00:00+02:00')
		const noLive = finalFactsOf([leg()], [null], [{}])
		expect(arrivalPlanHintOf({ model, facts: noLive, table: sampleTable(), nowMs, staleLive: false })).toEqual({
			clock: '14:30', reason: 'ICE 600 kam bisher meist sp\u00e4ter an', trend: null,
		})
		const onTime = finalFactsOf([leg()], [sixStopRun()], [{ arrivalDelayMin: 0 }])
		expect(arrivalPlanHintOf({ model, facts: onTime, table: sampleTable(), nowMs, staleLive: false })?.clock).toBe('14:30')
		const late = finalFactsOf([leg()], [null], [{ arrivalDelayMin: 5 }])
		expect(arrivalPlanHintOf({ model, facts: late, table: sampleTable(), nowMs, staleLive: false })).toBeNull()
	})

	it('needs the train itself, often late, with enough arrivals for the historical hint', () => {
		const nowMs = at('2026-08-12T06:00:00+02:00')
		const facts = finalFactsOf([leg()], [null], [{}])
		const tableWith = (row: number[], key: 'zuege' | 'basis' = 'zuege') => createDelayTable({
			von: '2026-01', bis: '2026-07', quelle: 'DB', lizenz: 'CC BY 4.0',
			minBeobachtungen: 10, puenktlichUnterMinuten: 6,
			felder: ['ankunftPuenktlich', 'ankunftP90', 'ankunftMedian', 'abfahrtPuenktlich', 'ausfall', 'beobachtungen'],
			zuege: key === 'zuege' ? { '8000207': { ICE600: row.map(n => n.toString(36)).join('.') } } : {},
			basis: key === 'basis' ? { '8000207': { ICE: row.map(n => n.toString(36)).join('.') } } : {},
		})
		const hint = (table: ReturnType<typeof createDelayTable>) =>
			arrivalPlanHintOf({ model: null, facts, table, nowMs, staleLive: false })
		expect(hint(tableWith([72, 26, 7, 81, 4, 29]))).toBeNull()
		expect(hint(tableWith([72, 26, 5, 81, 4, 120]))).toBeNull()
		expect(hint(tableWith([72, 9, 7, 81, 4, 120]))).toBeNull()
		expect(hint(tableWith([72, 26, 7, 81, 4, 120], 'basis'))).toBeNull()
	})
})
