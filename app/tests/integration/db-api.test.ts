// Integration tests for the DB client against a RECORDED real response.
//
// The fixture in tests/fixtures/ was captured from int.bahn.de, not written by
// hand, so these tests fail if DB changes a field name we depend on. A test
// built from an invented payload would keep passing while the app broke.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BlockedError, createDbApi } from '../../src/lib/db-api.js'
import { createMeter } from '../../src/lib/throttle.js'
import { cheapestUnderFilters } from '../../src/lib/filters.js'
import { defaultFareOptions, noFilters } from '../../src/lib/types.js'
import type { FareOptions, Transport } from '../../src/lib/types.js'
import { mockCall } from '../support/factories.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = readFileSync(join(HERE, '..', 'fixtures', 'tagesbestpreis.json'), 'utf8')
// Recorded 2026-09-02, Coburg -> Berlin Suedkreuz on 2026-09-08, trimmed to
// the 13:00 interval: DB's "ab 30,99" is an ICE plus a FlixTrain leg DB does
// not sell, beside the complete 67,99 direct ICE.
const PARTIAL = readFileSync(join(HERE, '..', 'fixtures', 'tagesbestpreis-teilpreis.json'), 'utf8')
const FIRST_CLASS_UPGRADE = readFileSync(
	join(HERE, '..', 'fixtures', 'recon-first-class-upgrade.json'), 'utf8',
)
const CLASS_LIMITS = readFileSync(
	join(HERE, '..', 'fixtures', 'coverage', 'tuebingen-berlin.json'), 'utf8',
)
// Captured at 02:40 on the travel day itself, so it contains both trains that
// already carry a realtime prognosis and trains that do not. That mix is the
// point: the app must tell "on time" apart from "no prognosis yet".
const REALTIME = readFileSync(join(HERE, '..', 'fixtures', 'fahrplan-echtzeit.json'), 'utf8')

const OPTIONS = defaultFareOptions()

const transportReturning = (status: number, body: string): Transport =>
	vi.fn(async () => ({ status, body }))

describe('bestPriceForDay against a recorded response', () => {
	it('extracts the per-interval headline prices', async () => {
		const api = createDbApi({ transport: transportReturning(200, FIXTURE) })
		const { intervals } = await api.bestPriceForDay('a', 'b', '2026-08-19', OPTIONS)
		expect(intervals.length).toBeGreaterThan(0)
		expect(intervals.every(i => i.price === null || typeof i.price === 'number')).toBe(true)
	})

	it('parses connections with duration, changes and price', async () => {
		const api = createDbApi({ transport: transportReturning(200, FIXTURE) })
		const { intervals } = await api.bestPriceForDay('a', 'b', '2026-08-19', OPTIONS)
		const connections = intervals.flatMap(i => i.connections)

		expect(connections.length).toBeGreaterThan(0)
		for (const connection of connections) {
			expect(connection.durationMs).toBeGreaterThan(0)
			expect(new Date(connection.arrival).getTime()).toBeGreaterThan(new Date(connection.departure).getTime())
			expect(connection.changes).toBeGreaterThanOrEqual(0)
			expect(connection.legs.length).toBeGreaterThan(0)
		}
	})

	it('derives the change count from the payload rather than the leg count', async () => {
		const api = createDbApi({ transport: transportReturning(200, FIXTURE) })
		const { intervals } = await api.bestPriceForDay('a', 'b', '2026-08-19', OPTIONS)
		const connections = intervals.flatMap(i => i.connections)
		// Walking sections inflate leg count, so changes must not simply be legs-1.
		const direct = connections.find(c => c.changes === 0)
		expect(direct).toBeDefined()
	})

	it('captures stopovers, which are the split-ticket candidates', async () => {
		const api = createDbApi({ transport: transportReturning(200, FIXTURE) })
		const { intervals } = await api.bestPriceForDay('a', 'b', '2026-08-19', OPTIONS)
		const withStops = intervals.flatMap(i => i.connections).find(c => c.stopovers.length > 0)
		expect(withStops).toBeDefined()
		expect(withStops?.stopovers[0].name).toBeTruthy()
		expect(withStops?.stopovers[0].id).toBeTruthy()
	})

	it('names the trains on each leg', async () => {
		const api = createDbApi({ transport: transportReturning(200, FIXTURE) })
		const { intervals } = await api.bestPriceForDay('a', 'b', '2026-08-19', OPTIONS)
		const leg = intervals.flatMap(i => i.connections).flatMap(c => c.legs)[0]
		expect(leg.line).toMatch(/\w/)
		expect(leg.product).toMatch(/\w/)
	})
})

