import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import type { DbApi } from '../../src/lib/db-api.js'
import type { Connection, Leg } from '../../src/lib/types.js'
import type { VendoApi, BoardRow, RunStop, TrainRun } from '../../src/lib/db-vendo.js'
import { resolveJourneyLive, resolveLegDelays, resolveJourneyDelays } from '../../src/lib/journey-resolve.js'
import { clearJourneyRunReferences } from '../../src/lib/journey-run-reference.js'
import { createVendoApi } from '../../src/lib/db-vendo.js'
import {
	makeBoardRow, makeConnection, makeDbApi, makeFareOptions, makeLeg, makeStation, mockCall, type DbApiStub,
} from '../support/factories.js'

beforeEach(() => {
	clearJourneyRunReferences()
	vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-08-12T09:45:00+02:00'))
})
afterEach(() => vi.restoreAllMocks())

const leg = (over: Partial<Leg>): Leg => makeLeg({
	line: 'ICE 148', product: 'ICE', category: null, number: null,
	from: 'Berlin Hbf', to: 'Hannover Hbf', fromExtId: '8011160', toExtId: '8000152',
	departure: '2026-08-12T10:00:00+02:00', arrival: '2026-08-12T11:30:00+02:00',
	...over,
})

const boardRow = (over: Partial<BoardRow>): BoardRow => makeBoardRow({
	zuglaufId: 'Z1', line: 'ICE 148', towards: 'Muenchen', platform: '7',
	time: '2026-08-12T10:00:00+02:00', delayMinutes: 0, hasCoachSequence: undefined, ...over,
})

const runStop = (name: string, delayMinutes: number | null): RunStop => ({
	name, evaNr: null, arrival: null, arrivalActual: null, departure: null, departureActual: null,
	platform: null, platformActual: null, cancelled: false, additional: false, occupancy: null,
	delayMinutes, lat: null, lon: null,
})

// Unstubbed methods answer undefined, as the plain vi.fn() they always were.
const fakeApi = (over: Partial<VendoApi>): VendoApi => ({
	searchStations: vi.fn<VendoApi['searchStations']>(),
	nearbyStations: vi.fn<VendoApi['nearbyStations']>(),
	departures: vi.fn<VendoApi['departures']>(),
	arrivals: vi.fn<VendoApi['arrivals']>(),
	trainRun: vi.fn<VendoApi['trainRun']>(),
	...over,
})

