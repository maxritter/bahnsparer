import { describe, expect, it, vi } from 'vitest'
import { createLeoProvider } from '../../src/lib/operator-leo.js'
import { defaultFareOptions, type Station, type Transport } from '../../src/lib/types.js'

const station = (name: string, lat: number, lon: number): Station =>
	({ id: `id-${name}`, extId: '', name, lat, lon })

const MUNICH = station('M\u00fcnchen Hbf', 48.140228, 11.558338)
const PRAGUE = station('Prag Hbf', 50.084446, 14.436423)

const transportOf = (connections: unknown[]): {
	transport: Transport
	requests: Array<{ body: string | null }>
} => {
	const requests: Array<{ body: string | null }> = []
	return {
		requests,
		transport: vi.fn(async request => {
			requests.push({ body: request.body })
			return {
				status: 200,
				body: JSON.stringify({
					data: { searchResults: { date: '2027-01-14', error: null, connections } },
				}),
			}
		}),
	}
}

describe('Leo Express capacity, class richness and multi-passenger handling', () => {
	it('surfaces Business and Premium in 1st class and filters out sold-out or insufficient capacity', async () => {
		const source = transportOf([{
			departure: 1799898240,
			arrival: 1799918460,
			currency: 'EUR',
			hash: 'muc-prg-1',
			origin: { id: '8000261', name: 'M\u00fcnchen Hbf', type: 'train' },
			destination: { id: '5457076', name: 'Prag Hbf', type: 'train' },
			classes: [
				{ id: '3', short: 'ECO', name: 'Economy' },
				{ id: '4', short: 'ECOPLUS', name: 'Economy Plus' },
				{ id: '1', short: 'BUS', name: 'Business' },
				{ id: '2', short: 'PRE', name: 'Premium' },
			],
			class_info: [
				{ record_id: '3', total: 0, capacity: 0 },
				{ record_id: '4', total: 147.3, capacity: 12 },
				{ record_id: '1', total: 316.6, capacity: 1 },
				{ record_id: '2', total: 420.5, capacity: 4 },
			],
			lines: [{ type: 'train' }],
		}])
		const provider = createLeoProvider(source.transport)
		const route = provider.serves(MUNICH, PRAGUE)!
		const family = {
			...defaultFareOptions(),
			travellers: [
				{ type: 'ERWACHSENER' as const, bahncard: null },
				{ type: 'ERWACHSENER' as const, bahncard: null },
				{ type: 'KIND' as const, bahncard: null },
			],
		}

		// 2nd class: ECO is sold out (capacity 0), so Economy Plus (capacity 12 >= 3) is surfaced.
		const second = await provider.day(route, '2027-01-14', family)
		expect(second).toEqual([expect.objectContaining({
			id: 'muc-prg-1-4',
			price: 147.3,
			className: 'Economy Plus bei Leo Express',
		})])

		// 1st class: Business only has capacity 1 (< 3), so Premium (capacity 4 >= 3) is surfaced.
		const first = await provider.day(route, '2027-01-14', { ...family, firstClass: true })
		expect(first).toEqual([expect.objectContaining({
			id: 'muc-prg-1-2',
			price: 420.5,
			className: 'Premium bei Leo Express',
		})])

		const sent = JSON.parse(source.requests[0]?.body ?? '{}') as {
			variables?: { persons?: Array<{ name?: string }> }
		}
		expect(sent.variables?.persons).toEqual([
			{ name: 'adult', cards: [] },
			{ name: 'adult', cards: [] },
			{ name: 'child6', cards: [] },
		])
	})

	it('fails closed on null/zero capacity and unsupported traveller types or child ages', async () => {
		const source = transportOf([{
			departure: 1799898240,
			arrival: 1799918460,
			currency: 'EUR',
			hash: 'sold-out',
			origin: { id: '8000261', name: 'M\u00fcnchen Hbf', type: 'train' },
			destination: { id: '5457076', name: 'Prag Hbf', type: 'train' },
			classes: [{ id: '1', short: 'BUS', name: 'Business' }],
			class_info: [{ record_id: '1', total: 116.8, capacity: null }],
			lines: [{ type: 'train' }],
		}])
		const provider = createLeoProvider(source.transport)
		const route = provider.serves(MUNICH, PRAGUE)!
		expect(await provider.day(route, '2027-01-14', { ...defaultFareOptions(), firstClass: true })).toEqual([])
		expect(provider.blocks({
			...defaultFareOptions(),
			travellers: [{ type: 'KLEINKIND', bahncard: null }],
		})).toBe('party')
		expect(provider.blocks({
			...defaultFareOptions(),
			travellers: [{ type: 'HUND', bahncard: null }],
		})).toBe('party')
		expect(provider.blocks({
			...defaultFareOptions(),
			travellers: [{ type: 'KIND', age: 4, bahncard: null }],
		})).toBe('party')
	})
})