/**
 * The day endpoint states a partial fare on the connection WRAPPER
 * (`verbindungen[].teilpreis`); the journey inside carries no `hasTeilpreis`
 * at all. Reading only the journey turned that 30,99 into a complete-looking
 * day price that no direct DB train could match.
 */
describe('a fare the day endpoint marks as partial', () => {
	it('carries the wrapper flag onto the connection, so the complete fare wins the day', async () => {
		const api = createDbApi({ transport: transportReturning(200, PARTIAL) })
		const { intervals } = await api.bestPriceForDay('a', 'b', '2026-09-08', OPTIONS)
		const connections = intervals.flatMap(interval => interval.connections)

		expect(connections.map(connection => [connection.price, connection.hasPartialPrice]))
			.toEqual([[30.99, true], [67.99, false]])
		expect(intervals[0].partial).toBe(true)
		expect(cheapestUnderFilters(intervals, noFilters())).toMatchObject({ price: 67.99, partial: false })
	})
})

describe('request shape', () => {
	it('sends the BahnCard as a discount on the traveller', async () => {
		const transport = vi.fn<Transport>(async () => ({ status: 200, body: '{"intervalle":[]}' }))
		const api = createDbApi({ transport })
		await api.bestPriceForDay('from-id', 'to-id', '2026-08-19', { ...defaultFareOptions(), firstClass: true, travellers: [{ type: 'ERWACHSENER', bahncard: 'BC50_1' }] })

		const body = JSON.parse(transport.mock.calls[0][0].body as string)
		expect(body.klasse).toBe('KLASSE_1')
		expect(body.reisende[0].ermaessigungen[0].art).toBe('BAHNCARD50')
		expect(body.abfahrtsHalt).toBe('from-id')
		expect(body.anfrageZeitpunkt).toBe('2026-08-19T00:00:00')
	})

	it('sends the youth traveller type for the 15-26 age group', async () => {
		const transport = vi.fn<Transport>(async () => ({ status: 200, body: '{"intervalle":[]}' }))
		await createDbApi({ transport }).bestPriceForDay('a', 'b', '2026-08-19', { ...defaultFareOptions(), travellers: [{ type: 'JUGENDLICHER', bahncard: null }] })
		const body = JSON.parse(transport.mock.calls[0][0].body as string)
		expect(body.reisende[0].typ).toBe('JUGENDLICHER')
	})

	it('strips the volatile suffix from location ids', async () => {
		const raw = JSON.stringify([{
			id: 'A=1@O=Berlin Hbf@X=1@Y=2@U=80@L=8011160@p=1785361671@i=U×008065969@',
			extId: '8011160', name: 'Berlin Hbf',
		}])
		const api = createDbApi({ transport: transportReturning(200, raw) })
		const [station] = await api.locations('Berlin')
		expect(station.id).toBe('A=1@O=Berlin Hbf@X=1@Y=2@U=80@L=8011160@')
	})
})

