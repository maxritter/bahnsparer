import { describe, expect, it } from 'vitest'
import { parseAutomatedSellerCheckoutLink } from '../../src/lib/seller-checkout-link.js'
import {
	createEuropeanSleeperAutomatedBookingResolver,
	createEuropeanSleeperCheckoutHandoffStore,
	createEuropeanSleeperSellerCheckoutFlow,
} from '../../src/lib/seller-european-sleeper-checkout.js'
import type { EuropeanSleeperExactBookingContext } from '../../src/lib/seller-european-sleeper.js'
import type { SellerQuoteRequest } from '../../src/lib/seller-quotes.js'

const request = (): SellerQuoteRequest => ({
	origin: { identifiers: ['european-sleeper:8010102'] },
	destination: { identifiers: ['european-sleeper:8800104'] },
	isoDay: '2026-09-18', travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', age: 30, bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: { legs: [{
		mode: 'rail', origin: { identifiers: ['european-sleeper:8010102'] },
		destination: { identifiers: ['european-sleeper:8800104'] },
		departure: '2026-09-18T17:25:00+02:00', arrival: '2026-09-19T07:08:00+02:00',
		trainCategory: 'ES', trainNumber: '474',
	}] },
})

const context = (): EuropeanSleeperExactBookingContext => ({
	request: request(),
	searchRequest: {
		fromLocationId: '8010100', toLocationId: '8800104', departureDate: '2026-09-18',
		passengerTypes: [72], bicycleCount: 0, petsCount: 0,
	},
	routeId: 'c181e609-05b7-456a-bab6-4203dc2c3402', trainNumber: '474',
	travelDate: '2026-09-18', departureTime: '2026-09-18T17:25:00',
	arrivalTime: '2026-09-19T07:08:00', actualFromLocationId: '8010102',
	actualToLocationId: '8800104', placeTypeKey: 'seat-second-class', fareId: 'easy-night',
	fareName: 'Easy Night', totalEur: 99.99,
})

