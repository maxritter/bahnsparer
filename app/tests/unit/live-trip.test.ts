import { describe, it, expect } from 'vitest'
import type { RunStop } from '../../src/lib/db-vendo.js'
import {
	computeLiveStatus,
	nextStopIndex,
	indexOfStop,
	indexOfStopByName,
	arrivalAlarmAt,
	isZugbindungLifted,
	stopKey,
	arrivalMs,
	departureMs,
} from '../../src/lib/live-trip.js'

// A 4-stop run A -> B -> C -> D, planned, all times Berlin summer (+02:00).
const stop = (over: Partial<RunStop> & { name: string }): RunStop => ({
	name: over.name,
	evaNr: over.evaNr ?? null,
	arrival: over.arrival ?? null,
	arrivalActual: over.arrivalActual ?? null,
	departure: over.departure ?? null,
	departureActual: over.departureActual ?? null,
	platform: over.platform ?? null,
	platformActual: over.platformActual ?? null,
	cancelled: over.cancelled ?? false,
	additional: over.additional ?? false,
	occupancy: over.occupancy ?? null,
	delayMinutes: over.delayMinutes ?? null,
	lat: over.lat ?? null,
	lon: over.lon ?? null,
})

const RUN: RunStop[] = [
	stop({ name: 'A', evaNr: '1', departure: '2026-08-12T10:00:00+02:00', delayMinutes: 0 }),
	stop({ name: 'B', evaNr: '2', arrival: '2026-08-12T10:30:00+02:00', departure: '2026-08-12T10:32:00+02:00', delayMinutes: 0 }),
	stop({ name: 'C', evaNr: '3', arrival: '2026-08-12T11:00:00+02:00', departure: '2026-08-12T11:02:00+02:00', delayMinutes: 0 }),
	stop({ name: 'D', evaNr: '4', arrival: '2026-08-12T11:30:00+02:00', delayMinutes: 0 }),
]

const at = (iso: string): number => Date.parse(iso)

describe('nextStopIndex', () => {
	it('is the stop the train has not yet departed', () => {
		// 10:15: left A (dep 10:00), heading to B (dep 10:32).
		expect(nextStopIndex(RUN, at('2026-08-12T10:15:00+02:00'))).toBe(1)
	})

	it('is the origin before departure', () => {
		expect(nextStopIndex(RUN, at('2026-08-12T09:50:00+02:00'))).toBe(0)
	})

	it('is the final stop once everything is departed', () => {
		// The final stop has no departure, so it stays "next" until arrival.
		expect(nextStopIndex(RUN, at('2026-08-12T11:20:00+02:00'))).toBe(3)
	})
})

describe('computeLiveStatus', () => {
	it('keeps a punctual or unknown destination arrival separate from a late departure there', () => {
		for (const arrivalDelayMinutes of [0, null]) {
			const destination = { ...RUN[2], arrivalDelayMinutes, delayMinutes: 44 }
			const status = computeLiveStatus([RUN[0], RUN[1], destination], 0, 2, at('2026-08-12T10:15:00+02:00'))
			expect(status?.destDelay).toBe(arrivalDelayMinutes)
		}
	})

	it('is "before" until the train leaves the boarding stop', () => {
		const s = computeLiveStatus(RUN, 0, 3, at('2026-08-12T09:50:00+02:00'))
		expect(s?.phase).toBe('before')
		expect(s?.nextStopIndex).toBe(0)
	})

	it('is "running" mid-journey, with the right stop count and ETA', () => {
		const s = computeLiveStatus(RUN, 0, 3, at('2026-08-12T10:15:00+02:00'))
		expect(s?.phase).toBe('running')
		expect(s?.nextStopIndex).toBe(1)
		expect(s?.minutesToDest).toBe(75) // 10:15 -> 11:30
		expect(s?.stopsToDest).toBe(3) // B, C, D still to come
		expect(s?.destArrivalPlanned).toBe('2026-08-12T11:30:00+02:00')
	})

	it('is "arrived" once past the alighting stop', () => {
		const s = computeLiveStatus(RUN, 0, 3, at('2026-08-12T11:35:00+02:00'))
		expect(s?.phase).toBe('arrived')
	})

	it('counts the next stop inclusively when it IS the destination', () => {
		// 11:10: C departed (11:02), only D to come; alight at D.
		const s = computeLiveStatus(RUN, 2, 3, at('2026-08-12T11:10:00+02:00'))
		expect(s?.nextStopIndex).toBe(3)
		expect(s?.stopsToDest).toBe(1) // "noch 1 Halt", never 0
	})

	it('reads the prognosed (late) arrival, not the planned one', () => {
		const late: RunStop[] = [
			RUN[0],
			RUN[1],
			stop({ name: 'C', evaNr: '3', arrival: '2026-08-12T11:00:00+02:00', departure: '2026-08-12T11:02:00+02:00', departureActual: '2026-08-12T11:12:00+02:00', delayMinutes: 10 }),
			stop({ name: 'D', evaNr: '4', arrival: '2026-08-12T11:30:00+02:00', arrivalActual: '2026-08-12T11:45:00+02:00', delayMinutes: 15 }),
		]
		const s = computeLiveStatus(late, 0, 3, at('2026-08-12T11:00:00+02:00'))
		expect(s?.nextStopIndex).toBe(2) // C not yet departed (actual 11:12)
		expect(s?.destArrivalActual).toBe('2026-08-12T11:45:00+02:00')
		expect(s?.destDelay).toBe(15)
		expect(s?.minutesToDest).toBe(45) // 11:00 -> 11:45 actual
		expect(s?.currentDelay).toBe(10) // the delay at the next stop, C
	})

	it('reports the destination ARRIVAL delay, not the departure delay', () => {
		// Regression: at an intermediate alight stop DB's delayMinutes is the
		// DEPARTURE delay; the Ankunft chip + Zugbindung must use arrival delay.
		const withDwell: RunStop[] = [
			stop({ name: 'A', evaNr: '1', departure: '2026-08-12T10:00:00+02:00' }),
			stop({
				name: 'B', evaNr: '2',
				arrival: '2026-08-12T10:30:00+02:00', arrivalActual: '2026-08-12T10:45:00+02:00', // +15 arrival
				departure: '2026-08-12T10:32:00+02:00', departureActual: '2026-08-12T10:57:00+02:00', // +25 departure
				delayMinutes: 25, // parseHalt's departure-preferred value
			}),
			stop({ name: 'C', evaNr: '3', arrival: '2026-08-12T11:30:00+02:00' }),
		]
		const s = computeLiveStatus(withDwell, 0, 1, at('2026-08-12T10:20:00+02:00'))
		expect(s?.destDelay).toBe(15) // arrival delay at B, not the 25 departure delay
	})

	it('clamps out-of-range indices instead of throwing', () => {
		const s = computeLiveStatus(RUN, -5, 99, at('2026-08-12T10:15:00+02:00'))
		expect(s?.destArrivalPlanned).toBe('2026-08-12T11:30:00+02:00') // clamped to D
	})

	it('returns null for an empty run', () => {
		expect(computeLiveStatus([], 0, 0, at('2026-08-12T10:15:00+02:00'))).toBeNull()
	})
})