describe('error handling', () => {
	it('raises a retryable RateLimitError on 429', async () => {
		const api = createDbApi({ transport: transportReturning(429, ''), retries: 0 })
		await expect(api.bestPriceForDay('a', 'b', '2026-08-19', OPTIONS)).rejects.toMatchObject({ name: 'RateLimitError' })
	})

	it('raises BlockedError when DB rejects the client fingerprint', async () => {
		const api = createDbApi({ transport: transportReturning(403, '{"status":"ERROR","code":"OPS_BLOCKED"}') })
		await expect(api.bestPriceForDay('a', 'b', '2026-08-19', OPTIONS)).rejects.toBeInstanceOf(BlockedError)
	})

	it('retries a 429 and then succeeds', async () => {
		let calls = 0
		const transport: Transport = vi.fn(async () => {
			calls++
			return calls === 1 ? { status: 429, body: '' } : { status: 200, body: '{"intervalle":[]}' }
		})
		const api = createDbApi({ transport, retries: 2 })
		await expect(api.bestPriceForDay('a', 'b', '2026-08-19', OPTIONS)).resolves.toBeTruthy()
		expect(calls).toBe(2)
	})

	it('recovers from a persisted block by clearing cookies once and retrying', async () => {
		let calls = 0
		const transport: Transport = vi.fn(async () => {
			calls++
			return calls === 1
				? { status: 403, body: '{"status":"ERROR","code":"OPS_BLOCKED"}' }
				: { status: 200, body: '{"intervalle":[]}' }
		})
		let cleared = 0
		const api = createDbApi({ transport, retries: 0, onBlocked: async () => { cleared++; return true } })
		await expect(api.bestPriceForDay('a', 'b', '2026-08-19', OPTIONS)).resolves.toBeTruthy()
		expect(cleared).toBe(1)
		expect(calls).toBe(2)
	})

	it('falls back to DB Navigator fares when the web API stays blocked', async () => {
		const requestedHosts: string[] = []
		const transport: Transport = vi.fn(async request => {
			const host = new URL(request.url).host
			requestedHosts.push(host)
			return host === 'app.services-bahn.de'
				? { status: 200, body: request.url.includes('/location/search') ? '[]' : '{"tagesbestPreisIntervalle":[]}' }
				: { status: 403, body: '{"status":"ERROR","code":"OPS_BLOCKED"}' }
		})
		let cleared = 0
		const api = createDbApi({ transport, retries: 0, onBlocked: async () => { cleared++; return true } })

		await expect(api.bestPriceForDay('a', 'b', '2026-08-19', OPTIONS)).resolves.toBeTruthy()
		expect(cleared).toBe(1)
		expect(requestedHosts).toEqual(['int.bahn.de', 'int.bahn.de', 'app.services-bahn.de'])

		await api.locations('Berlin')
		expect(requestedHosts.at(-1)).toBe('app.services-bahn.de')
	})

	it('tries DB Navigator in the background runtime without a cookie bridge', async () => {
		const requestedHosts: string[] = []
		const transport: Transport = vi.fn(async request => {
			const host = new URL(request.url).host
			requestedHosts.push(host)
			return host === 'app.services-bahn.de'
				? { status: 200, body: '{"tagesbestPreisIntervalle":[]}' }
				: { status: 403, body: '{"status":"ERROR","code":"OPS_BLOCKED"}' }
		})

		await expect(createDbApi({ transport, retries: 0 })
			.bestPriceForDay('a', 'b', '2026-08-19', OPTIONS)).resolves.toBeTruthy()
		expect(requestedHosts).toEqual(['int.bahn.de', 'app.services-bahn.de'])
	})

	it('rethrows BlockedError when the request is still blocked after recovery', async () => {
		const transport = transportReturning(403, '{"status":"ERROR","code":"OPS_BLOCKED"}')
		let cleared = 0
		const api = createDbApi({ transport, retries: 0, onBlocked: async () => { cleared++; return true } })
		await expect(api.bestPriceForDay('a', 'b', '2026-08-19', OPTIONS)).rejects.toBeInstanceOf(BlockedError)
		expect(cleared).toBe(1)
		expect(transport).toHaveBeenCalledTimes(3)
	})

	it('still tries DB Navigator when recovery reports nothing was cleared', async () => {
		const transport = transportReturning(403, '{"status":"ERROR","code":"OPS_BLOCKED"}')
		const api = createDbApi({ transport, retries: 0, onBlocked: async () => false })
		await expect(api.bestPriceForDay('a', 'b', '2026-08-19', OPTIONS)).rejects.toBeInstanceOf(BlockedError)
		expect(transport).toHaveBeenCalledTimes(2)
	})

	it('reports unparseable bodies rather than throwing a raw JSON error', async () => {
		const api = createDbApi({ transport: transportReturning(200, 'not json') })
		await expect(api.bestPriceForDay('a', 'b', '2026-08-19', OPTIONS)).rejects.toThrow(/unparseable/)
	})

	it('counts rate limits and latency on the meter', async () => {
		const meter = createMeter()
		const api = createDbApi({ transport: transportReturning(429, ''), meter, retries: 0 })
		await api.bestPriceForDay('a', 'b', '2026-08-19', OPTIONS).catch(() => {})
		expect(meter.summary().rateLimited).toBe(1)
		expect(meter.summary().requests).toBe(1)
	})
})

