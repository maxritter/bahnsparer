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
		expect(WESTBAHN_STATIONS.length).toBeGreaterThan(65)
		expect(provider.serves(
			station('Wien Hbf', 48.185181, 16.374682),
			station('Graz', 47.073141, 15.416163),
		)).not.toBeNull()
		expect(provider.serves(
			station('Passau Hbf', 48.5736, 13.4508),
			station('Wien Westbahnhof', 48.1965, 16.3365),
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

	it('uses the generated train station source including Bavarian stops and rejects youth without age', () => {
		const provider = createLeoProvider(transportOf(response()).transport)
		expect(LEO_STATIONS.length).toBeGreaterThan(170)
		expect(provider.serves(
			station('M\u00fcnchen Hbf', 48.140531, 11.560026),
			station('Prag Hbf', 50.084446, 14.436423),
		)).not.toBeNull()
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
	it('uses all 22 bidirectional corridor stations from AMS-BER and AMS-PAR', () => {
		const provider = createGoVoltaProvider(transportOf({ days: [] }).transport)
		expect(GOVOLTA_STATIONS).toHaveLength(22)
		expect(provider.serves(
			station('Amsterdam Centraal', 52.3791, 4.9003),
			station('Berlin-Spandau', 52.5338, 13.2009),
		)).not.toBeNull()
		expect(provider.serves(
			station('Berlin Hbf', 52.525, 13.369),
			station('Amsterdam Centraal', 52.3791, 4.9003),
		)).not.toBeNull()
		expect(provider.serves(
			station('Amsterdam Centraal', 52.3791, 4.9003),
			station('Paris Nord', 48.8809, 2.3549),
		)).not.toBeNull()
		// Cross-corridor pair without a direct train (Berlin -> Paris) is not served.
		expect(provider.serves(
			station('Berlin-Spandau', 52.5338, 13.2009),
			station('Paris Nord', 48.8809, 2.3549),
		)).toBeNull()
	})

	it('prices Economy and Comfort from /api/flow/fares/from, caches windows, and builds route-day booking links', async () => {
		const requests: string[] = []
		const transport: Transport = vi.fn(async request => {
			requests.push(request.url)
			if (request.url.includes('/api/flow/fares/from')) {
				const url = new URL(request.url)
				const comfort = url.searchParams.get('service_class') === 'comfort'
				return {
					status: 200,
					body: JSON.stringify({
						origin_code: 'NL84000',
						destination_code: 'DE80040',
						service_class: comfort ? 'comfort' : 'economy',
						places: 2,
						days: [
							{
								service_date: '2027-01-14',
								departure_id: 'dep-14',
								sellable: true,
								priceable: true,
								status: 'ok',
								places_fit: true,
								currency: 'EUR',
								total_price_minor: comfort ? 6998 : 4998,
								mandatory_charges_minor: 0,
							},
							{
								service_date: '2027-01-15',
								departure_id: 'dep-15',
								sellable: true,
								priceable: true,
								status: 'ok',
								places_fit: true,
								currency: 'EUR',
								total_price_minor: comfort ? 7998 : 5998,
								mandatory_charges_minor: 200,
							},
						],
					}),
				}
			}
			return {
				status: 200,
				body: '<article data-vertrek="dep-14"><span class="sf-vk__tijd">07:00</span><span class="sf-vk__tijd">14:16</span><p class="sf-vk__stations"><span>Amsterdam Centraal</span><span>Berlin-Spandau</span></p></article>',
			}
		})
		const provider = createGoVoltaProvider(transport)
		const route = provider.serves(
			station('Amsterdam Centraal', 52.3791, 4.9003),
			station('Berlin Hbf', 52.525, 13.369),
		)!
		const options = {
			...defaultFareOptions(),
			firstClass: true,
			travellers: [
				{ type: 'ERWACHSENER' as const, bahncard: null },
				{ type: 'SENIOR' as const, bahncard: null },
			],
		}
		const [comfort] = await provider.day(route, '2027-01-14', options)
		expect(comfort.price).toBe(69.98)
		expect(comfort.className).toBe('Comfort bei GoVolta')
		expect(comfort.departure).toBe('2027-01-14T07:00:00+01:00')
		expect(comfort.arrival).toBe('2027-01-14T14:16:00+01:00')
		expect(comfort.durationMs).toBe((7 * 60 + 16) * 60_000)

		// Second day inside the same 60-day scan window reuses the cached horizon request.
		const [nextComfort] = await provider.scanDay!(route, '2027-01-15', options)
		expect(nextComfort.price).toBe(81.98)
		expect(requests.filter(url => url.includes('/api/flow/fares/from'))).toHaveLength(1)

		const [economy] = await provider.scanDay!(route, '2027-01-14', { ...options, firstClass: false })
		expect(economy.price).toBe(49.98)
		expect(economy.className).toBe('Economy bei GoVolta')

		expect(provider.bookingLink(route, '2027-01-14', options)).toEqual({
			href: 'https://govolta.nl/en/boeken/heen?van=NL84000&naar=DE80040&heen=2027-01-14&reizigers=2',
			precision: 'route-day',
		})
	})

	it('accepts human travellers by count up to 9 but rejects bicycles and dogs', () => {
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
