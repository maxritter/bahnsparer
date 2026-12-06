import { describe, it, expect, vi } from 'vitest'
import type { DbApi } from '../../src/lib/db-api.js'
import type { Connection, Leg, Station } from '../../src/lib/types.js'
import { defaultFareOptions } from '../../src/lib/types.js'
import { rescueOptions, findRescue, rescueSearchTime } from '../../src/lib/rescue.js'
import { makeDbApi, makeLeg, type DbApiStub } from '../support/factories.js'

const leg = (line: string, departure: string, arrival: string): Leg => makeLeg({
	line, product: 'ICE', category: null, number: null, from: 'X', to: 'Y', fromExtId: null, toExtId: null,
	departure, arrival,
})

const conn = (line: string, departure: string, arrival: string, price: number, changes = 0): Connection => ({
	departure, arrival, durationMs: new Date(arrival).getTime() - new Date(departure).getTime(), changes, price,
	legs: [leg(line, departure, arrival)], stopovers: [], occupancy: null, departureRealtime: null, arrivalRealtime: null,
	disruption: null, notices: [], hasPartialPrice: false, cancelled: false, runsOn: null,
})

describe('rescueOptions', () => {
	const planned = { line: 'RE 5', departure: '2026-08-12T11:00:00+02:00' }
	const baseline = '2026-08-12T13:00:00+02:00' // the late train reaches the dest at 13:00

	it('drops the planned train, ranks by arrival, and computes the gain', () => {
		const alternatives = [
			conn('RE 5', '2026-08-12T11:00:00+02:00', '2026-08-12T13:00:00+02:00', 20), // the planned one -> dropped
			conn('ICE 9', '2026-08-12T11:10:00+02:00', '2026-08-12T12:30:00+02:00', 40), // 30 min earlier
			conn('IC 3', '2026-08-12T11:05:00+02:00', '2026-08-12T12:45:00+02:00', 30), // 15 min earlier
		]
		const options = rescueOptions(alternatives, baseline, planned)
		expect(options.map(o => o.line)).toEqual(['ICE 9', 'IC 3']) // sorted by arrival, planned gone
		expect(options[0].gainMinutes).toBe(30)
		expect(options[1].gainMinutes).toBe(15)
		expect(options[0].connection).toBe(alternatives[1])
	})

	it('uses the first train after a leading walk and keeps the complete connection', () => {
		const walk = { ...leg('WALK', '2026-08-12T11:00:00+02:00', '2026-08-12T11:05:00+02:00'), product: 'WALK' }
		const train = leg('ICE 9', '2026-08-12T11:10:00+02:00', '2026-08-12T12:30:00+02:00')
		const alternative = conn('unused', train.departure, train.arrival, 40)
		alternative.legs = [walk, train]

		const [option] = rescueOptions([alternative], baseline, planned)
		expect(option.line).toBe('ICE 9')
		expect(option.departure).toBe(train.departure)
		expect(option.connection.legs).toEqual([walk, train])
	})

	it('reports a non-positive gain honestly (no earlier option)', () => {
		const alternatives = [conn('IC 7', '2026-08-12T11:30:00+02:00', '2026-08-12T13:20:00+02:00', 25)]
		const options = rescueOptions(alternatives, baseline, planned)
		expect(options[0].gainMinutes).toBe(-20) // 20 min LATER than riding on
	})
})

const station = (name: string): Station => ({ id: `A=1@O=${name}@`, extId: name, name })

const fakeApi = (over: Partial<DbApiStub>): DbApiStub => makeDbApi(over)