describe('journeysAt', () => {
	it('reads the per-journey offer price used for split pricing', async () => {
		const body = JSON.stringify({
			verbindungen: [{
				angebotsPreis: { betrag: 49.99 },
				umstiegsAnzahl: 0,
				verbindungsDauerInSeconds: 9900,
				verbindungsAbschnitte: [{
					startHalt: { name: 'Berlin Hbf', abfahrt: { sollzeit: '2026-08-19T15:37:00' } },
					zielHalt: { name: 'Nuernberg Hbf', ankunft: { sollzeit: '2026-08-19T18:22:00' } },
					verkehrsmittel: { name: 'ICE 1601', produktGattung: 'ICE' },
				}],
			}],
		})
		const api = createDbApi({ transport: transportReturning(200, body) })
		const [journey] = await api.journeysAt('a', 'b', '2026-08-19T15:30:00', OPTIONS)
		expect(journey.price).toBe(49.99)
		expect(journey.durationMs).toBe(9900 * 1000)
		expect(journey.legs[0].line).toBe('ICE 1601')
	})
})

describe('the data DB sends that the fare figure alone hides', () => {
	const api = () => createDbApi({ transport: transportReturning(200, FIXTURE) })

	it('reads expected occupancy per class', async () => {
		const { intervals } = await api().bestPriceForDay('a', 'b', '2026-08-20', OPTIONS)
		const withLoad = intervals.flatMap(i => i.connections).find(c => c.occupancy !== null)
		expect(withLoad).toBeDefined()
		expect(withLoad?.occupancy?.second).toBeGreaterThan(0)
		expect(withLoad?.occupancy?.second).toBeLessThanOrEqual(4)
	})

	it('reads the boarding platform, which only exists on the stop list', async () => {
		const { intervals } = await api().bestPriceForDay('a', 'b', '2026-08-20', OPTIONS)
		const platform = intervals.flatMap(i => i.connections).flatMap(c => c.legs)
			.map(leg => leg.fromPlatform).find(value => value !== null)
		expect(platform).toBeTruthy()
	})

	it('reduces the train attribute list to labels worth showing', async () => {
		const { intervals } = await api().bestPriceForDay('a', 'b', '2026-08-20', OPTIONS)
		const amenities = intervals.flatMap(i => i.connections).flatMap(c => c.legs).flatMap(leg => leg.amenities)
		expect(amenities.length).toBeGreaterThan(0)
		// The operator name is in the same list and is not an onboard facility.
		expect(amenities).not.toContain('DB Fernverkehr AG')
		expect(new Set(amenities).size).toBeLessThanOrEqual(amenities.length)
	})

	it('keeps the operating company separate from onboard amenities', async () => {
		const { intervals } = await api().bestPriceForDay('a', 'b', '2026-08-20', OPTIONS)
		const operator = intervals.flatMap(i => i.connections).flatMap(c => c.legs)
			.map(leg => leg.operator).find(value => value)
		expect(operator).toBeTruthy()
	})

	it('retains DBs explicit notice that a train offers only second class', async () => {
		const client = createDbApi({ transport: transportReturning(200, CLASS_LIMITS) })
		const { intervals } = await client.bestPriceForDay('a', 'b', '2026-09-02', {
			...OPTIONS, firstClass: true,
		})
		const limited = intervals.flatMap(i => i.connections).flatMap(c => c.legs)
			.find(leg => leg.firstClassUnavailable === true)
		expect(limited).toBeDefined()
	})

	it('keeps the direction, which is how a platform display is read', async () => {
		const { intervals } = await api().bestPriceForDay('a', 'b', '2026-08-20', OPTIONS)
		const direction = intervals.flatMap(i => i.connections).flatMap(c => c.legs)
			.map(leg => leg.direction).find(value => value !== null)
		expect(direction).toBeTruthy()
	})

	it('carries the train identity and station ids the punctuality table is keyed by', async () => {
		const { intervals } = await api().bestPriceForDay('a', 'b', '2026-08-20', OPTIONS)
		const leg = intervals.flatMap(i => i.connections).flatMap(c => c.legs)
			.find(candidate => candidate.line === 'ICE 1003')
		expect(leg).toBeDefined()
		expect(leg?.category).toBe('ICE')
		expect(leg?.number).toBe('1003')
		expect(leg?.fromExtId).toBe('8098160')
		expect(leg?.toExtId).toBe('8000261')
	})

	it('takes the category from DB rather than the product group, which differs', async () => {
		// The Nightjet is produktGattung EC_IC but kategorie NJ. Keying punctuality
		// on the product group would look up a train that does not exist.
		const [nightjet] = await createDbApi({ transport: transportReturning(200, REALTIME) })
			.journeysAt('a', 'b', '2026-08-06T02:40:00', OPTIONS)
		expect(nightjet.legs[0].product).toBe('EC_IC')
		expect(nightjet.legs[0].category).toBe('NJ')
		expect(nightjet.legs[0].number).toBe('40490')
	})

	it('says which days the train actually runs, not just that it runs', async () => {
		// A watch set on a day this train does not run spends its whole request
		// budget proving that, and the traveller never learns why.
		const { intervals } = await api().bestPriceForDay('a', 'b', '2026-08-20', OPTIONS)
		const runsOn = intervals.flatMap(i => i.connections).map(c => c.runsOn).find(value => value !== null)
		expect(runsOn).toMatch(/\d/)
	})

	it('flags a change that stays on one platform even when the track number changes', async () => {
		// Measured: ICE 1005 arrives Nuernberg on track 8 and ICE 583 leaves from
		// track 9, and DB still reports samePlatform - they are the two faces of
		// one island. Comparing the track numbers ourselves would say the opposite
		// and send the traveller looking for stairs that are not there.
		const TRANSFER = readFileSync(join(HERE, '..', 'fixtures', 'fahrplan-umstieg.json'), 'utf8')
		const journeys = await createDbApi({ transport: transportReturning(200, TRANSFER) })
			.journeysAt('a', 'b', '2026-08-06T08:00:00', OPTIONS)
		const withChange = journeys.find(connection => connection.changes > 0)
		expect(withChange).toBeDefined()
		expect(withChange?.legs[0].samePlatformAfter).toBe(true)
		expect(withChange?.legs[0].toPlatform).not.toBe(withChange?.legs[1].fromPlatform)
	})

	it('keeps the international station code DB puts on every stop it returns', async () => {
		// The shops that sell the same journey key on this code, not on the DB id.
		// Recorded 2026-08-06: Berlin Hbf (tief) is L=8098160 and i=U\u00d7008031922.
		const TRANSFER = readFileSync(join(HERE, '..', 'fixtures', 'fahrplan-umstieg.json'), 'utf8')
		const [journey] = await createDbApi({ transport: transportReturning(200, TRANSFER) })
			.journeysAt('a', 'b', '2026-08-06T08:00:00', OPTIONS)
		expect(journey?.legs[0].fromExtId).toBe('8098160')
		expect(journey?.legs[0].fromUic).toBe('008031922')
		expect(journey?.legs[0].toUic).toMatch(/^\d{9}$/)
	})

	it('carries the partial-fare flag rather than presenting a part price as the price', async () => {
		const { intervals } = await api().bestPriceForDay('a', 'b', '2026-08-20', OPTIONS)
		for (const interval of intervals) expect(typeof interval.partial).toBe('boolean')
		for (const connection of intervals.flatMap(i => i.connections)) {
			expect(typeof connection.hasPartialPrice).toBe('boolean')
		}
	})
})