describe('indexOfStop', () => {
	it('finds a stop by its key', () => {
		expect(indexOfStop(RUN, '3', 0)).toBe(2)
	})

	it('falls back when the key is null or missing', () => {
		expect(indexOfStop(RUN, null, 3)).toBe(3)
		expect(indexOfStop(RUN, 'nope', 3)).toBe(3)
	})
})

describe('indexOfStopByName', () => {
	it('matches a stop name ignoring case and surrounding space', () => {
		expect(indexOfStopByName(RUN, '  c ')).toBe(2)
		expect(indexOfStopByName(RUN, 'D')).toBe(3)
	})

	it('is -1 for no name or no match', () => {
		expect(indexOfStopByName(RUN, null)).toBe(-1)
		expect(indexOfStopByName(RUN, 'Kassel')).toBe(-1)
	})
})

describe('arrivalAlarmAt', () => {
	it('is the lead time before the prognosed arrival', () => {
		const now = at('2026-08-12T11:00:00+02:00')
		expect(arrivalAlarmAt('2026-08-12T11:30:00+02:00', 5, now)).toBe(at('2026-08-12T11:25:00+02:00'))
	})

	it('is null when the alarm moment has already passed', () => {
		const now = at('2026-08-12T11:27:00+02:00')
		expect(arrivalAlarmAt('2026-08-12T11:30:00+02:00', 5, now)).toBeNull()
	})

	it('is null without an arrival time', () => {
		expect(arrivalAlarmAt(null, 5, at('2026-08-12T11:00:00+02:00'))).toBeNull()
	})
})

describe('isZugbindungLifted', () => {
	it('lifts at 20 minutes and above, not below', () => {
		expect(isZugbindungLifted(19)).toBe(false)
		expect(isZugbindungLifted(20)).toBe(true)
		expect(isZugbindungLifted(87)).toBe(true)
	})
	it('is false when the delay is unknown', () => {
		expect(isZugbindungLifted(null)).toBe(false)
	})
})

describe('stop time helpers', () => {
	it('keys a stop by eva number, else name', () => {
		expect(stopKey(RUN[0])).toBe('1')
		expect(stopKey(stop({ name: 'X' }))).toBe('X')
	})

	it('prefers the actual time over the planned one', () => {
		const s = stop({ name: 'B', arrival: '2026-08-12T10:30:00+02:00', arrivalActual: '2026-08-12T10:34:00+02:00', departure: '2026-08-12T10:32:00+02:00' })
		expect(arrivalMs(s)).toBe(at('2026-08-12T10:34:00+02:00'))
		expect(departureMs(s)).toBe(at('2026-08-12T10:32:00+02:00'))
	})
})