describe('resolveLegDelays', () => {
	it('can reopen a delayed ride after its scheduled arrival without a cached run', async () => {
		const one = leg({})
		const liveRun: TrainRun = { line: 'ICE 148', number: '148', category: 'ICE', destination: one.to,
			stops: [runStop(one.from, 5), runStop(one.to, 55)], notices: [], polyline: [] }
		const api = fakeApi({ departures: vi.fn(async () => []),
			arrivals: vi.fn(async () => [boardRow({ time: one.arrival })]),
			trainRun: vi.fn(async () => liveRun) })
		const live = await resolveJourneyLive(api, [one], { nowMs: Date.parse('2026-08-12T11:50:00+02:00') })
		expect(live.delays[0].arrivalDelayMin).toBe(55)
		expect(api.arrivals).toHaveBeenCalledOnce()
		expect(api.departures).not.toHaveBeenCalled()
	})

	it('uses the arrival event at an intermediate destination, including an on-time arrival', async () => {
		const one = leg({})
		for (const arrivalDelay of [0, 37]) {
			clearJourneyRunReferences()
			const api = createVendoApi({ transport: async request => ({ status: 200,
				body: JSON.stringify(request.url.includes('/zuglauf/') ? {
					mitteltext: 'ICE 148', zugnummer: '148', halte: [{
						ort: { name: one.to }, ankunftsDatum: one.arrival,
						ezAnkunftsDatum: new Date(Date.parse(one.arrival) + arrivalDelay * 60_000).toISOString(),
						abgangsDatum: '2026-08-12T11:35:00+02:00', ezAbgangsDatum: '2026-08-12T12:19:00+02:00',
					}],
				} : { bahnhofstafelAbfahrtPositionen: [{
					mitteltext: 'ICE 148', zuglaufId: 'event-pairs', abgangsDatum: one.departure,
				}] }),
			}) })
			const live = await resolveJourneyLive(api, [one])
			expect(live.delays[0].arrivalDelayMin).toBe(arrivalDelay)
		}
	})

	it('rejects a different train returned by the run endpoint on the first lookup', async () => {
		const api = fakeApi({ departures: vi.fn(async () => [boardRow({})]),
			trainRun: vi.fn(async () => ({ line: 'RE 5', stops: [runStop('Hannover Hbf', 22)] } as TrainRun)) })
		const live = await resolveJourneyLive(api, [leg({})])
		expect(live.runs).toEqual([null])
		expect(live.delays).toEqual([{}])
	})

	it('finds an already boarded train at its destination and then reuses its run id', async () => {
		clearJourneyRunReferences()
		const one = leg({ departure: '2026-09-30T10:00:00+02:00', arrival: '2026-09-30T13:00:00+02:00' })
		const nowMs = Date.parse('2026-09-30T12:00:00+02:00')
		const liveRun: TrainRun = { line: 'ICE 148', number: '148', category: 'ICE', destination: 'Hannover Hbf',
			stops: [runStop('Berlin Hbf', 5), runStop('Hannover Hbf', 12)], notices: [], polyline: [] }
		const api = fakeApi({ departures: vi.fn(async () => []),
			arrivals: vi.fn(async () => [boardRow({ time: one.arrival, hasCoachSequence: false })]),
			trainRun: vi.fn(async () => liveRun) })
		const first = await resolveJourneyLive(api, [one], { nowMs })
		expect(first.runs[0]).toEqual(liveRun)
		expect(api.departures).not.toHaveBeenCalled()
		expect(api.arrivals).toHaveBeenCalledTimes(1)
		await resolveJourneyLive(api, [one], { nowMs: nowMs + 30_000 })
		expect(api.trainRun).toHaveBeenCalledTimes(2)
		expect(api.arrivals).toHaveBeenCalledTimes(1)
		// A different travel day must not reuse this train's id.
		await resolveJourneyLive(api, [{ ...one, departure: '2026-10-01T10:00:00+02:00', arrival: '2026-10-01T13:00:00+02:00' }], { nowMs: nowMs + 24 * 60 * 60_000 })
		expect(api.arrivals).toHaveBeenCalledTimes(2)
		clearJourneyRunReferences()
	})

	it('matches a board row by line + time and reads the stop delays off the run', async () => {
		const run: TrainRun = {
			line: 'ICE 148', number: '148', category: 'ICE', destination: 'Muenchen',
			stops: [runStop('Berlin Hbf', 5), runStop('Hannover Hbf', 12), runStop('Muenchen Hbf', 0)],
			notices: [], polyline: [],
		}
		const api = fakeApi({
			departures: vi.fn(async () => [boardRow({ line: 'RE 1', zuglaufId: 'X' }), boardRow({ line: 'ICE 148', zuglaufId: 'Z1' })]),
			trainRun: vi.fn(async () => run),
		})
		const delays = await resolveLegDelays(api, leg({}))
		expect(delays).toEqual({ departureDelayMin: 5, arrivalDelayMin: 12 })
	})

	it('returns null when the leg has no origin eva', async () => {
		expect(await resolveLegDelays(fakeApi({}), leg({ fromExtId: null }))).toBeNull()
	})

	it('returns null when no board row is close enough in time', async () => {
		const api = fakeApi({
			// Same line, but two hours off the leg's departure -> outside the window.
			departures: vi.fn(async () => [boardRow({ time: '2026-08-12T12:30:00+02:00' })]),
		})
		expect(await resolveLegDelays(api, leg({}))).toBeNull()
	})

	it('returns null on a board fetch failure, not a throw', async () => {
		const api = fakeApi({ departures: vi.fn(async () => { throw new Error('offline') }) })
		expect(await resolveLegDelays(api, leg({}))).toBeNull()
	})
})

describe('resolveJourneyDelays', () => {
	it('resolves each leg, leaving the unresolvable as an empty object', async () => {
		const run: TrainRun = { line: 'ICE 148', number: null, category: null, destination: null, stops: [runStop('Berlin Hbf', 3), runStop('Hannover Hbf', 3)], notices: [], polyline: [] }
		const api = fakeApi({
			departures: vi.fn(async (eva: string) => (eva === '8011160' ? [boardRow({})] : [])),
			trainRun: vi.fn(async () => run),
		})
		const out = await resolveJourneyDelays(api, [leg({}), leg({ fromExtId: 'unknown', from: 'Hannover Hbf', to: 'Hamburg Hbf' })])
		expect(out[0]).toEqual({ departureDelayMin: 3, arrivalDelayMin: 3 })
		expect(out[1]).toEqual({})
	})

	it('returns the matched runs with the delays for the live companion', async () => {
		const run: TrainRun = { line: 'ICE 148', number: null, category: null, destination: null, stops: [runStop('Berlin Hbf', 4), runStop('Hannover Hbf', 9)], notices: [], polyline: [] }
		const api = fakeApi({
			departures: vi.fn(async () => [boardRow({})]),
			trainRun: vi.fn(async () => run),
		})
		const live = await resolveJourneyLive(api, [leg({})])
		expect(live.runs).toEqual([run])
		expect(live.delays).toEqual([{ departureDelayMin: 4, arrivalDelayMin: 9 }])
	})

	it('keeps an unresolved destination delay unknown instead of inventing zero', async () => {
		const run: TrainRun = {
			line: 'ICE 148', number: null, category: null, destination: null,
			stops: [runStop('Berlin Hbf', 4), runStop('Hannover Hbf', null)],
			notices: [], polyline: [],
		}
		const api = fakeApi({
			departures: vi.fn(async () => [boardRow({})]),
			trainRun: vi.fn(async () => run),
		})

		const live = await resolveJourneyLive(api, [leg({})])
		expect(live.delays).toEqual([{ departureDelayMin: 4 }])
	})
})

