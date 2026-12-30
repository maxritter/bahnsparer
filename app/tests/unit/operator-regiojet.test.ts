import { describe, expect, it, vi } from 'vitest'
import { createRegioJetProvider } from '../../src/lib/operator-regiojet.js'
import { defaultFareOptions, type FareOptions, type Leg, type Station, type TransportRequest } from '../../src/lib/types.js'

const PRAGUE: Station = {
	id: '5400014', extId: '5400014', name: 'Prag Hbf', lat: 50.0829, lon: 14.4356,
}
const VIENNA: Station = {
	id: '8103000', extId: '8103000', name: 'Wien Hbf', lat: 48.1852, lon: 16.3765,
}
const DAY = '2026-10-13'

const raw = (part: Record<string, unknown> = {}) => ({
	id: '8730597632',
	departureStationId: 372825000,
	arrivalStationId: 3741302011,
	departureTime: `${DAY}T06:01:00.000+02:00`,
	arrivalTime: `${DAY}T10:21:00.000+02:00`,
	freeSeatsCount: 384,
	priceFrom: 12.9,
	vehicleTypes: ['TRAIN'],
	transfersCount: 0,
	...part,
})

const setup = (routes = [raw()]) => {
	const requests: TransportRequest[] = []
	const provider = createRegioJetProvider(async request => {
		requests.push(request)
		return { status: 200, body: JSON.stringify({ routes }) }
	})
	const route = provider.serves(PRAGUE, VIENNA)
	if (!route) throw new Error('fixture route not served')
	return { provider, route, requests }
}