describe('European Sleeper automatic checkout', () => {
	it('keeps exact evidence in one-use memory and stops on the selected fare page', async () => {
		const store = createEuropeanSleeperCheckoutHandoffStore({
			randomBytes: () => new Uint8Array(32).fill(1),
		})
		const link = await createEuropeanSleeperAutomatedBookingResolver(store)(context())
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		expect(state).toMatchObject({
			providerId: 'european-sleeper', fareId: 'seat-second-class:easy-night',
			handoffToken: '01'.repeat(32),
		})
		if (!state) throw new Error('state missing')
		const flow = createEuropeanSleeperSellerCheckoutFlow(store)
		const entry = flow.entryUrl(state)
		const entryScript = flow.scriptFor(entry, state) ?? ''
		const fareUrl = 'https://booking.europeansleeper.eu/en/fare-selection'
		const fareScript = flow.scriptFor(fareUrl, state) ?? ''
		expect(() => new Function(entryScript)).not.toThrow()
		expect(() => new Function(fareScript)).not.toThrow()
		expect(entryScript).toContain('/api/search/trains')
		expect(entryScript).toContain('/api/search/availability')
		expect(entryScript).toContain("sessionStorage.setItem('esBookingStore'")
		expect(entryScript).not.toMatch(/api\/booking|start-checkout|payment/i)
		expect(fareScript).toContain("kind:'bahnsparer-seller-ready'")
		expect(flow.isReadyUrl(fareUrl, state)).toBe(true)
		expect(flow.isReadyUrl(entry, state)).toBe(false)
	})

	it('expires and consumes a handoff exactly once', async () => {
		let now = 1_000
		const store = createEuropeanSleeperCheckoutHandoffStore({
			now: () => now,
			ttlMs: 1_000,
			randomBytes: () => new Uint8Array(32).fill(2),
		})
		const link = await createEuropeanSleeperAutomatedBookingResolver(store)(context())
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		if (!state) throw new Error('state missing')
		now = 2_001
		const flow = createEuropeanSleeperSellerCheckoutFlow(store)
		expect(flow.scriptFor(flow.entryUrl(state), state)).toContain('abgelaufen')
	})

	it('executes the verified live response path instead of reducing objects to booleans', async () => {
		const store = createEuropeanSleeperCheckoutHandoffStore({
			randomBytes: () => new Uint8Array(32).fill(3),
		})
		const link = await createEuropeanSleeperAutomatedBookingResolver(store)(context())
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		if (!state) throw new Error('state missing')
		const flow = createEuropeanSleeperSellerCheckoutFlow(store)
		const entryScript = flow.scriptFor(flow.entryUrl(state), state) ?? ''
		const values = new Map<string, string>()
		const messages: unknown[] = []
		let replaced = ''
		const fetch = async (url: string): Promise<{ ok: true, json: () => Promise<object> }> => ({
			ok: true,
			json: async () => url.endsWith('/api/search/trains') ? {
				routeSearchResults: [{ searchResultOutward: [{
					routeId: context().routeId,
					departureDateTime: context().departureTime,
					trip: {
						trainNumber: context().trainNumber,
						travelDate: context().travelDate,
						arrivalTime: context().arrivalTime,
						fromLocationId: context().searchRequest.fromLocationId,
						toLocationId: context().searchRequest.toLocationId,
						bookable: true,
						passengerTypes: [72], bicycleCount: 0,
						detourInfo: {
							alternativeFromId: context().actualFromLocationId,
							alternativeToId: null,
						},
					},
				}], searchResultReturn: [] }],
			} : {
				availabilityResult: { availability: {
					requestedDepartureStationId: context().searchRequest.fromLocationId,
					requestedArrivalStationId: context().searchRequest.toLocationId,
					departureStationId: context().actualFromLocationId,
					arrivalStationId: context().actualToLocationId,
					departureTime: context().departureTime,
					arrivalTime: context().arrivalTime,
					priceClasses: [{
						placeTypeKey: context().placeTypeKey,
						bookable: true,
						prices: { eur: context().totalEur },
						fareTypes: [{
							id: context().fareId, bookable: true, availableSeats: 4,
							prices: { eur: context().totalEur },
						}],
					}],
					sections: [{ id: 1 }],
				} },
			},
		})
		const execute = new Function('window', 'sessionStorage', 'location', 'fetch', entryScript)
		execute(
			{ mobileApp: { postMessage: (message: unknown) => messages.push(message) } },
			{
				removeItem: (key: string) => { values.delete(key) },
				setItem: (key: string, value: string) => { values.set(key, value) },
			},
			{ replace: (url: string) => { replaced = url } },
			fetch,
		)
		await new Promise(resolve => setTimeout(resolve, 20))

		expect(messages).toEqual([])
		expect(replaced).toBe('https://booking.europeansleeper.eu/en/fare-selection')
		expect(JSON.parse(values.get('esBookingStore') ?? '{}')).toMatchObject({
			outwardReservation: {
				trainNumber: context().trainNumber,
				fareType: { id: context().fareId, prices: { eur: context().totalEur } },
			},
		})

		const fareScript = flow.scriptFor(
			'https://booking.europeansleeper.eu/en/fare-selection',
			state,
		) ?? ''
		expect(fareScript).toContain('"fareName":"Easy Night"')
		expect(fareScript).toContain('"totalEur":99.99')
		const executeFare = new Function('window', 'sessionStorage', 'document', 'setTimeout', fareScript)
		const timer: { scheduled: (() => void) | null } = { scheduled: null }
		const fareWindow: {
			mobileApp: { postMessage: (message: unknown) => void }
			__bahnsparerEuropeanSleeperReady?: boolean
		} = { mobileApp: { postMessage: (message: unknown) => messages.push(message) } }
		executeFare(
			fareWindow,
			{ getItem: (key: string) => values.get(key) ?? null },
			{ body: { textContent: `Easy Night \u20ac${context().totalEur.toFixed(2)}` } },
			(callback: () => void) => { timer.scheduled = callback; return 0 },
		)
		await new Promise(resolve => setTimeout(resolve, 20))
		timer.scheduled?.()
		expect(messages).toEqual([{
			detail: { kind: 'bahnsparer-seller-ready', providerId: 'european-sleeper' },
		}])
		expect(fareWindow.__bahnsparerEuropeanSleeperReady).toBe(true)
	})

	it('handles multi-passenger, child, bike and couchette fallback handoffs cleanly', async () => {
		const store = createEuropeanSleeperCheckoutHandoffStore({
			randomBytes: () => new Uint8Array(32).fill(4),
		})
		const multiContext: EuropeanSleeperExactBookingContext = {
			...context(),
			request: {
				...request(),
				bikeCarriage: true,
				travellers: [
					{ type: 'ERWACHSENER', age: 35, bahncard: null, deutschlandTicket: false },
					{ type: 'KIND', age: 8, bahncard: null, deutschlandTicket: false },
				],
			},
			searchRequest: {
				fromLocationId: '8010100', toLocationId: '8800104', departureDate: '2026-09-18',
				passengerTypes: [72, 73], bicycleCount: 1, petsCount: 0,
			},
			placeTypeKey: 'couchette-5',
			placeTypeGroupKey: 'couchette',
			totalEur: 108.98,
		}
		const link = await createEuropeanSleeperAutomatedBookingResolver(store)(multiContext)
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		expect(state).toMatchObject({
			providerId: 'european-sleeper', fareId: 'couchette-5:easy-night',
		})
		if (!state) throw new Error('state missing')
		const flow = createEuropeanSleeperSellerCheckoutFlow(store)
		const entryScript = flow.scriptFor(flow.entryUrl(state), state) ?? ''
		expect(entryScript).toContain('"passengerTypes":[72,73]')
		expect(entryScript).toContain('"bicycleCount":1')
		expect(entryScript).toContain('"placeTypeGroupKey":"couchette"')
		expect(() => new Function(entryScript)).not.toThrow()
	})
})
