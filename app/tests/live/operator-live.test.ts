import { describe, expect, it } from 'vitest'
import { addDays, todayInBerlin } from '../../src/lib/calendar.js'
import { createFlixProvider } from '../../src/lib/operator-flix.js'
import { createGoVoltaProvider } from '../../src/lib/operator-govolta.js'
import { createLeoProvider } from '../../src/lib/operator-leo.js'
import { createRegioJetProvider } from '../../src/lib/operator-regiojet.js'
import { createWestbahnProvider } from '../../src/lib/operator-westbahn.js'
import { defaultFareOptions, type FareOptions, type Station, type Transport } from '../../src/lib/types.js'

const live = process.env.OPERATOR_LIVE_SMOKE === '1'

const transport: Transport = async request => {
	const response = await fetch(request.url, {
		method: request.method,
		headers: {
			'Accept': 'application/json',
			'Accept-Language': 'de',
			'User-Agent': 'Bahnsparer operator live smoke (https://bahnsparer.de)',
			...request.headers,
		},
		body: request.body,
		signal: AbortSignal.timeout(30_000),
	})
	return { status: response.status, body: await response.text() }
}

const station = (id: string, name: string, lat: number, lon: number): Station => ({
	id, extId: id, name, lat, lon,
})

const future = (days = 14): string => addDays(todayInBerlin(), days)

const withTravellers = (
	travellers: FareOptions['travellers'],
	over: Partial<FareOptions> = {},
): FareOptions => ({ ...defaultFareOptions(), travellers, ...over })