describe('realtime, against a response recorded while the train was running', () => {
	const journeys = () => createDbApi({ transport: transportReturning(200, REALTIME) })
		.journeysAt('a', 'b', '2026-08-06T02:40:00', OPTIONS)

	it('reports how late a running train is, at both ends of the leg', async () => {
		// NJ 40490, measured: departs Nuernberg 02:18 planned / 03:32 actual and
		// reaches Wuerzburg 03:14 planned / 04:23 actual.
		const [late] = await journeys()
		expect(late.legs[0].departureRealtime).toEqual({ actual: '2026-08-06T03:32:00', delayMinutes: 74 })
		expect(late.legs[0].arrivalRealtime).toEqual({ actual: '2026-08-06T04:23:00', delayMinutes: 69 })
		expect(late.arrivalRealtime?.delayMinutes).toBe(69)
	})

	it('leaves realtime null when DB has no prognosis, rather than claiming punctuality', async () => {
		// A zero here would render as "on time" for every train booked weeks out.
		const all = await journeys()
		const noPrognosis = all.find(connection => connection.legs[0].line === 'ICE 888')
		expect(noPrognosis).toBeDefined()
		expect(noPrognosis?.legs[0].departureRealtime).toBeNull()
		expect(noPrognosis?.departureRealtime).toBeNull()
		expect(noPrognosis?.arrivalRealtime).toBeNull()
	})

	it('reads the platform the train will actually use', async () => {
		const [late] = await journeys()
		expect(late.legs[0].fromPlatform).toBe('5')
		expect(late.legs[0].fromPlatformActual).toBe('6')
	})

	it('keeps the reason DB gives, which a delay figure alone does not explain', async () => {
		const [late] = await journeys()
		const texts = late.notices.map(notice => notice.text)
		expect(texts).toContain('Behördliche Maßnahme')
		expect(texts.some(text => /fährt abweichend/.test(text))).toBe(true)
	})

	it('carries the severity DB itself assigns to the whole journey', async () => {
		const all = await journeys()
		expect(all[0].disruption).toBe('HOCH')
		expect(all.find(connection => connection.legs[0].line === 'ICE 888')?.disruption).toBeNull()
	})
})

