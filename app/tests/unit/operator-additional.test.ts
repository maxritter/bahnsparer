import { describe, expect, it, vi } from 'vitest'
import { createGoVoltaProvider } from '../../src/lib/operator-govolta.js'
import { createLeoProvider } from '../../src/lib/operator-leo.js'
import { createWestbahnProvider } from '../../src/lib/operator-westbahn.js'
import { WESTBAHN_STATIONS } from '../../src/lib/operator-westbahn-stations.js'
import { LEO_STATIONS } from '../../src/lib/operator-leo-stations.js'
import { GOVOLTA_STATIONS } from '../../src/lib/operator-govolta-stations.js'
import { defaultFareOptions, type Station, type Transport } from '../../src/lib/types.js'

const station = (name: string, lat: number, lon: number): Station =>
	({ id: `id-${name}`, extId: '', name, lat, lon })

const transportOf = (body: unknown): { transport: Transport, requests: Array<{ url: string, body: string | null }> } => {
	const requests: Array<{ url: string, body: string | null }> = []
	return {
		requests,
		transport: vi.fn(async request => {
			requests.push({ url: request.url, body: request.body })
			return { status: 200, body: JSON.stringify(body) }
		}),
	}
}

describe('Westbahn provider', () => {
	it('uses the generated network and its exact connection map', () => {
		const provider = createWestbahnProvider(transportOf({ data: [] }).transport)
		expect(WESTBAHN_STATIONS.length).toBeGreaterThan(50)
		expect(provider.serves(
			station('Wien Hbf', 48.185181, 16.374682),
			station('Graz', 47.073141, 15.416163),
		)).not.toBeNull()
		// Both stations are sold by Westbahn, but not as one connection in the
		// public connectionMap. serves() must stay conservative and network-free.
		expect(provider.serves(
			station('Wien Hbf', 48.185181, 16.374682),
			station('Muenchen Hbf', 48.140531, 11.560026),
		)).toBeNull()
	})

	it('sums adults, children and bicycle in the requested class', async () => {
		const source = transportOf({ data: [{
			trid: 1,
			trainnr: '961',
			departure: '2026-08-22T07:41:00',
			arrival: '2026-08-22T11:52:00',
			prices: [
				{ class: 'standard', tariff: 'superpreis', price: 8399, available: true },
				{ class: 'standard', tariff: 'child', price: 300, available: true },
				{ class: 'standard', tariff: 'bike', price: 990, available: true },
				{ class: 'comfort', tariff: 'superpreis', price: 9399, available: true },
				{ class: 'comfort', tariff: 'child', price: 500, available: true },
				{ class: 'comfort', tariff: 'bike', price: 990, available: true },
				{ class: 'first', tariff: 'superpreis', price: 14889, available: true },
				{ class: 'first', tariff: 'child', price: 6790, available: true },
				{ class: 'first', tariff: 'bike', price: 990, available: true },
			],
		}] })
		const provider = createWestbahnProvider(source.transport)
		const route = provider.serves(
			station('Muenchen Hbf', 48.1405, 11.56),
			station('Wien Westbahnhof', 48.1965, 16.3365),
		)
		expect(route).not.toBeNull()
		const options = {
			...defaultFareOptions(),
			bikeCarriage: true,
			travellers: [
				{ type: 'ERWACHSENER' as const, bahncard: null },
				{ type: 'ERWACHSENER' as const, bahncard: null },
				{ type: 'KIND' as const, bahncard: null },
			],
		}
		const [standard, comfort] = await provider.day(route!, '2026-08-22', options)
		const [first] = await provider.day(route!, '2026-08-22', { ...options, firstClass: true })
		expect(standard.price).toBe(180.88)
		expect(standard.className).toBe('Standard bei Westbahn')
		expect(comfort.price).toBe(202.88)
		expect(comfort.className).toBe('Comfort bei Westbahn')
		expect(first.price).toBe(375.58)
		expect(first.className).toBe('First bei Westbahn')
	})

	it('blocks under-six children with an explicit German explanation', () => {
		const provider = createWestbahnProvider(transportOf({ data: [] }).transport)
		const withInfant = {
			...defaultFareOptions(),
			travellers: [
				{ type: 'ERWACHSENER' as const, bahncard: null },
				{ type: 'KLEINKIND' as const, bahncard: null },
			],
		}
		expect(provider.blocks(withInfant)).toBe('party')
		expect(provider.blockReason?.(withInfant, 'party')).toContain('Kleinkinder')
	})
})