describe('RegioJet route and fare adapter', () => {
	it('resolves an exact generated train corridor without a request', () => {
		const { provider, requests } = setup()
		expect(provider.serves(PRAGUE, VIENNA)).not.toBeNull()
		expect(requests).toHaveLength(0)
		expect(provider.serves(PRAGUE, { ...VIENNA, name: 'Graz Hbf', lat: 47.0707, lon: 15.4395 })).toBeNull()
	})

	it('returns only exact direct available train results with a party total and seat-included label', async () => {
		const { provider, route, requests } = setup([
			raw(),
			raw({ id: 'bus', vehicleTypes: ['BUS'] }),
			raw({ id: 'mixed', vehicleTypes: ['TRAIN', 'BUS'] }),
			raw({ id: 'change', transfersCount: 1 }),
			raw({ id: 'wrong-stop', arrivalStationId: 4111552003 }),
			raw({ id: 'sold', freeSeatsCount: 0 }),
			raw({ id: 'wrong-day', departureTime: '2026-10-14T06:01:00.000+02:00' }),
			raw({ id: 'partial', priceFrom: Number.NaN }),
		])
		const trips = await provider.day(route, DAY, defaultFareOptions())
		expect(trips).toEqual([expect.objectContaining({
			id: '8730597632',
			providerId: 'regiojet',
			operator: 'RegioJet',
			price: 12.9,
			changes: 0,
			departureStation: 'Prag - Hbf.',
			arrivalStation: 'Wien - Hbf',
			seatIncluded: true,
		})])
		expect(trips[0]?.className).toBeUndefined()
		expect(requests).toHaveLength(1)
		expect(requests[0].body).toBeNull()
		expect(requests[0].headers).toMatchObject({ 'X-Currency': 'EUR', 'X-Lang': 'de' })
	})

	it('prices 1st class from C2/TRAIN_BUSINESS detail and fails closed when unavailable or sold out', async () => {
		const requests: TransportRequest[] = []
		const provider = createRegioJetProvider(async request => {
			requests.push(request)
			if (request.url.includes('/routes/search/simple')) {
				return {
					status: 200,
					body: JSON.stringify({
						routes: [
							raw({ id: 'has-c2', priceFrom: 16.9 }),
							raw({ id: 'sold-c2', priceFrom: 16.9 }),
							raw({ id: 'no-c2', priceFrom: 16.9 }),
						],
					}),
				}
			}
			if (request.url.includes('/routes/has-c2/simple')) {
				return {
					status: 200,
					body: JSON.stringify({
						priceClasses: [
							{ seatClassKey: 'C0', price: 18.9, freeSeatsCount: 50, bookable: true, tariffs: ['REGULAR'] },
							{ seatClassKey: 'C2', price: 30.9, freeSeatsCount: 14, bookable: true, tariffs: ['REGULAR'] },
						],
					}),
				}
			}
			if (request.url.includes('/routes/sold-c2/simple')) {
				return {
					status: 200,
					body: JSON.stringify({
						priceClasses: [
							{ seatClassKey: 'C0', price: 18.9, freeSeatsCount: 50, bookable: true, tariffs: ['REGULAR'] },
							{ seatClassKey: 'C2', price: 30.9, freeSeatsCount: 0, bookable: true, tariffs: ['REGULAR'] },
						],
					}),
				}
			}
			return {
				status: 200,
				body: JSON.stringify({
					priceClasses: [
						{ seatClassKey: 'TRAIN_STANDARD_PL', price: 22.9, freeSeatsCount: 40, bookable: true, tariffs: ['REGULAR'] },
					],
				}),
			}
		})
		const route = provider.serves(PRAGUE, VIENNA)!
		const firstOptions = { ...defaultFareOptions(), firstClass: true }
		expect(provider.blocks(firstOptions)).toBeNull()
		const trips = await provider.day(route, DAY, firstOptions)
		expect(trips).toEqual([expect.objectContaining({
			id: 'has-c2',
			price: 30.9,
			className: 'Business',
			seatIncluded: true,
		})])
		expect(requests[1]?.headers.Accept).toBe('application/json')
	})

	it('labels night-train couchette fallback honestly and skips women-only compartments', async () => {
		const provider = createRegioJetProvider(async request => {
			if (request.url.includes('/routes/search/simple')) {
				return {
					status: 200,
					body: JSON.stringify({
						routes: [raw({
							id: 'night-1',
							departureTime: `${DAY}T21:55:00.000+02:00`,
							arrivalTime: '2026-10-14T03:35:00.000+02:00',
							priceFrom: 49.9,
						})],
					}),
				}
			}
			return {
				status: 200,
				body: JSON.stringify({
					priceClasses: [
						{ seatClassKey: 'TRAIN_STANDARD_PL', price: 22.9, freeSeatsCount: 0, bookable: false },
						{ seatClassKey: 'TRAIN_COUCHETTE_RELAX_FOR_WOMEN', price: 45.9, freeSeatsCount: 10, bookable: true },
						{ seatClassKey: 'TRAIN_COUCHETTE_RELAX', price: 49.9, freeSeatsCount: 12, bookable: true },
					],
				}),
			}
		})
		const route = provider.serves(PRAGUE, VIENNA)!
		const trips = await provider.day(route, DAY, defaultFareOptions())
		expect(trips).toEqual([expect.objectContaining({
			id: 'night-1',
			price: 49.9,
			className: 'Liegewagen',
		})])
		expect(trips[0]?.seatIncluded).toBeUndefined()
	})

	it('maps only traveller categories whose complete tariff is known', async () => {
		const { provider, route, requests } = setup()
		const options: FareOptions = {
			...defaultFareOptions(),
			travellers: [
				{ type: 'ERWACHSENER', bahncard: null },
				{ type: 'SENIOR', bahncard: null },
				{ type: 'JUGENDLICHER', age: 17, bahncard: null },
				{ type: 'JUGENDLICHER', age: 25, bahncard: null },
				{ type: 'KLEINKIND', bahncard: null },
			],
		}
		expect(provider.blocks(options)).toBeNull()
		await provider.day(route, DAY, options)
		const url = new URL(requests[0].url)
		expect(url.searchParams.getAll('tariffs')).toEqual([
			'REGULAR', 'ISIC', 'CZECH_STUDENT_PASS_15', 'REGULAR', 'ATTENDED_CHILD',
		])
	})

	it('blocks ambiguous children, animals and bicycles while allowing first class', () => {
		const { provider } = setup()
		const withTraveller = (type: 'KIND' | 'HUND'): FareOptions => ({
			...defaultFareOptions(), travellers: [{ type, bahncard: null }],
		})
		expect(provider.blocks(withTraveller('KIND'))).toBe('party')
		expect(provider.blockReason?.(withTraveller('KIND'), 'party')).toMatch(/zwei Altersgruppen/)
		expect(provider.blocks(withTraveller('HUND'))).toBe('party')
		expect(provider.blocks({ ...defaultFareOptions(), bikeCarriage: true })).toBe('party')
		expect(provider.blocks({ ...defaultFareOptions(), firstClass: true })).toBeNull()
	})

	it('hands the exact stations, day and party to the official route-day search', () => {
		const { provider, route } = setup()
		const booking = provider.bookingLink(route, DAY, defaultFareOptions())
		const url = new URL(booking.href)
		expect(booking.precision).toBe('route-day')
		expect(url.origin).toBe('https://regiojet.com')
		expect(url.searchParams.get('departureDate')).toBe(DAY)
		expect(url.searchParams.get('fromLocationId')).toBe('372825000')
		expect(url.searchParams.get('toLocationId')).toBe('3741302011')
		expect(url.searchParams.getAll('tariffs')).toEqual(['REGULAR'])
	})

	it('matches an explicitly named RegioJet leg but never a Railjet category alone', () => {
		const { provider } = setup()
		const leg = (operator: string | null, category: string): Leg => ({ operator, category }) as Leg
		expect(provider.matchesLeg?.(leg('RegioJet a.s.', 'RJ'))).toBe(true)
		expect(provider.matchesLeg?.(leg('\u00d6BB', 'RJ'))).toBe(false)
	})

	it('fails loudly on transport and schema errors so absence stays unknown', async () => {
		const transport = vi.fn(async () => ({ status: 503, body: '{}' }))
		const provider = createRegioJetProvider(transport)
		const route = provider.serves(PRAGUE, VIENNA)!
		await expect(provider.day(route, DAY, defaultFareOptions())).rejects.toThrow('HTTP 503')
	})
})