describe.skipIf(!live)('live operator sources', () => {
	it('prices Flix for two adults', async () => {
		const provider = createFlixProvider(transport)
		const route = provider.serves(
			station('8098160', 'Berlin Hbf', 52.525589, 13.369549),
			station('8000207', 'Koeln Hbf', 50.943029, 6.95873),
		)
		expect(route).not.toBeNull()
		const trips = await provider.day(route!, future(), withTravellers([
			{ type: 'ERWACHSENER', bahncard: null },
			{ type: 'ERWACHSENER', bahncard: null },
		]))
		expect(trips.length).toBeGreaterThan(0)
		expect(trips.every(trip => trip.price > 0 && trip.operator.length > 0)).toBe(true)
	})

	it('prices Westbahn parties, bicycle and both requested classes', async () => {
		const provider = createWestbahnProvider(transport)
		const route = provider.serves(
			station('8000261', 'Muenchen Hbf', 48.140531, 11.560026),
			station('1290101', 'Wien Westbahnhof', 48.1965, 16.33654),
		)
		expect(route).not.toBeNull()
		const adult = { type: 'ERWACHSENER' as const, bahncard: null }
		const parties = [
			withTravellers([adult, adult]),
			withTravellers([adult, { type: 'KIND', bahncard: null }]),
			withTravellers([adult], { bikeCarriage: true }),
			withTravellers([adult], { firstClass: true }),
		]
		const results = await Promise.all(parties.map(options => provider.day(route!, future(), options)))
		expect(results.every(trips => trips.length > 0 && trips.every(trip => trip.price > 0))).toBe(true)
		expect(results[0].some(trip => trip.className === 'Standard bei Westbahn')).toBe(true)
		expect(results[0].some(trip => trip.className === 'Comfort bei Westbahn')).toBe(true)
		expect(results[3].some(trip => trip.className === 'First bei Westbahn')).toBe(true)
	})

	it('prices Leo mixed travellers, bicycle, Economy and Business on an exact day', async () => {
		const provider = createLeoProvider(transport)
		const route = provider.serves(
			station('8000261', 'M\u00fcnchen Hbf', 48.140531, 11.560026),
			station('5457076', 'Prag Hbf', 50.084446, 14.436423),
		)
		expect(route).not.toBeNull()
		const party = [
			{ type: 'ERWACHSENER' as const, bahncard: null },
			{ type: 'SENIOR' as const, bahncard: null },
			{ type: 'KIND' as const, bahncard: null },
			{ type: 'JUGENDLICHER' as const, age: 18, bahncard: null },
		]
		let exactDay = ''
		let economy = [] as Awaited<ReturnType<typeof provider.day>>
		for (let offset = 7; offset <= 20 && economy.length === 0; offset++) {
			exactDay = future(offset)
			economy = await provider.day(route!, exactDay, withTravellers(party, { bikeCarriage: true }))
		}
		expect(economy.length).toBeGreaterThan(0)
		expect(economy.every(trip => trip.departure.slice(0, 10) === exactDay)).toBe(true)
		expect(economy.some(trip => trip.className?.includes('Economy'))).toBe(true)
		const business = await provider.day(route!, exactDay, withTravellers(party, {
			bikeCarriage: true, firstClass: true,
		}))
		expect(business.some(trip => trip.className?.includes('Business'))).toBe(true)
	})

	it('reads GoVolta Economy and Comfort from the live flow API across cached horizon windows', async () => {
		let calls = 0
		const provider = createGoVoltaProvider(async request => {
			calls++
			return transport(request)
		})
		const route = provider.serves(
			station('8400058', 'Amsterdam Centraal', 52.3791, 4.9003),
			station('8010404', 'Berlin-Spandau', 52.5338, 13.2009),
		)
		expect(route).not.toBeNull()
		const party = withTravellers([
			{ type: 'ERWACHSENER', bahncard: null },
			{ type: 'SENIOR', bahncard: null },
			{ type: 'JUGENDLICHER', age: 19, bahncard: null },
			{ type: 'KIND', bahncard: null },
		])
		let day = ''
		let economy = [] as Awaited<ReturnType<typeof provider.day>>
		for (let offset = 1; offset <= 30 && economy.length === 0; offset++) {
			day = future(offset)
			economy = await provider.scanDay!(route!, day, party)
		}
		expect(economy.some(trip => trip.className === 'Economy bei GoVolta' && trip.price > 0)).toBe(true)
		const comfort = await provider.scanDay!(route!, day, { ...party, firstClass: true })
		expect(comfort.some(trip => trip.className === 'Comfort bei GoVolta' && trip.price > 0)).toBe(true)
		expect(calls).toBe(2)
	}, 30_000)

	it('prices two RegioJet cross-border corridors and confirms the shown fare is bookable', async () => {
		const provider = createRegioJetProvider(transport)
		const corridors = [
			[
				station('5457076', 'Prag Hbf', 50.0829, 14.4356),
				station('8103000', 'Wien Hbf', 48.1852, 16.3765),
			],
			[
				station('5457076', 'Prag Hbf', 50.0829, 14.4356),
				station('5100028', 'Krakau Hbf', 50.0694, 19.9479),
			],
		] as const
		for (const [origin, destination] of corridors) {
			const route = provider.serves(origin, destination)
			expect(route).not.toBeNull()
			let day = ''
			let trips = [] as Awaited<ReturnType<typeof provider.day>>
			for (let offset = 7; offset <= 35 && trips.length === 0; offset++) {
				day = future(offset)
				trips = await provider.day(route!, day, defaultFareOptions())
			}
			expect(trips.length).toBeGreaterThan(0)
			const trip = trips[0]
			const handoff = new URL(provider.bookingLink(route!, day, defaultFareOptions()).href)
			const detail = await transport({
				url: `https://brn-ybus-pubapi.sa.cz/restapi/routes/${trip.id}/simple?` +
					`fromStationId=${handoff.searchParams.get('fromLocationId')}&` +
					`toStationId=${handoff.searchParams.get('toLocationId')}&tariffs=REGULAR`,
				method: 'GET',
				headers: { 'X-Currency': 'EUR', 'X-Lang': 'de' },
				body: null,
			})
			expect(detail.status).toBe(200)
			const verified = JSON.parse(detail.body) as {
				priceClasses?: Array<{ price?: number, bookable?: boolean }>
				sections?: Array<{ vehicleType?: string }>
			}
			expect(verified.sections?.every(section => section.vehicleType === 'TRAIN')).toBe(true)
			expect(verified.priceClasses?.some(price => price.bookable === true && price.price === trip.price)).toBe(true)
		}
	}, 60_000)
})
