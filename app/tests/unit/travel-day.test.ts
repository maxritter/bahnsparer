import { describe, expect, it, vi } from 'vitest'
import { fareForTravelDay } from '../../src/lib/travel-day.js'
import { defaultFareOptions, type Connection, type DayFares } from '../../src/lib/types.js'
import type { DbApi } from '../../src/lib/db-api.js'

const connection = (departure: string, price: number, partial = false): Connection => ({
	departure,
	arrival: new Date(Date.parse(departure) + 2 * 3600_000).toISOString(),
	durationMs: 2 * 3600_000,
	changes: 0,
	price,
	legs: [],
	stopovers: [],
	occupancy: null,
	notices: [],
	hasPartialPrice: partial,
	cancelled: false,
	departureRealtime: null,
	arrivalRealtime: null,
	disruption: null,
	runsOn: null,
})

const api = (journeys: Connection[] = []): DbApi => ({
	locations: vi.fn(),
	journeysAt: vi.fn(async () => journeys),
	fareLadder: vi.fn(),
	journeyFromShare: vi.fn(),
	bestPriceForDay: vi.fn(async (_from, _to, isoDay): Promise<DayFares> => ({
		isoDay,
		messages: [],
		lastBookableDay: null,
		intervals: [],
	})),
})

const NOW = new Date('2026-08-21T10:00:00Z') // 12:00 in Berlin

describe('fareForTravelDay', () => {
	it('uses the day-price endpoint for a future day', async () => {
		const client = api()
		await fareForTravelDay(client, { from: 'from', to: 'to', isoDay: '2026-08-22' }, defaultFareOptions(), NOW)
		expect(client.bestPriceForDay).toHaveBeenCalledWith('from', 'to', '2026-08-22', expect.anything())
		expect(client.journeysAt).not.toHaveBeenCalled()
	})

	it('uses only the remaining departures for today', async () => {
		const client = api([
			connection('2026-08-21T09:00:00Z', 10),
			connection('2026-08-21T11:00:00Z', 30),
			connection('2026-08-22T00:30:00+02:00', 5),
		])
		const day = await fareForTravelDay(
			client, { from: 'from', to: 'to', isoDay: '2026-08-21' }, defaultFareOptions(), NOW,
		)

		expect(client.bestPriceForDay).not.toHaveBeenCalled()
		expect(client.journeysAt).toHaveBeenCalledWith(
			'from', 'to', '2026-08-21T12:00:00', expect.anything(),
		)
		expect(day.fromNow).toBe(true)
		expect(day.intervals[0].price).toBe(30)
		expect(day.intervals[0].connections.map(item => item.price)).toEqual([30])
	})

	it('asks for arrivals by 23:59 but still drops departed trains', async () => {
		const client = api([connection('2026-08-21T11:00:00Z', 30)])
		await fareForTravelDay(
			client, { from: 'from', to: 'to', isoDay: '2026-08-21' },
			{ ...defaultFareOptions(), arriveBy: true }, NOW,
		)
		expect(client.journeysAt).toHaveBeenCalledWith(
			'from', 'to', '2026-08-21T23:59:00', expect.anything(),
		)
	})

	it('pages through today only when the caller opts in, never for arrive-by', async () => {
		const client = api([connection('2026-08-21T11:00:00Z', 30)])
		await fareForTravelDay(client, { from: 'from', to: 'to', isoDay: '2026-08-21' }, defaultFareOptions(), NOW)
		const onPartial = () => undefined
		await fareForTravelDay(client, { from: 'from', to: 'to', isoDay: '2026-08-21' }, defaultFareOptions(), NOW, { laterPages: 12, onPartial })
		await fareForTravelDay(
			client, { from: 'from', to: 'to', isoDay: '2026-08-21' }, { ...defaultFareOptions(), arriveBy: true }, NOW, { laterPages: 12, onPartial },
		)
		const extras = vi.mocked(client.journeysAt).mock.calls.map(call => (call as unknown[])[4])
		expect(extras).toEqual([undefined, expect.objectContaining({ laterPages: 12 }), undefined])
	})

	it('reports today page by page, only with departures still to come', async () => {
		const client = api()
		vi.mocked(client.journeysAt).mockImplementation(async (_from, _to, _at, _options, extras) => {
			const first = [connection('2026-08-21T09:00:00Z', 10), connection('2026-08-21T10:30:00Z', 40)]
			extras?.onPage?.([connection('2026-08-21T09:00:00Z', 10)])
			extras?.onPage?.(first)
			const all = [...first, connection('2026-08-21T15:00:00Z', 25)]
			extras?.onPage?.(all)
			return all
		})
		const partials: number[][] = []
		const day = await fareForTravelDay(client, { from: 'from', to: 'to', isoDay: '2026-08-21' }, defaultFareOptions(), NOW, {
			laterPages: 12,
			onPartial: partial => partials.push(partial.intervals[0].connections.map(item => item.price as number)),
		})
		// The day answers with its first hour; the departed 11:00 train alone is
		// no answer at all. Everything later arrives through onPartial.
		expect(day.intervals[0].connections.map(item => item.price)).toEqual([40])
		await Promise.resolve()
		expect(partials).toEqual([[40, 25], [40, 25]])
	})

	it('still rejects when the first page fails', async () => {
		const client = api()
		vi.mocked(client.journeysAt).mockRejectedValue(new Error('offline'))
		await expect(fareForTravelDay(client, { from: 'from', to: 'to', isoDay: '2026-08-21' }, defaultFareOptions(), NOW, {
			laterPages: 12, onPartial: () => undefined,
		})).rejects.toThrow('offline')
	})

	it('spends no request on a past day', async () => {
		const client = api()
		const day = await fareForTravelDay(client, { from: 'from', to: 'to', isoDay: '2026-08-20' }, defaultFareOptions(), NOW)
		expect(day.intervals).toEqual([])
		expect(client.bestPriceForDay).not.toHaveBeenCalled()
		expect(client.journeysAt).not.toHaveBeenCalled()
	})
})
