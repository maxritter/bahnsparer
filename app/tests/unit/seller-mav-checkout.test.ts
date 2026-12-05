import { describe, expect, it } from 'vitest'
import { parseAutomatedSellerCheckoutLink } from '../../src/lib/seller-checkout-link.js'
import {
	createMavAutomatedBookingResolver, createMavCheckoutHandoffStore,
	createMavSellerCheckoutFlow, type MavCheckoutHandoff,
} from '../../src/lib/seller-mav-checkout.js'
import type { MavExactBookingContext } from '../../src/lib/seller-mav.js'
import type { SellerQuoteRequest } from '../../src/lib/seller-quotes.js'

const request = (): SellerQuoteRequest => ({
	origin: { identifiers: ['eva:8000261', 'mav:008020347'], displayName: 'Muenchen Hbf' },
	destination: { identifiers: ['eva:5500003', 'mav:005510017'], displayName: 'Budapest-Keleti' },
	isoDay: '2026-10-15',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', age: 27, bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: { legs: [{
		mode: 'rail',
		origin: { identifiers: ['eva:8000261', 'mav:008020347'] },
		destination: { identifiers: ['eva:5500003', 'mav:005510017'] },
		departure: '2026-10-15T13:28:00+02:00',
		arrival: '2026-10-15T20:19:00+02:00',
		trainCategory: 'RJX',
		trainNumber: '65',
	}] },
})

const rawRoute = (): Record<string, unknown> => ({
	offerIdentity: 'verified-offer-65',
	serializedOfferData: 'opaque-route-data-that-must-not-enter-the-link',
	departure: { time: '2026-10-15T13:28:00+02:00' },
	arrival: { time: '2026-10-15T20:19:00+02:00' },
	travelClasses: [{
		name: '2', price: { amount: 51, amountInDefaultCurrency: 18870 },
	}],
	details: {
		tickets: [{
			offerId: 'START_EUROPA_DE_RJX_2KO_IK',
			name: 'START Europa DE',
			placeReservationNeeded: false,
			discountedGrossPrice: { amount: 51, amountInDefaultCurrency: 18870 },
		}],
		routes: [{
			startStation: { code: '008020347' },
			destionationStation: { code: '005510017' },
			departure: { time: '2026-10-15T13:28:00+02:00' },
			arrival: { time: '2026-10-15T20:19:00+02:00' },
			trainDetails: {
				trainKind: { sortName: 'rjx' }, trainNumber: '65', trainId: 'fresh-dynamic-id',
			},
		}],
	},
})

const context = (): MavExactBookingContext => ({
	sessionId: '7ced8f41-e278-44d6-a209-7f0626d46f69',
	request: request(),
	offerIdentity: 'verified-offer-65',
	serializedOfferData: 'opaque-route-data-that-must-not-enter-the-link',
	fareId: 'START_EUROPA_DE_RJX_2KO_IK',
	checkoutHuf: 18870,
	nativeEur: 51,
	rawRoute: rawRoute(),
})

const bytes = (value: number) => (): Uint8Array => new Uint8Array(32).fill(value)

const handoff = (): MavCheckoutHandoff => ({
	sessionId: '7ced8f41-e278-44d6-a209-7f0626d46f69',
	originId: '008020347',
	destinationId: '005510017',
	isoDay: '2026-10-15',
	firstDeparture: '2026-10-15T13:28:00+02:00',
	lastArrival: '2026-10-15T20:19:00+02:00',
	travelReturnDate: '2026-10-15T13:58:00+02:00',
	fareId: 'START_EUROPA_DE_RJX_2KO_IK',
	fareName: 'START Europa DE',
	checkoutHuf: 18870,
	nativeEur: 51,
	legs: [{
		originId: '008020347', destinationId: '005510017',
		departure: '2026-10-15T13:28:00+02:00', arrival: '2026-10-15T20:19:00+02:00',
		trainCategory: 'RJX', trainNumber: '65',
	}],
})

