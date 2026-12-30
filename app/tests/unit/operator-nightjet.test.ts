import { describe, expect, it, vi } from 'vitest'
import { createNightjetProvider, NIGHTJET_ID } from '../../src/lib/operator-nightjet.js'
import { deduplicateNightjetTrips, viennaMidnightMs } from '../../src/lib/operator-nightjet-parse.js'
import { operatorTripEndpointMatch } from '../../src/lib/operators.js'
import { operatorTripConnection } from '../../src/lib/operator-trip-connection.js'
import {
	activeOperators, createOperators, filterHiddenOperatorIntervals,
} from '../../src/lib/operator-registry.js'
import {
	defaultFareOptions, type Connection, type FareInterval, type FareOptions, type Leg, type Station,
	type TransportRequest,
} from '../../src/lib/types.js'
import { makeLeg, makeOperatorTrip } from '../support/factories.js'

const HAMBURG: Station = {
	id: '8002549', extId: '8002549', name: 'Hamburg Hbf', lat: 53.5527, lon: 10.0069,
}
const BERLIN: Station = {
	id: '8011160', extId: '8011160', name: 'Berlin Hbf', lat: 52.5256, lon: 13.3695,
}
const WIEN: Station = {
	id: '8103000', extId: '8103000', name: 'Wien Hbf', lat: 48.1850, lon: 16.3780,
}
const NUERNBERG: Station = {
	id: '8000284', extId: '8000284', name: 'N\u00fcrnberg Hbf', lat: 49.4456, lon: 11.0829,
}
const ZUERICH: Station = {
	id: '8503000', extId: '8503000', name: 'Z\u00fcrich HB', lat: 47.3782, lon: 8.5402,
}
const DAY = '2027-01-21'

const offer = (overrides: Record<string, unknown> = {}) => ({
	departure: `${DAY}T20:28:00+01:00`,
	arrival: '2027-01-22T09:18:00+01:00',
	bestOffers: {
		se: { name: 'Sparschiene inkl. Reservierung', price: 49.9 },
		le: { name: 'Sparschiene inkl. Reservierung', price: 99.9 },
		be: { name: 'Sparschiene inkl. Reservierung', price: 154.9 },
	},
	...overrides,
})

const setup = (
	origin: Station = HAMBURG,
	destination: Station = WIEN,
	responder: (request: TransportRequest) => { status: number, body: string } = () => ({
		status: 200,
		body: JSON.stringify([offer()]),
	}),
) => {
	const requests: TransportRequest[] = []
	const provider = createNightjetProvider(async request => {
		requests.push(request)
		return responder(request)
	})
	const route = provider.serves(origin, destination)
	if (!route) {
		throw new Error(`fixture route ${origin.name} -> ${destination.name} not served`)
	}
	return { provider, route, requests }
}

describe('viennaMidnightMs', () => {
	it('computes exact Europe/Vienna midnight across CET, CEST and DST boundaries', () => {
		expect(viennaMidnightMs('2027-01-21')).toBe(Date.parse('2027-01-20T23:00:00Z'))
		expect(viennaMidnightMs('2027-06-21')).toBe(Date.parse('2027-06-20T22:00:00Z'))
		// Last Sunday of March 2027 is 2027-03-28: 00:00 is still CET (+01:00).
		expect(viennaMidnightMs('2027-03-28')).toBe(Date.parse('2027-03-27T23:00:00Z'))
		expect(viennaMidnightMs('2027-03-29')).toBe(Date.parse('2027-03-28T22:00:00Z'))
		// Last Sunday of October 2027 is 2027-10-31: 00:00 is still CEST (+02:00).
		expect(viennaMidnightMs('2027-10-31')).toBe(Date.parse('2027-10-30T22:00:00Z'))
		expect(viennaMidnightMs('2027-11-01')).toBe(Date.parse('2027-10-31T23:00:00Z'))
		expect(viennaMidnightMs('2027-02-30')).toBeNull()
		expect(viennaMidnightMs('not-a-date')).toBeNull()
	})
})

