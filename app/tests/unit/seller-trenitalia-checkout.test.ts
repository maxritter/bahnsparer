import { describe, expect, it, vi } from 'vitest'
import { parseAutomatedSellerCheckoutLink } from '../../src/lib/seller-checkout-link.js'
import {
	createSerializedTrenitaliaCookieJar, createTrenitaliaAutomatedBookingResolver,
	createTrenitaliaCheckoutHandoffStore, createTrenitaliaSellerCheckoutFlow,
	type TrenitaliaCheckoutHandoff,
} from '../../src/lib/seller-trenitalia-checkout.js'
import type { TrenitaliaExactBookingContext } from '../../src/lib/seller-trenitalia.js'
import type { SellerQuoteRequest } from '../../src/lib/seller-quotes.js'
import type { Transport } from '../../src/lib/types.js'

const request = (): SellerQuoteRequest => ({
	origin: { identifiers: ['eva:8000261', 'trenitalia:800020347'], displayName: 'Muenchen Hbf' },
	destination: { identifiers: ['eva:8302430', 'trenitalia:830002430'], displayName: 'Verona Porta Nuova' },
	isoDay: '2026-10-13',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', age: 27, bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: { legs: [{
		mode: 'rail',
		origin: { identifiers: ['eva:8000261', 'trenitalia:800020347'] },
		destination: { identifiers: ['eva:8302430', 'trenitalia:830002430'] },
		departure: '2026-10-13T11:23:00.000+02:00',
		arrival: '2026-10-13T16:59:00.000+02:00',
		trainCategory: 'RJ',
		trainNumber: '85',
	}] },
})

const context = (): TrenitaliaExactBookingContext => ({
	request: request(),
	origin: { id: 800020347, name: 'Muenchen Hbf' },
	destination: { id: 830002430, name: 'Verona Porta Nuova' },
	departureTime: '2026-10-13T11:23:00.000',
	trains: [{
		originName: 'Muenchen Hbf',
		destinationName: 'Verona Porta Nuova',
		departure: '2026-10-13T11:23:00.000+02:00',
		arrival: '2026-10-13T16:59:00.000+02:00',
		category: 'RJ',
		number: '85',
	}],
	fare: {
		name: 'Sparschiene Adult',
		serviceName: '2\u00aa CLASSE',
		amount: 24.4,
		currency: 'EUR',
		terms: {
			trainBinding: 'bound',
			validity: { kind: 'itinerary' },
			refund: 'not-permitted',
			exchange: 'not-permitted',
			seatReservation: 'included',
			localTransit: 'not-included',
		},
		seatReservationIncluded: true,
		legs: [{
			offerId: 123,
			serviceId: 300009,
			offerName: 'Sparschiene Adult',
			serviceName: '2\u00aa CLASSE',
			amount: 24.4,
			seatReservationIncluded: true,
			defaultSelected: true,
		}],
	},
})

const bytes = (value: number) => (): Uint8Array => new Uint8Array(32).fill(value)

const handoff = (): TrenitaliaCheckoutHandoff => ({
	originId: '800020347',
	destinationId: '830002430',
	originName: 'Muenchen Hbf',
	destinationName: 'Verona Porta Nuova',
	isoDay: '2026-10-13',
	departureTime: '2026-10-13T11:23:00.000',
	travelClass: 'second',
	fareId: 'ti-12345678-2440',
	linkFareName: 'Sparschiene Adult',
	fareName: 'Sparschiene Adult',
	serviceName: '2\u00aa CLASSE',
	totalEur: 24.4,
	seatReservationIncluded: true,
	legs: [{
		originId: '800020347', destinationId: '830002430',
		originName: 'Muenchen Hbf', destinationName: 'Verona Porta Nuova',
		departure: '2026-10-13T11:23:00.000+02:00',
		arrival: '2026-10-13T16:59:00.000+02:00',
		trainCategory: 'RJ', trainNumber: '85',
	}],
	selectedOffers: [{
		serviceId: 300009, offerId: 123,
		serviceName: '2\u00aa CLASSE', offerName: 'Sparschiene Adult',
		amountEur: 24.4, seatReservationIncluded: true, defaultSelected: true,
	}],
})

