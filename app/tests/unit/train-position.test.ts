import { describe, expect, it } from 'vitest'
import type { RunStop, TrainRun } from '../../src/lib/db-vendo.js'
import { estimateTrainPosition, TRAIN_POSITION_FRESH_MS } from '../../src/lib/train-position.js'

const start = Date.parse('2026-09-30T10:00:00Z')
const iso = (minutes: number) => new Date(start + minutes * 60_000).toISOString()
const stop = (over: Partial<RunStop>): RunStop => ({
	name: '', evaNr: null, arrival: null, arrivalActual: null, departure: null, departureActual: null,
	platform: null, platformActual: null, cancelled: false, additional: false,
	occupancy: null, delayMinutes: null, lat: null, lon: null, ...over,
})
const run = (): TrainRun => ({
	line: 'ICE 703', number: '703', category: 'ICE', destination: 'B', notices: [],
	stops: [stop({ name: 'A', departure: iso(0), departureActual: iso(0), lat: 50, lon: 10 }),
		stop({ name: 'B', arrival: iso(60), arrivalActual: iso(60), lat: 51, lon: 11 })],
	polyline: [{ lat: 50, lon: 10 }, { lat: 50, lon: 11 }, { lat: 51, lon: 11 }],
})

describe('the position of the passenger\'s own train', () => {
	it('follows track distance around a bend rather than cutting across it', () => {
		const at = start + 30 * 60_000
		const position = estimateTrainPosition(run(), at, at)
		expect(position.state).toBe('between')
		expect(position.point?.lon).toBeCloseTo(11, 3)
		expect(position.point?.lat).toBeGreaterThan(50)
		expect(position.point?.lat).toBeLessThan(50.3)
	})
	it('orients a reversed supplied polyline in journey order', () => {
		const one = run(), at = start + 30 * 60_000
		expect(estimateTrainPosition({ ...one, polyline: [...one.polyline].reverse() }, at, at).point)
			.toEqual(estimateTrainPosition(one, at, at).point)
	})
	it('honours the realtime forecasts, including a delayed departure', () => {
		const one = run()
		one.stops[0].departureActual = iso(20)
		one.stops[1].arrivalActual = iso(80)
		const at = start + 10 * 60_000
		expect(estimateTrainPosition(one, at, at)).toMatchObject({ state: 'before', point: { lat: 50, lon: 10 } })
	})
	it('stays on the station during a dwell and at the final stop after arrival', () => {
		const one = run()
		one.stops[1].departure = iso(70)
		one.stops[1].departureActual = iso(70)
		one.stops.push(stop({ name: 'C', arrival: iso(90), arrivalActual: iso(90), lat: 51.5, lon: 11 }))
		expect(estimateTrainPosition(one, start + 65 * 60_000, start + 65 * 60_000))
			.toMatchObject({ state: 'at-stop', point: { lat: 51, lon: 11 } })
		expect(estimateTrainPosition(one, start + 95 * 60_000, start + 95 * 60_000))
			.toMatchObject({ state: 'arrived', point: { lat: 51.5, lon: 11 } })
	})
	it('freezes at the last answer when its freshness expires', () => {
		const answered = start + 30 * 60_000
		expect(estimateTrainPosition(run(), answered + TRAIN_POSITION_FRESH_MS + 1, answered))
			.toMatchObject({ stale: true, point: estimateTrainPosition(run(), answered, answered).point })
	})
	it('does not invent movement between successful rail responses', () => {
		const answered = start + 30 * 60_000
		expect(estimateTrainPosition(run(), answered + 30_000, answered).point)
			.toEqual(estimateTrainPosition(run(), answered, answered).point)
	})
	it('does not claim a moving point from schedule alone, missing track or coordinates', () => {
		const one = run(), at = start + 30 * 60_000
		one.stops[0].departureActual = null
		one.stops[1].arrivalActual = null
		expect(estimateTrainPosition(one, at, at).point).toBeNull()
		expect(estimateTrainPosition(run(), at, null).point).toBeNull()
		expect(estimateTrainPosition({ ...run(), polyline: [] }, at, at).point).toBeNull()
		const missing = run(); missing.stops[1].lon = null
		expect(estimateTrainPosition(missing, at, at).point).toBeNull()
	})
	it('rejects invalid geography, cancelled runs and inconsistent times', () => {
		const one = run(), at = start + 30 * 60_000
		one.polyline[1].lat = NaN
		expect(estimateTrainPosition(one, at, at).point).toBeNull()
		const cancelled = run(); cancelled.stops.forEach(stop => { stop.cancelled = true })
		expect(estimateTrainPosition(cancelled, at, at).state).toBe('unknown')
		const badTime = run(); badTime.stops[0].departureActual = iso(70)
		badTime.stops[0].arrival = iso(-10)
		expect(estimateTrainPosition(badTime, at, at).state).toBe('at-stop')
	})
})