describe('Leo Express provider', () => {
	const response = (date = '2026-08-22') => ({ data: { searchResults: {
		date,
		error: null,
		connections: [{
			departure: 1787410980,
			arrival: 1787447220,
			currency: 'EUR',
			hash: 'leo-trip',
			origin: { id: '8002041', name: 'Frankfurt (Main) S\u00fcd', type: 'train' },
			destination: { id: '5457076', name: 'Prague Main Station', type: 'train' },
			classes: [
				{ id: '3', short: 'ECO', name: 'Economy' },
				{ id: '1', short: 'BUS', name: 'Business' },
				{ id: '5', short: 'SLP', name: 'Sleeper' },
			],
			class_info: [
				{ record_id: '3', total: 70 },
				{ record_id: '1', total: 100 },
				{ record_id: '5', total: 130 },
			],
			lines: [{ type: 'train' }],
		}],
	} } })

	it('serves the Czech spelling DB suggests for Prague, not only the German exonym', () => {
		// DB answers "Praha" with "Praha hl.n." (5400014) and "Prag" with "Prag Hbf"
		// (same station); Leo ships the German name. Measured 2026-09-02: the
		// Czech spelling resolved to no Leo station, so the whole corridor vanished.
		const provider = createLeoProvider(transportOf(response()).transport)
		const origin = station('Frankfurt(Main)S\u00fcd', 50.0993, 8.686187)
		expect(provider.serves(origin, station('Praha hl.n.', 50.083057, 14.436038))).not.toBeNull()
		expect(provider.serves(origin, station('Prag Hbf', 50.083057, 14.436038))).not.toBeNull()
		// The veto still holds: a name sharing no token fails even at zero distance.
		expect(provider.serves(origin, station('Hlavni nadrazi', 50.083057, 14.436038))).toBeNull()
	})

	it('maps youth age and keeps the operator class name', async () => {
		const source = transportOf(response())
		const provider = createLeoProvider(source.transport)
		const route = provider.serves(
			station('Frankfurt (Main) Sued', 50.09958, 8.686303),
			station('Prag Hbf', 50.084446, 14.436423),
		)
		const options = {
			...defaultFareOptions(),
			firstClass: true,
			travellers: [{ type: 'JUGENDLICHER' as const, age: 17, bahncard: null }],
		}
		const [trip, sleeper] = await provider.day(route!, '2026-08-22', options)
		const request = JSON.parse(source.requests[0].body ?? '{}') as { variables?: { persons?: Array<{ name?: string }> } }
		expect(request.variables?.persons?.[0]?.name).toBe('child6')
		expect(trip.price).toBe(100)
		expect(trip.className).toBe('Business bei Leo Express')
		expect(sleeper.price).toBe(130)
		expect(sleeper.className).toBe('Sleeper bei Leo Express')
	})

	it('maps every supported traveller tariff and the bicycle service exactly', async () => {
		const cases = [
			[{ type: 'KIND' as const, bahncard: null }, 'child6'],
			[{ type: 'SENIOR' as const, bahncard: null }, 'senior'],
			[{ type: 'JUGENDLICHER' as const, age: 15, bahncard: null }, 'child6'],
			[{ type: 'JUGENDLICHER' as const, age: 18, bahncard: null }, 'student'],
			[{ type: 'JUGENDLICHER' as const, age: 25, bahncard: null }, 'student'],
			[{ type: 'JUGENDLICHER' as const, age: 26, bahncard: null }, 'adult'],
		] as const
		for (const [traveller, expected] of cases) {
			const source = transportOf(response())
			const provider = createLeoProvider(source.transport)
			const route = provider.serves(
				station('Frankfurt (Main) Sued', 50.09958, 8.686303),
				station('Prag Hbf', 50.084446, 14.436423),
			)
			await provider.day(route!, '2026-08-22', {
				...defaultFareOptions(), bikeCarriage: true, travellers: [{ ...traveller }],
			})
			const request = JSON.parse(source.requests[0].body ?? '{}') as {
				variables?: { persons?: Array<{ name?: string }>, services?: Array<{ count?: number }> }
			}
			expect(request.variables?.persons?.[0]?.name).toBe(expected)
			expect(request.variables?.services?.[0]?.count).toBe(1)
		}
	})

	it('uses the generated train station source and rejects youth without age', () => {
		const provider = createLeoProvider(transportOf(response()).transport)
		expect(LEO_STATIONS.length).toBeGreaterThan(150)
		expect(provider.serves(
			station('Leipzig Hbf', 51.345445, 12.380088),
			station('Prag Hbf', 50.084446, 14.436423),
		)).not.toBeNull()
		expect(provider.blocks({
			...defaultFareOptions(),
			travellers: [{ type: 'JUGENDLICHER', bahncard: null }],
		})).toBe('party')
		expect(provider.blockReason?.({
			...defaultFareOptions(),
			travellers: [{ type: 'JUGENDLICHER', bahncard: null }],
		}, 'party')).toContain('Altersangabe')
	})

	it('does not return the next available day as the requested one', async () => {
		const source = transportOf(response('2026-08-23'))
		const provider = createLeoProvider(source.transport)
		const route = provider.serves(
			station('Frankfurt (Main) Sued', 50.09958, 8.686303),
			station('Prag Hbf', 50.084446, 14.436423),
		)
		expect(await provider.day(route!, '2026-08-22', defaultFareOptions())).toEqual([])
	})
})