describe('findRescue', () => {
	it('formats the delayed arrival as Berlin wall time for the DB search', () => {
		expect(rescueSearchTime('2026-08-12T10:30:00+02:00', 10))
			.toBe('2026-08-12T10:40:00')
	})

	it('resolves both stations, searches, and ranks (complete)', async () => {
		const api = fakeApi({
			locations: vi.fn<DbApi['locations']>(async q => [station(q)]),
			journeysAt: vi.fn<DbApi['journeysAt']>(async () => [conn('ICE 9', '2026-08-12T11:10:00+02:00', '2026-08-12T12:30:00+02:00', 40)]),
		})
		const result = await findRescue(api, {
			transferName: 'Wuerzburg Hbf',
			destName: 'Muenchen Hbf',
			afterISO: '2026-08-12T11:05:00+02:00',
			baselineArrivalISO: '2026-08-12T13:00:00+02:00',
			exclude: { line: 'RE 5', departure: '2026-08-12T11:00:00+02:00' },
			options: defaultFareOptions(),
		})
		expect(result.complete).toBe(true)
		expect(result.options).toHaveLength(1)
		expect(result.options[0].gainMinutes).toBe(30)
	})

	it('matches location results against the tracked station ids', async () => {
		const wrong = station('Wuerzburg Sued')
		const transfer = { ...station('Wuerzburg Hbf'), extId: '8000260' }
		const destination = { ...station('Muenchen Hbf'), extId: '8000261' }
		const journeysAt = vi.fn<DbApi['journeysAt']>(async () => [])
		const api = fakeApi({
			locations: vi.fn<DbApi['locations']>(async q =>
				q.startsWith('Wuerzburg') ? [wrong, transfer] : [wrong, destination]),
			journeysAt,
		})

		const result = await findRescue(api, {
			transferName: 'Wuerzburg Hbf',
			destName: 'Muenchen Hbf',
			afterISO: '2026-08-12T11:05:00',
			baselineArrivalISO: null,
			exclude: { line: 'RE 5', departure: '2026-08-12T11:00:00+02:00' },
			options: defaultFareOptions(),
			stationIds: { transfer: '8000260', destination: '8000261' },
		})

		expect(result.complete).toBe(true)
		expect(journeysAt).toHaveBeenCalledWith(transfer.id, destination.id, '2026-08-12T11:05:00', defaultFareOptions())
	})

	it('is incomplete when a station cannot be resolved', async () => {
		const api = fakeApi({ locations: vi.fn<DbApi['locations']>(async () => []) })
		const result = await findRescue(api, {
			transferName: 'Nowhere',
			destName: 'Muenchen Hbf',
			afterISO: '2026-08-12T11:05:00+02:00',
			baselineArrivalISO: null,
			exclude: { line: 'RE 5', departure: 'x' },
			options: defaultFareOptions(),
		})
		expect(result.complete).toBe(false)
		expect(result.options).toEqual([])
	})

	it('is incomplete on a search failure, not a throw', async () => {
		const api = fakeApi({
			locations: vi.fn<DbApi['locations']>(async q => [station(q)]),
			journeysAt: vi.fn<DbApi['journeysAt']>(async () => { throw new Error('429') }),
		})
		const result = await findRescue(api, {
			transferName: 'A',
			destName: 'B',
			afterISO: '2026-08-12T11:05:00+02:00',
			baselineArrivalISO: null,
			exclude: { line: 'x', departure: 'x' },
			options: defaultFareOptions(),
		})
		expect(result.complete).toBe(false)
	})
})

describe('pre-resolved stations', () => {
	it('skips the lookup for a station the caller already resolved', async () => {
		const fulda: Station = { id: 'A=1@O=Fulda@', extId: '8000115', name: 'Fulda' }
		const ziel: Station = { id: 'A=1@O=Ziel@', extId: '8000261', name: 'Ziel' }
		const locations = vi.fn<DbApi['locations']>(async () => [fulda])
		const journeysAt = vi.fn<DbApi['journeysAt']>(async () => [])
		const client = makeDbApi({ locations, journeysAt })

		const result = await findRescue(client, {
			transferName: 'Fulda',
			destName: 'Ziel',
			afterISO: '2026-08-12T11:01:00',
			baselineArrivalISO: null,
			exclude: { line: 'RE 5', departure: '2026-08-12T11:00:00+02:00' },
			options: defaultFareOptions(),
			stationIds: { transfer: '8000115', destination: '8000261', resolvedDestination: ziel },
		})

		expect(result.complete).toBe(true)
		expect(locations).toHaveBeenCalledTimes(1)
		expect(locations).toHaveBeenCalledWith('Fulda', { limit: 10 })
		expect(journeysAt).toHaveBeenCalledWith(
			'A=1@O=Fulda@', 'A=1@O=Ziel@', '2026-08-12T11:01:00', expect.anything())
	})
})
