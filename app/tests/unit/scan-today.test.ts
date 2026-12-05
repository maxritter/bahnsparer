import { describe, expect, it, vi } from 'vitest'
import { scanCalendar } from '../../src/lib/calendar.js'
import type { DbApi } from '../../src/lib/db-api.js'
import { defaultFareOptions, type CalendarCell, type Connection } from '../../src/lib/types.js'

const connection = (departure: string, price: number): Connection => ({
	departure,
	arrival: new Date(Date.parse(departure) + 3_600_000).toISOString(),
	durationMs: 3_600_000,
	changes: 0,
	price,
	legs: [],
	stopovers: [],
	occupancy: null,
	notices: [],
	hasPartialPrice: false,
	cancelled: false,
	departureRealtime: null,
	arrivalRealtime: null,
	disruption: null,
} as unknown as Connection)

const NOW = new Date('2026-09-29T10:00:00Z') // 12:00 in Berlin

describe('scanCalendar today', () => {
	it('answers with the first hour and keeps growing the cell afterwards', async () => {
		let releaseLater: () => void = () => undefined
		const later = new Promise<void>(resolve => { releaseLater = resolve })
		const journeysAt = vi.fn<DbApi['journeysAt']>(async (_from, _to, _at, _options, extras) => {
			const first = [connection('2026-09-29T10:10:00Z', 76.99)]
			extras?.onPage?.(first)
			await later
			const all = [...first, connection('2026-09-29T15:00:00Z', 29.99)]
			extras?.onPage?.(all)
			return all
		})
		const api = { journeysAt } as unknown as DbApi
		const updates: CalendarCell[] = []
		const result = await scanCalendar(api, {
			from: 'from', to: 'to', weeks: 1, startDay: '2026-09-29', untilDay: '2026-09-29',
			options: defaultFareOptions(), now: NOW, concurrency: 1, spacingMs: 0,
			onCell: cell => updates.push(cell),
		})
		// The scan did not wait for the afternoon.
		const today = result.cells.find(cell => cell.isoDay === '2026-09-29')
		expect(today?.price).toBe(76.99)
		// The list says later departures are still coming (Entwurf 1a).
		expect(today?.laterPending).toBe(true)
		expect(journeysAt.mock.calls[0][4]).toMatchObject({ laterPages: 12 })

		releaseLater()
		await vi.waitFor(() => expect(updates.at(-1)?.laterPending).toBe(false))
		expect(updates.at(-1)?.price).toBe(29.99)
		expect(updates.at(-1)?.intervals?.[0].connections).toHaveLength(2)
	})
})