describe('request body', () => {
	it.each(['day', 'journeys', 'recon'] as const)(
		'uses the accompanied-child category without changing the adult BahnCard in %s', async method => {
			const options = {
				...defaultFareOptions(),
				travellers: [
					{ type: 'ERWACHSENER' as const, bahncard: 'BC25_2' as const },
					{ type: 'KIND' as const, bahncard: null },
				],
			}
			const before = JSON.stringify(options)
			const transport = vi.fn<Transport>(async () => ({ status: 200, body: '{"intervalle":[],"verbindungen":[]}' }))
			const api = createDbApi({ transport, retries: 0 })
			if (method === 'day') await api.bestPriceForDay('from-id', 'to-id', '2026-10-23', options)
			else if (method === 'journeys') await api.journeysAt('from-id', 'to-id', '2026-10-23T14:00:00', options)
			else await api.fareLadder('child-regression', '2026-10-23T14:38:00', options)
			const body = JSON.parse(transport.mock.calls[0][0].body as string)
			expect(body.reisende).toEqual([
				{ typ: 'ERWACHSENER', ermaessigungen: [{ art: 'BAHNCARD25', klasse: 'KLASSE_2' }], alter: [], anzahl: 1 },
				{ typ: 'FAMILIENKIND', ermaessigungen: [{ art: 'KEINE_ERMAESSIGUNG', klasse: 'KLASSENLOS' }], alter: [], anzahl: 1 },
			])
			expect(JSON.stringify(options)).toBe(before)
		},
	)

	const captured = async (options: FareOptions) => {
		const transport = vi.fn<Transport>(async () => ({ status: 200, body: '{"intervalle":[]}' }))
		await createDbApi({ transport }).bestPriceForDay('from-id', 'to-id', '2026-08-20', options)
		return JSON.parse(mockCall(transport)[0].body as string)
	}

	it('groups identical travellers the way bahn.de does', async () => {
		const body = await captured({
			...defaultFareOptions(),
			travellers: [
				{ type: 'ERWACHSENER', bahncard: null },
				{ type: 'ERWACHSENER', bahncard: null },
				{ type: 'KIND', bahncard: null },
			],
		})
		expect(body.reisende).toEqual([
			{ typ: 'ERWACHSENER', ermaessigungen: [{ art: 'KEINE_ERMAESSIGUNG', klasse: 'KLASSENLOS' }], alter: [], anzahl: 2 },
			{ typ: 'FAMILIENKIND', ermaessigungen: [{ art: 'KEINE_ERMAESSIGUNG', klasse: 'KLASSENLOS' }], alter: [], anzahl: 1 },
		])
	})

	it('keeps two travellers apart when only their BahnCard differs', async () => {
		const body = await captured({
			...defaultFareOptions(),
			travellers: [
				{ type: 'ERWACHSENER', bahncard: 'BC25_2' },
				{ type: 'ERWACHSENER', bahncard: null },
			],
		})
		expect(body.reisende).toHaveLength(2)
		expect(body.reisende[0].ermaessigungen[0].art).toBe('BAHNCARD25')
	})

	it('sends the class the card was bought for, not the class being travelled', async () => {
		// Measured: in first class a BahnCard 50 bought for first class prices
		// 74.99 EUR and the same card bought for second class prices 99.99 EUR.
		const body = await captured({
			...defaultFareOptions(),
			firstClass: true,
			travellers: [{ type: 'ERWACHSENER', bahncard: 'BC50_2' }],
		})
		expect(body.klasse).toBe('KLASSE_1')
		expect(body.reisende[0].ermaessigungen[0]).toEqual({ art: 'BAHNCARD50', klasse: 'KLASSE_2' })
	})

	it('omits the transfer constraints entirely when they are not set', async () => {
		// DB reads an absent key as "no constraint"; an explicit null is not the
		// same thing and has been observed to change the result set.
		const body = await captured(defaultFareOptions())
		expect('maxUmstiege' in body).toBe(false)
		expect('minUmstiegszeit' in body).toBe(false)
		expect('zwischenhalte' in body).toBe(false)
	})

	it('sends a via stop with its dwell time, and never an empty via list', async () => {
		const body = await captured({
			...defaultFareOptions(),
			via: [{ id: 'A=1@O=Leipzig Hbf@', name: 'Leipzig Hbf', dwellMinutes: 60 }],
		})
		expect(body.zwischenhalte).toEqual([{ id: 'A=1@O=Leipzig Hbf@', aufenthaltsdauer: 60 }])
	})

	it('anchors on arrival when the traveller asked to arrive by a time', async () => {
		expect((await captured(defaultFareOptions())).ankunftSuche).toBe('ABFAHRT')
		expect((await captured({ ...defaultFareOptions(), arriveBy: true })).ankunftSuche).toBe('ANKUNFT')
	})

	it('passes the bike and Deutschlandticket switches straight through', async () => {
		const body = await captured({ ...defaultFareOptions(), bikeCarriage: true, deutschlandTicketOnly: true })
		expect(body.bikeCarriage).toBe(true)
		expect(body.nurDeutschlandTicketVerbindungen).toBe(true)
	})
})