describe('beyond the departure board\'s reach', () => {
	/*
	 * Measured 2026-09-01: `bahnhofstafel/abfahrt` ignores the requested time and
	 * always answers with roughly one hour from NOW. A train departing later that
	 * day is therefore never on the board, and the companion used to tell the
	 * traveller DB had no live data - a claim the app never actually tested.
	 * The connection search does carry realtime that far out, so it is the source
	 * for the arrival answer once the board can no longer reach the train.
	 */
	const farLeg = () => leg({
		departure: '2026-08-12T18:00:00+02:00',
		arrival: '2026-08-12T19:30:00+02:00',
	})
	const nowMs = Date.parse('2026-08-12T10:00:00+02:00')

	const options = makeFareOptions()
	const searched = (over: Partial<Connection>): Connection => makeConnection({
		departure: '2026-08-12T18:00:00+02:00',
		arrival: '2026-08-12T19:30:00+02:00',
		legs: [leg({ departure: '2026-08-12T18:00:00+02:00', arrival: '2026-08-12T19:30:00+02:00' })],
		...over,
	})
	const searchApi = (over: Partial<DbApiStub> = {}): DbApiStub => makeDbApi({
		locations: vi.fn<DbApi['locations']>(async (name: string) => {
			const extId = name === 'Berlin Hbf' ? '8011160' : '8000152'
			return [makeStation({ id: `A=1@O=${name}@L=${extId}@`, extId, name })]
		}),
		journeysAt: vi.fn<DbApi['journeysAt']>(async () => [searched({
			departureRealtime: { actual: '2026-08-12T18:09:00+02:00', delayMinutes: 9 },
			arrivalRealtime: { actual: '2026-08-12T19:47:00+02:00', delayMinutes: 17 },
		})]),
		...over,
	})

	it('reads the delay from a connection search instead of the board', async () => {
		const vendo = fakeApi({ departures: vi.fn() })
		const api = searchApi()
		const live = await resolveJourneyLive(vendo, [farLeg()], { nowMs, search: { api, options } })

		expect(live.delays[0]).toEqual({ departureDelayMin: 9, arrivalDelayMin: 17 })
		// The board is never asked: it cannot answer this far out.
		expect(vendo.departures).not.toHaveBeenCalled()
	})

	it('keeps the leg unresolved when no searched train matches', async () => {
		const api = searchApi({ journeysAt: vi.fn<DbApi['journeysAt']>(async () => [searched({
			legs: [leg({ line: 'RE 5', departure: '2026-08-12T18:00:00+02:00', arrival: '2026-08-12T19:30:00+02:00' })],
		})]) })
		const live = await resolveJourneyLive(fakeApi({}), [farLeg()], { nowMs, search: { api, options } })
		expect(live.delays[0]).toEqual({})
	})

	it('searches on the Berlin wall clock, not the stored zoned time', async () => {
		// A trailing "+02:00" made journeysAt read the time as two hours later,
		// so the train was never in the answer and the leg stayed unresolved.
		const api = searchApi()
		await resolveJourneyLive(fakeApi({}), [farLeg()], { nowMs, search: { api, options } })
		const askedFor = mockCall(api.journeysAt)[2]
		expect(askedFor).toBe('2026-08-12T18:00:00')
	})

	it('never throws when the search fails', async () => {
		const api = searchApi({ journeysAt: vi.fn<DbApi['journeysAt']>(async () => { throw new Error('offline') }) })
		const live = await resolveJourneyLive(fakeApi({}), [farLeg()], { nowMs, search: { api, options } })
		expect(live.delays[0]).toEqual({})
	})

	it('still prefers the board when the train is within its reach', async () => {
		const run: TrainRun = {
			line: 'ICE 148', number: '148', category: 'ICE', destination: 'Muenchen',
			stops: [runStop('Berlin Hbf', 3), runStop('Hannover Hbf', 4)],
			notices: [], polyline: [],
		}
		const vendo = fakeApi({
			departures: vi.fn(async () => [boardRow({ zuglaufId: 'Z1' })]),
			trainRun: vi.fn(async () => run),
		})
		const api = searchApi()
		const live = await resolveJourneyLive(vendo, [leg({})], {
			nowMs: Date.parse('2026-08-12T09:30:00+02:00'),
			search: { api, options },
		})
		expect(live.delays[0]).toEqual({ departureDelayMin: 3, arrivalDelayMin: 4 })
		expect(api.journeysAt).not.toHaveBeenCalled()
	})
})