describe('OeBB Nightjet operator adapter', () => {
	it('parses the cheapest available accommodation tier with exact endpoints and itinerary', async () => {
		const { provider, route, requests } = setup()
		const trips = await provider.day(route, DAY, defaultFareOptions())
		expect(trips).toHaveLength(1)
		const trip = trips[0]!
		expect(trip).toMatchObject({
			providerId: NIGHTJET_ID,
			operator: '\u00d6BB Nightjet',
			departure: '2027-01-21T20:28:00+01:00',
			arrival: '2027-01-22T09:18:00+01:00',
			price: 49.9,
			changes: 0,
			departureStation: 'Hamburg Hbf',
			arrivalStation: 'Wien Hbf',
			departureStopId: '8002549',
			arrivalStopId: '8103000',
			className: 'NJ 491 \u00b7 Sitzwagen (Sparschiene)',
		})
		expect(operatorTripEndpointMatch(trip, HAMBURG, WIEN)).toEqual({
			departure: 'exact', arrival: 'exact', comparable: true,
		})
		const connection = operatorTripConnection(trip)
		expect(connection?.legs[0]).toMatchObject({
			line: 'NJ 491', category: 'NJ', number: '491', fromExtId: '8002549', toExtId: '8103000',
		})
		expect(requests).toHaveLength(1)
		expect(requests[0]?.url).toBe(
			`https://www.nightjet.com/nj-booking-ocp/destinations/offers/NJ%20491/8002549/8103000/${viennaMidnightMs(DAY)}?forward=true`,
		)
	})

	it('falls back honestly to Liegewagen or Schlafwagen when Sitzwagen is unavailable', async () => {
		const couchetteOnly = setup(BERLIN, ZUERICH, () => ({
			status: 200,
			body: JSON.stringify([offer({
				departure: `${DAY}T20:51:00+01:00`,
				arrival: '2027-01-22T10:05:00+01:00',
				bestOffers: {
					le: { name: 'Sparschiene Komfort inkl. Reservierung', price: 84.9 },
					be: { name: 'Standardticket inkl. Reservierung', price: 114.9 },
				},
			})]),
		}))
		const couchetteTrips = await couchetteOnly.provider.day(couchetteOnly.route, DAY, defaultFareOptions())
		expect(couchetteTrips[0]?.price).toBe(84.9)
		expect(couchetteTrips[0]?.className).toBe('NJ 408 \u00b7 Liegewagen (Komfortticket)')

		const sleeperOnly = setup(BERLIN, ZUERICH, () => ({
			status: 200,
			body: JSON.stringify([offer({
				departure: `${DAY}T20:51:00+01:00`,
				arrival: '2027-01-22T10:05:00+01:00',
				bestOffers: {
					be: { name: 'Standardticket inkl. Reservierung', price: 149.9 },
				},
			})]),
		}))
		const sleeperTrips = await sleeperOnly.provider.day(sleeperOnly.route, DAY, defaultFareOptions())
		expect(sleeperTrips[0]?.price).toBe(149.9)
		expect(sleeperTrips[0]?.className).toBe('NJ 408 \u00b7 Schlafwagen (Standardticket)')
	})

	it('ignores sold-out offers, invalid prices, and next-day jumps from forward=true', async () => {
		const { provider, route } = setup(HAMBURG, WIEN, () => ({
			status: 200,
			body: JSON.stringify([
				offer({ bestOffers: {} }),
				offer({ departure: '2027-01-22T20:28:00+01:00', arrival: '2027-01-23T09:18:00+01:00' }),
				offer({ bestOffers: { se: { name: 'Sparschiene', price: 0 } } }),
				offer({ bestOffers: { se: { name: 'Sparschiene', price: -5 } } }),
			]),
		}))
		expect(await provider.day(route, DAY, defaultFareOptions())).toEqual([])
	})

	it('deduplicates coupled train wings sharing the same departure and arrival', async () => {
		const { provider, route } = setup(HAMBURG, NUERNBERG, request => {
			const is40491 = request.url.includes('NJ%2040491')
			return {
				status: 200,
				body: JSON.stringify([offer({
					departure: `${DAY}T20:28:00+01:00`,
					arrival: '2027-01-22T03:15:00+01:00',
					bestOffers: {
						se: { name: 'Sparschiene inkl. Reservierung', price: is40491 ? 39.9 : 49.9 },
					},
				})]),
			}
		})
		const trips = await provider.day(route, DAY, defaultFareOptions())
		expect(trips).toHaveLength(1)
		expect(trips[0]?.price).toBe(39.9)
		expect(trips[0]?.className).toBe('NJ 40491 \u00b7 Sitzwagen (Sparschiene)')

		const tied = deduplicateNightjetTrips([
			makeOperatorTrip({
				id: 'EN-50237', providerId: NIGHTJET_ID, operator: 'EuroNight', price: 34.9,
				departure: `${DAY}T20:29:00+01:00`, arrival: '2027-01-22T01:28:00+01:00',
			}),
			makeOperatorTrip({
				id: 'NJ-237', providerId: NIGHTJET_ID, operator: '\u00d6BB Nightjet', price: 34.9,
				departure: `${DAY}T20:29:00+01:00`, arrival: '2027-01-22T01:28:00+01:00',
			}),
		])
		expect(tied.map(item => item.id)).toEqual(['NJ-237'])
	})

	it('blocks first class, bicycles, multi-passenger parties, and non-adult travellers fail-closed', () => {
		const { provider } = setup()
		const single = defaultFareOptions()
		expect(provider.blocks(single)).toBeNull()
		// BahnCard is handled via operator-compare caveats, not blocked.
		expect(provider.blocks({
			...single,
			travellers: [{ type: 'ERWACHSENER', bahncard: 'BC25_2' }],
		})).toBeNull()

		const firstClass: FareOptions = { ...single, firstClass: true }
		expect(provider.blocks(firstClass)).toBe('first-class')
		expect(provider.blockReason?.(firstClass, 'first-class')).toMatch(/1\.-Klasse/)

		const withBike: FareOptions = { ...single, bikeCarriage: true }
		expect(provider.blocks(withBike)).toBe('party')
		expect(provider.blockReason?.(withBike, 'party')).toMatch(/Fahrradpreis/)

		const twoAdults: FareOptions = {
			...single,
			travellers: [
				{ type: 'ERWACHSENER', bahncard: null },
				{ type: 'ERWACHSENER', bahncard: null },
			],
		}
		expect(provider.blocks(twoAdults)).toBe('party')

		for (const type of ['KIND', 'KLEINKIND', 'JUGENDLICHER', 'SENIOR', 'HUND'] as const) {
			expect(provider.blocks({ ...single, travellers: [{ type, bahncard: null }] })).toBe('party')
		}
		expect(provider.blocks({
			...single, travellers: [{ type: 'ERWACHSENER', age: 12, bahncard: null }],
		})).toBe('party')
	})

	it('builds an official nightjet.com route-day deep link with exact EVA station ids', () => {
		const { provider, route } = setup(BERLIN, WIEN)
		const booking = provider.bookingLink(route, DAY, defaultFareOptions())
		expect(booking).toEqual({
			href: `https://www.nightjet.com/de/ticket-buchen/#/home?from=8098160&to=8103000&date=${DAY}`,
			precision: 'route-day',
		})
		expect(provider.bookingLink(route, DAY, { ...defaultFareOptions(), firstClass: true }).href).toBe('')
		expect(provider.bookingLink(route, 'invalid', defaultFareOptions()).href).toBe('')
	})

	it('matches DB-listed Nightjet and Nightjet-sold EN legs without matching unrelated EuroNight or ICE legs', () => {
		const { provider } = setup()
		const leg = (category: string | null, number: string | null, operator: string | null): Leg =>
			({ category, number, operator }) as Leg
		expect(provider.matchesLeg?.(leg('NJ', '491', 'DB Fernverkehr AG'))).toBe(true)
		expect(provider.matchesLeg?.(leg('EC', '491', '\u00d6BB Nightjet'))).toBe(true)
		expect(provider.matchesLeg?.(leg('EN', '50237', 'M\u00c1V-START'))).toBe(true)
		expect(provider.matchesLeg?.(leg('EN', '345', 'SJ AB'))).toBe(false)
		expect(provider.matchesLeg?.(leg('ICE', '91', 'DB Fernverkehr AG'))).toBe(false)
		expect(provider.matchesLeg?.(leg('RJX', '63', '\u00d6BB'))).toBe(false)
	})

	it('fails loudly on HTTP errors and invalid payloads so availability stays unknown', async () => {
		const down = setup(HAMBURG, WIEN, () => ({ status: 503, body: '{}' }))
		await expect(down.provider.day(down.route, DAY, defaultFareOptions())).rejects.toThrow('HTTP 503')

		const badJson = setup(HAMBURG, WIEN, () => ({ status: 200, body: 'not-json' }))
		await expect(badJson.provider.day(badJson.route, DAY, defaultFareOptions())).rejects.toThrow('invalid JSON')

		const nonArray = setup(HAMBURG, WIEN, () => ({ status: 200, body: '{"offers":[]}' }))
		await expect(nonArray.provider.day(nonArray.route, DAY, defaultFareOptions())).rejects.toThrow('invalid response')
	})

	it('integrates with the registry, caching, and DB-leg hide filtering', async () => {
		const transport = vi.fn(async () => ({ status: 200, body: JSON.stringify([offer()]) }))
		const providers = createOperators(transport)
		const active = activeOperators({
			providers, origin: HAMBURG, destination: WIEN, options: defaultFareOptions(),
		})
		const nightjet = active.find(entry => entry.provider.id === NIGHTJET_ID)
		expect(nightjet).toBeDefined()

		await nightjet!.provider.day(nightjet!.route, DAY, defaultFareOptions())
		await nightjet!.provider.day(nightjet!.route, DAY, defaultFareOptions())
		expect(transport).toHaveBeenCalledTimes(1)

		const njConnection: Connection = {
			departure: `${DAY}T20:28:00+01:00`,
			arrival: '2027-01-22T09:18:00+01:00',
			durationMs: 12 * 3600_000,
			changes: 0,
			price: 49.9,
			legs: [makeLeg({ line: 'NJ 491', category: 'NJ', number: '491', operator: '\u00d6BB Nightjet' })],
			stopovers: [],
			occupancy: null,
			departureRealtime: null,
			arrivalRealtime: null,
			disruption: null,
			notices: [],
			hasPartialPrice: false,
			cancelled: false,
			runsOn: null,
		}
		const interval: FareInterval = {
			from: `${DAY}T18:00:00+01:00`,
			to: `${DAY}T24:00:00+01:00`,
			price: 49.9,
			isBest: true,
			partial: false,
			connections: [njConnection],
		}
		const filtered = filterHiddenOperatorIntervals([interval], providers, [NIGHTJET_ID])
		expect(filtered[0]?.connections).toEqual([])
		expect(filtered[0]?.price).toBeNull()
	})
})