describe('fareLadder', () => {
	const RECON = readFileSync(join(HERE, '..', 'fixtures', 'recon.json'), 'utf8')

	it('retains the priced movement and full provider conditions as fare evidence', async () => {
		const api = createDbApi({ transport: transportReturning(200, RECON) })
		const [offer] = await api.fareLadder('ctx', '2026-08-20T08:36:00', defaultFareOptions())
		expect(offer.regionalEvidence?.itinerary?.legs[0]).toMatchObject({
			fromExtId: '8098160', toExtId: '8000261', number: '1005',
			departure: '2026-08-20T08:36:00', arrival: '2026-08-20T12:46:00',
		})
		expect(offer.regionalEvidence?.conditions[0].longText).toContain('Durchgangsfahrkarte')
	})

	it('names each fare and its conditions instead of one bare number', async () => {
		const api = createDbApi({ transport: transportReturning(200, RECON) })
		const offers = await api.fareLadder('ctx', '2026-08-20T08:00:00', defaultFareOptions())
		const superSaver = offers.find(offer => offer.name === 'Super Sparpreis' && !offer.firstClass)
		expect(superSaver).toBeDefined()
		expect(superSaver?.conditions.join(' ')).toContain('Zugbindung')
		expect(offers.some(offer => offer.name === 'Flexpreis')).toBe(true)
		expect(offers.some(offer => offer.firstClass)).toBe(true)
	})


	it('keeps equal prices with different priced movements separate', async () => {
		const root = JSON.parse(RECON)
		const first = root.verbindungen[0]
		const other = structuredClone(first)
		other.verbindungsAbschnitte[0].startHalt.extId = 'different-station'
		const body = JSON.stringify({ verbindungen: [first, other] })
		const offers = await createDbApi({ transport: transportReturning(200, body) })
			.fareLadder('ctx', '2026-08-20T08:36:00', defaultFareOptions())
		const matching = offers.filter(offer => offer.name === offers[0].name && offer.price === offers[0].price && offer.firstClass === offers[0].firstClass)
		expect(matching.map(offer => offer.regionalEvidence?.itinerary?.legs[0].fromExtId)).toEqual(['8098160', 'different-station'])
	})

	it('collapses the repeats DB emits per upsell context', async () => {
		const api = createDbApi({ transport: transportReturning(200, RECON) })
		const offers = await api.fareLadder('ctx', '2026-08-20T08:00:00', defaultFareOptions())
		const keys = offers.map(offer => `${offer.name}|${offer.firstClass}|${offer.price}`)
		expect(new Set(keys).size).toBe(keys.length)
	})

	it('extracts the euro figure DB itself attributes to a BahnCard', async () => {
		// That number is what makes a break-even statement arithmetic rather than
		// a guess at what a BahnCard is worth.
		const api = createDbApi({ transport: transportReturning(200, RECON) })
		const offers = await api.fareLadder('ctx', '2026-08-20T08:00:00', defaultFareOptions())
		const saving = offers.map(offer => offer.bahncardSaving).find(value => value !== null)
		expect(saving).toBeGreaterThan(0)
		expect(offers.some(offer => offer.isBahnCardOffer)).toBe(true)
	})

	it('recognises when a first-class supplement accepts a Deutschlandticket as its base', async () => {
		const api = createDbApi({ transport: transportReturning(200, FIRST_CLASS_UPGRADE) })
		const offers = await api.fareLadder('ctx', '2026-09-03T00:16:00', {
			...defaultFareOptions(), firstClass: true,
		})
		const upgrade = offers.find(offer => offer.requiresSecondClassTicket)
		expect(upgrade?.acceptsDeutschlandTicketAsBase).toBe(true)
	})

	it('does not treat a Deutschlandticket exclusion as acceptance', async () => {
		const response = JSON.stringify({ verbindungen: [{ reiseAngebote: [{
			name: 'Upgrade 1. Klasse',
			klasse: 'KLASSE_1',
			preis: { betrag: 12.9 },
			teilpreis: false,
			konditionsAnzeigen: [{
				textKurz: 'Nicht mit Deutschland-Ticket nutzbar',
				textLang: 'Dieses Angebot ist nicht g\u00fcltig mit einem Deutschland-Ticket.',
			}],
		}] }] })
		const api = createDbApi({ transport: transportReturning(200, response) })
		const [offer] = await api.fareLadder('ctx', '2026-09-03T00:16:00', {
			...defaultFareOptions(), firstClass: true,
		})

		expect(offer.requiresSecondClassTicket).toBe(true)
		expect(offer.acceptsDeutschlandTicketAsBase).toBe(false)
	})
})