describe('MAV automated checkout', () => {
	it('accepts the UIC identities carried by a real DB-selected journey', async () => {
		const value = context()
		value.request.origin = {
			identifiers: ['eva:8000261', 'db:8000261', 'uic:008020347'],
			displayName: 'Muenchen Hbf',
		}
		value.request.destination = {
			identifiers: ['eva:5500003', 'db:5500003', 'uic:005510017'],
			displayName: 'Budapest-Keleti',
		}
		value.request.itinerary = { legs: [{
			...value.request.itinerary.legs[0]!,
			origin: value.request.origin,
			destination: value.request.destination,
		}] }
		const store = createMavCheckoutHandoffStore({ randomBytes: bytes(7) })

		const link = await createMavAutomatedBookingResolver(store)(value)

		expect(parseAutomatedSellerCheckoutLink(link?.href ?? '')).toMatchObject({
			providerId: 'mav', originId: '008020347', destinationId: '005510017',
		})
	})

	it('keeps the opaque route in bounded one-use memory and returns exact public proof only', async () => {
		const store = createMavCheckoutHandoffStore({ randomBytes: bytes(1) })
		const link = await createMavAutomatedBookingResolver(store)(context())
		expect(link).toMatchObject({ precision: 'fare', automation: 'same-origin-webview' })
		expect(link?.href).not.toContain('opaque-route-data')
		expect(link?.href).not.toContain('verified-offer-65')
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		expect(state).toMatchObject({
			providerId: 'mav', originId: '008020347', destinationId: '005510017',
			fareId: 'START_EUROPA_DE_RJX_2KO_IK', handoffToken: '01'.repeat(32),
		})
		expect(store.take(state?.handoffToken ?? '')).toMatchObject({
			checkoutHuf: 18870, nativeEur: 51, fareName: 'START Europa DE',
		})
		expect(store.take(state?.handoffToken ?? '')).toBeNull()
	})

	it('expires a handoff and evicts the oldest entry at the configured bound', () => {
		let now = 1_000
		let seed = 1
		const store = createMavCheckoutHandoffStore({
			now: () => now,
			ttlMs: 1_000,
			maxEntries: 1,
			randomBytes: () => new Uint8Array(32).fill(seed++),
		})
		const first = store.put(handoff())
		const second = store.put({ ...handoff(), fareId: 'FLEX', fareName: 'Flex' })
		expect(store.take(first ?? '')).toBeNull()
		now = 2_001
		expect(store.take(second ?? '')).toBeNull()
	})

	it('retains the exact train while accepting MAVs connected platform pseudo-segment', async () => {
		const value = context()
		const details = value.rawRoute.details as { routes: Array<Record<string, unknown>> }
		const train = details.routes[0]!
		train.startStation = { code: '008069685' }
		details.routes.unshift({
			startStation: { code: '008020347' },
			destionationStation: { code: '008069685' },
			departure: { time: '2026-10-15T13:18:00+02:00' },
			arrival: { time: '2026-10-15T13:28:00+02:00' },
			trainDetails: {
				trainKind: null, trainNumber: null, trainId: null,
			},
		})
		const store = createMavCheckoutHandoffStore({ randomBytes: bytes(9) })
		const link = await createMavAutomatedBookingResolver(store)(value)
		expect(parseAutomatedSellerCheckoutLink(link?.href ?? '')).toMatchObject({
			providerId: 'mav', fareId: 'START_EUROPA_DE_RJX_2KO_IK',
		})
	})

	it.each([
		['changed checkout total', (value: MavExactBookingContext) => { value.checkoutHuf = 18871 }],
		['changed opaque response', (value: MavExactBookingContext) => {
			value.serializedOfferData = 'another-route'
		}],
		['another train', (value: MavExactBookingContext) => {
			const route = value.rawRoute.details as { routes: Array<Record<string, unknown>> }
			const train = route.routes[0]?.trainDetails as Record<string, unknown>
			train.trainNumber = '66'
		}],
		['manual reservation choice', (value: MavExactBookingContext) => {
			const details = value.rawRoute.details as { tickets: Array<Record<string, unknown>> }
			details.tickets[0]!.placeReservationNeeded = true
		}],
		['discounted party', (value: MavExactBookingContext) => {
			value.request = { ...value.request, travellers: [{
				...value.request.travellers[0]!, deutschlandTicket: true,
			}] }
		}],
	])('fails closed for %s', async (_label, mutate) => {
		const value = context()
		mutate(value)
		const store = createMavCheckoutHandoffStore({ randomBytes: bytes(2) })
		await expect(createMavAutomatedBookingResolver(store)(value)).resolves.toBeNull()
	})

	it('freshens the quote, selects no separate seat, selects the exact fare and stops at guest checkout', async () => {
		const store = createMavCheckoutHandoffStore({ randomBytes: bytes(3) })
		const link = await createMavAutomatedBookingResolver(store)(context())
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		if (!state) throw new Error('state missing')
		const flow = createMavSellerCheckoutFlow(store)
		expect(flow.persistWebViewData).toBe(true)
		const reservationUrl =
			'https://jegy.mav.hu/jegy/szeretne-helyetfoglalni?step=2&placeReservationNeeded=false'
		const offersUrl = 'https://jegy.mav.hu/jegy/ajanlatok?step=5'
		const loginUrl =
			'https://jegy.mav.hu/bejelentkezes?ticketPurchaseInProgress=true&redirect=%2Fjegy%2Fajanlatok%3Fstep%3D5'

		const bootstrap = flow.scriptFor(flow.entryUrl(state), state) ?? ''
		const reservation = flow.scriptFor(reservationUrl, state) ?? ''
		const offers = flow.scriptFor(offersUrl, state) ?? ''
		const login = flow.scriptFor(loginUrl, state) ?? ''
		for (const script of [bootstrap, reservation, offers, login]) {
			expect(() => new Function(script)).not.toThrow()
		}

		expect(bootstrap).toContain("post('GetOfferRequest',offerRequest)")
		expect(bootstrap).toContain("sessionStorage.setItem('currentItem'")
		expect(bootstrap).toContain('selectedOdaUtiRoute:selectedRoute')
		expect(bootstrap).not.toContain('opaque-route-data')
		expect(reservation).toContain('i do not want to buy reservation.')
		expect(reservation).toContain('choices[0].click()')
		expect(offers).toContain("expected.checkoutHuf")
		expect(offers).toContain('choices[0].click()')
		expect(login).toContain('continue without signing in')
		expect(login).toContain("kind:'bahnsparer-seller-ready'")
		expect(flow.isReadyUrl(loginUrl, state)).toBe(true)
		expect(flow.isReadyUrl(offersUrl, state)).toBe(false)
	})

	it('allows only the exact official navigation sequence and destroys claimed state on finish', async () => {
		const store = createMavCheckoutHandoffStore({ randomBytes: bytes(4) })
		const link = await createMavAutomatedBookingResolver(store)(context())
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		if (!state) throw new Error('state missing')
		const flow = createMavSellerCheckoutFlow(store)
		expect(flow.allowsUrl('https://jegy.mav.hu/', state)).toBe(true)
		expect(flow.allowsUrl('https://evil.jegy.mav.hu/', state)).toBe(false)
		expect(flow.allowsUrl('http://jegy.mav.hu/', state)).toBe(false)
		expect(flow.allowsUrl('https://jegy.mav.hu/jegy/ajanlatok?step=5&next=evil', state)).toBe(false)
		expect(flow.scriptFor('https://jegy.mav.hu/', state)).toContain('GetOfferRequest')
		flow.finish?.(state, 'failed')
		expect(flow.scriptFor('https://jegy.mav.hu/', state)).toContain('bahnsparer-seller-error')
	})
})