describe('GoVolta provider', () => {
	it('uses only the directional stations published by the live calendar', () => {
		const provider = createGoVoltaProvider(transportOf([]).transport)
		expect(GOVOLTA_STATIONS.map(one => one.id).sort()).toEqual([
			'GV_AME', 'GV_AMS', 'GV_BER_S, GV_BER_G', 'GV_DEV', 'GV_HEN',
		])
		expect(provider.serves(
			station('Berlin Hbf', 52.525, 13.369),
			station('Amsterdam Centraal', 52.3791, 4.9003),
		)).toBeNull()
		expect(provider.serves(
			station('Hannover Hbf', 52.376, 9.741),
			station('Berlin Hbf', 52.525, 13.369),
		)).toBeNull()
	})

	it('multiplies the per-person class fare and shares one horizon request', async () => {
		const source = transportOf([[[{
			day: '2026-09-02', enabled: true, present: true, sold_out: false,
			train_price: '19.0', departure_at: '2026-09-02 08:04:00 UTC',
			arrive_at: '2026-09-02 15:09:00 UTC', departure_station: 'Amsterdam Centraal',
			arrival_station: 'Berlin-Spandau', train: { uid: '1107' },
			train_prices: [
				{ comfort_class: 'gv_economy', price: 0, available: true },
				{ comfort_class: 'gv_premium', price: 19, available: true },
			],
		}, {
			day: '2026-09-03', enabled: true, present: true, sold_out: false,
			train_price: '29.0', departure_at: '2026-09-03 08:04:00 UTC',
			arrive_at: '2026-09-03 15:09:00 UTC', departure_station: 'Amsterdam Centraal',
			arrival_station: 'Berlin-Spandau', train: { uid: '1108' },
			train_prices: [{ comfort_class: 'gv_economy', price: 0, available: true }],
		}]]])
		const provider = createGoVoltaProvider(source.transport)
		const route = provider.serves(
			station('Amsterdam Centraal', 52.3791, 4.9003),
			station('Berlin Hbf', 52.525, 13.369),
		)
		const options = {
			...defaultFareOptions(),
			firstClass: true,
			travellers: [
				{ type: 'ERWACHSENER' as const, bahncard: null },
				{ type: 'SENIOR' as const, bahncard: null },
			],
		}
		const [premium] = await provider.day(route!, '2026-09-02', options)
		await provider.day(route!, '2026-09-03', { ...options, firstClass: false })
		expect(premium.price).toBe(76)
		expect(premium.className).toBe('Premium bei GoVolta')
		expect(source.requests).toHaveLength(1)
	})

	it('accepts human travellers by count but rejects bicycles and dogs', () => {
		const provider = createGoVoltaProvider(transportOf([]).transport)
		expect(provider.blocks({
			...defaultFareOptions(),
			travellers: [
				{ type: 'ERWACHSENER', bahncard: null },
				{ type: 'SENIOR', bahncard: null },
				{ type: 'JUGENDLICHER', age: 19, bahncard: null },
				{ type: 'KIND', bahncard: null },
			],
		})).toBeNull()
		expect(provider.blocks({ ...defaultFareOptions(), bikeCarriage: true })).toBe('party')
		expect(provider.blockReason?.({ ...defaultFareOptions(), bikeCarriage: true }, 'party'))
			.toContain('Fahrradpreis')
		expect(provider.blocks({
			...defaultFareOptions(), travellers: [{ type: 'HUND', bahncard: null }],
		})).toBe('party')
		expect(provider.blocks({
			...defaultFareOptions(),
			travellers: [
				{ type: 'ERWACHSENER', bahncard: null },
				{ type: 'KLEINKIND', bahncard: null },
			],
		})).toBe('party')
		expect(provider.blockReason?.({
			...defaultFareOptions(),
			travellers: [
				{ type: 'ERWACHSENER', bahncard: null },
				{ type: 'KLEINKIND', bahncard: null },
			],
		}, 'party')).toContain('Kleinkindpreis')
	})
})