describe('Trenitalia automated checkout', () => {
	it('keeps checkout state in bounded one-use memory and returns only exact public proof', async () => {
		const store = createTrenitaliaCheckoutHandoffStore({ randomBytes: bytes(1) })
		const link = await createTrenitaliaAutomatedBookingResolver(store)(context())
		expect(link).toMatchObject({ precision: 'fare', automation: 'same-origin-webview' })
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		expect(state).toMatchObject({
			providerId: 'trenitalia', originId: '800020347', destinationId: '830002430',
			fareName: 'Sparschiene Adult', handoffToken: '01'.repeat(32),
			legs: [{ trainCategory: 'RJ', trainNumber: '85' }],
		})
		expect(link?.href).not.toMatch(/cartId|csrf|solutionId|cookie/i)
		expect(store.take(state?.handoffToken ?? '')).toMatchObject({
			fareName: 'Sparschiene Adult', serviceName: '2\u00aa CLASSE', totalEur: 24.4,
		})
		expect(store.take(state?.handoffToken ?? '')).toBeNull()
	})

	it('supports 1st-class non-default offer selection and SEMI FLEX refund terms', async () => {
		const value = context()
		value.request.travelClass = 'first'
		value.fare = {
			name: 'SEMI FLEX',
			serviceName: '1\u00aa CLASSE',
			amount: 50.4,
			currency: 'EUR',
			terms: {
				trainBinding: 'bound',
				validity: { kind: 'itinerary' },
				refund: 'permitted-with-fee',
				exchange: 'not-permitted',
				seatReservation: 'included',
				localTransit: 'not-included',
			},
			seatReservationIncluded: true,
			legs: [{
				offerId: 1958,
				serviceId: 300001,
				offerName: 'SEMI FLEX',
				serviceName: '1\u00aa CLASSE',
				amount: 50.4,
				seatReservationIncluded: true,
				defaultSelected: false,
			}],
		}
		const store = createTrenitaliaCheckoutHandoffStore({ randomBytes: bytes(9) })
		const link = await createTrenitaliaAutomatedBookingResolver(store)(value)
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		expect(state).toMatchObject({
			providerId: 'trenitalia', travelClass: 'first', fareName: 'SEMI FLEX',
		})
		const stored = store.take(state?.handoffToken ?? '')
		expect(stored).toMatchObject({
			travelClass: 'first', serviceName: '1\u00aa CLASSE', totalEur: 50.4,
			selectedOffers: [{ serviceId: 300001, offerId: 1958, defaultSelected: false }],
		})
	})

	it('expires a handoff and evicts the oldest entry at the configured bound', () => {
		let now = 1_000
		let seed = 2
		const store = createTrenitaliaCheckoutHandoffStore({
			now: () => now,
			ttlMs: 1_000,
			maxEntries: 1,
			randomBytes: () => new Uint8Array(32).fill(seed++),
		})
		const first = store.put(handoff())
		const second = store.put({ ...handoff(), fareName: 'Another exact fare' })
		expect(store.take(first ?? '')).toBeNull()
		now = 2_001
		expect(store.take(second ?? '')).toBeNull()
	})

	it.each([
		['changed station id', (value: TrenitaliaExactBookingContext) => { value.origin.id = 800020348 }],
		['changed search time', (value: TrenitaliaExactBookingContext) => {
			value.departureTime = '2026-10-13T11:24:00.000'
		}],
		['another train', (value: TrenitaliaExactBookingContext) => { value.trains[0]!.number = '86' }],
		['unknown flexibility', (value: TrenitaliaExactBookingContext) => {
			value.fare.terms.refund = 'unknown'
		}],
		['mismatched class service', (value: TrenitaliaExactBookingContext) => {
			value.request.travelClass = 'first'
		}],
		['mismatched leg sum', (value: TrenitaliaExactBookingContext) => {
			value.fare.legs = [{ ...value.fare.legs[0]!, amount: 10 }]
		}],
		['discounted party', (value: TrenitaliaExactBookingContext) => {
			value.request = { ...value.request, travellers: [{
				...value.request.travellers[0]!, bahncard: 'BC25_2',
			}] }
		}],
	])('fails closed for %s', async (_label, mutate) => {
		const value = context()
		mutate(value)
		const store = createTrenitaliaCheckoutHandoffStore({ randomBytes: bytes(3) })
		await expect(createTrenitaliaAutomatedBookingResolver(store)(value)).resolves.toBeNull()
	})

	it('rejects a mismatched first origin before reading the last leg', async () => {
		const value = context()
		value.request.itinerary.legs[0]!.origin = { identifiers: ['eva:8000261', 'trenitalia:800020348'] }
		const store = createTrenitaliaCheckoutHandoffStore({ randomBytes: bytes(3) })
		const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'at')
		delete (Array.prototype as { at?: unknown }).at
		try {
			await expect(createTrenitaliaAutomatedBookingResolver(store)(value)).resolves.toBeNull()
		} finally {
			if (descriptor) {
				Object.defineProperty(Array.prototype, 'at', descriptor)
			}
		}
	})

	it('rechecks the final fare in a fresh cart without whitelist/enabled and stops at empty passenger fields', async () => {
		const store = createTrenitaliaCheckoutHandoffStore({ randomBytes: bytes(4) })
		const link = await createTrenitaliaAutomatedBookingResolver(store)(context())
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		if (!state) throw new Error('state missing')
		const flow = createTrenitaliaSellerCheckoutFlow(store)
		const entry = flow.entryUrl(state)
		const travellers =
			'https://www.lefrecce.it/Channels.Website.WEB/?cid=app&lang=en' +
			'#/travellers/xbc27840a-b7a8-4a7f-aa97-c6381a4c400a'
		const bootstrap = flow.scriptFor(entry, state) ?? ''
		const ready = flow.scriptFor(travellers, state) ?? ''
		for (const script of [bootstrap, ready]) expect(() => new Function(script)).not.toThrow()

		expect(bootstrap).not.toContain('whitelist/enabled')
		expect(bootstrap).toContain("'ticket/solutions'")
		expect(bootstrap).toContain("'/add?solutionId='")
		expect(bootstrap).toContain("'reservation/create?cartId='")
		expect(bootstrap).toContain("'&currentSolutionId='")
		expect(bootstrap).toContain('finalCartMatches(cart,reservation,solutionId,matched.selected)')
		expect(bootstrap).toContain("pipe('update_getCartResponse',cart)")
		expect(bootstrap).toContain("navigateToRoute('travellers',{solutionId})")
		expect(bootstrap).not.toMatch(/eval\(|new Function|script\.src/)
		expect(ready).toContain("['param-10','param-11','param-20','contact-mail-conf']")
		expect(ready).toContain('state && object(cart)')
		expect(ready).toContain("input.value === ''")
		expect(ready).toContain("kind:'bahnsparer-seller-ready'")
		expect(flow.isReadyUrl(travellers, state)).toBe(true)
		expect(flow.isReadyUrl(entry, state)).toBe(false)
	})

	it('allows only the official entry and exact passenger route, then destroys claimed state', async () => {
		const store = createTrenitaliaCheckoutHandoffStore({ randomBytes: bytes(5) })
		const link = await createTrenitaliaAutomatedBookingResolver(store)(context())
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		if (!state) throw new Error('state missing')
		const flow = createTrenitaliaSellerCheckoutFlow(store)
		const entry = flow.entryUrl(state)
		expect(flow.allowsUrl(entry, state)).toBe(true)
		expect(flow.allowsUrl(
			`${entry}#/travellers/xbc27840a-b7a8-4a7f-aa97-c6381a4c400a`, state,
		)).toBe(true)
		expect(flow.allowsUrl(`${entry}#/search-results`, state)).toBe(false)
		expect(flow.allowsUrl('https://evil.lefrecce.it/Channels.Website.WEB/?cid=app&lang=en', state)).toBe(false)
		expect(flow.allowsUrl('http://www.lefrecce.it/Channels.Website.WEB/?cid=app&lang=en', state)).toBe(false)
		expect(flow.allowsUrl(`${entry}&next=evil`, state)).toBe(false)
		expect(flow.scriptFor(entry, state)).toContain('ticket/solutions')
		flow.finish?.(state, 'failed')
		expect(flow.scriptFor(entry, state)).toContain('bahnsparer-seller-error')
	})
})

describe('Trenitalia serialized cookie sessions', () => {
	it('holds one session at a time and releases it only on close', async () => {
		const jar = createSerializedTrenitaliaCookieJar()
		const first = await jar.createSession()
		let secondResolved = false
		const secondPromise = jar.createSession().then(session => {
			secondResolved = true
			return session
		})
		await Promise.resolve()
		expect(secondResolved).toBe(false)

		const transport: Transport = vi.fn(async () => ({ status: 200, body: '{}' }))
		await expect(first.request(transport, {
			url: 'https://www.lefrecce.it/Channels.Website.BFF.WEB/website/ticket/solutions',
			method: 'POST', headers: {}, body: '{}',
		})).resolves.toEqual({ status: 200, body: '{}' })
		await first.close()
		const second = await secondPromise
		expect(secondResolved).toBe(true)
		await expect(first.request(transport, {
			url: 'https://www.lefrecce.it/Channels.Website.BFF.WEB/website/cart',
			method: 'GET', headers: {}, body: null,
		})).rejects.toThrow('closed')
		await expect(second.request(transport, {
			url: 'https://example.com/', method: 'GET', headers: {}, body: null,
		})).rejects.toThrow('outside')
		await second.close()
		await second.close()
	})
})