describe('fareLadder with a FlixTrain carrier chain', () => {
	// Recorded 2026-12-06 from int.bahn.de, Berlin Hbf -> Stuttgart Hbf on
	// 2026-12-14, FLX 1237 to Heidelberg Hbf then ICE 1097, the day before DB
	// opened FlixTrain sales: every FlixTrain ticket reads NICHT_BUCHBAR.
	const CHAIN = readFileSync(join(HERE, '..', 'fixtures', 'recon-flixtrain-reisekette.json'), 'utf8')
	const onSale = (): string => {
		const root = JSON.parse(CHAIN)
		for (const offer of root.verbindungen[0].reiseAngebote) {
			for (const part of offer.hinfahrt.fahrtAngebote) {
				part.buchbarkeit = 'BUCHBAR'
			}
		}
		return JSON.stringify(root)
	}
	const ladder = (body: string) => createDbApi({ transport: transportReturning(200, body) })
		.fareLadder('ctx', '2026-12-14T13:52:00', defaultFareOptions())

	it('prices no bundle while one of its tickets is not on sale', async () => {
		const offers = await ladder(CHAIN)
		expect(offers.filter(offer => !offer.partial)).toEqual([])
		expect(offers.map(offer => offer.name)).not.toContain('Nicht flexibel')
	})

	it('keeps the first-class upgrade of the DB section alone from reading as a whole ticket', async () => {
		const offers = await ladder(onSale())
		const firstClass = offers.filter(offer => offer.firstClass)
		expect(firstClass.map(offer => [offer.name, offer.price])).toEqual([
			['Super Sparpreis', 23.99], ['Sparpreis', 29.99], ['Flexpreis', 77.4],
		])
		expect(firstClass.every(offer => offer.partial)).toBe(true)
	})

	it('prices the whole bundle once DB sells both tickets and names each one', async () => {
		const offers = await ladder(onSale())
		const whole = offers.filter(offer => !offer.partial)
		expect(whole.map(offer => [offer.name, offer.price])).toEqual([
			['Nicht flexibel', 85.37], ['Teilweise flexibel', 89.37], ['Beste Flexibilit\u00e4t', 109.28],
		])
		expect(whole[0].conditions[0]).toBe('2 Fahrkarten: FlixTrain bis Heidelberg Hbf, DB ab Heidelberg Hbf')
	})

	it('reads a chain that leaves a gap between its tickets as partial', async () => {
		const root = JSON.parse(onSale())
		root.verbindungen[0].reiseAngebote[0].hinfahrt.fahrtAngebote[1].haltIntervall.abfahrtHalt = 'Mannheim Hbf'
		const offers = await ladder(JSON.stringify(root))
		expect(offers.find(offer => offer.name === 'Nicht flexibel')?.partial).toBe(true)
	})
})
