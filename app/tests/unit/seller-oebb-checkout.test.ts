import { describe, expect, it, vi } from 'vitest'
import type { PluginListenerHandle } from '@capacitor/core'
import { parseAutomatedSellerCheckoutLink } from '../../src/lib/seller-checkout-link.js'
import type { SellerCheckoutBrowserClient } from '../../src/lib/seller-checkout-runtime.js'
import {
	createOebbCheckoutHandoffStore, createOebbSellerCheckoutFlow,
	createOebbReservationBookingResolver, createOebbWebViewQuoteResolver,
	type OebbCheckoutHandoff,
} from '../../src/lib/seller-oebb-checkout.js'
import type { OebbExactFareContext, OebbStationRecord } from '../../src/lib/seller-oebb.js'
import type { ReservationRequest } from '../../src/lib/reservation-providers.js'
import type { SellerQuoteRequest } from '../../src/lib/seller-quotes.js'

const MUNICH = {
	identifiers: ['eva:8000261', 'oebb:8000261'],
	displayName: 'M\u00fcnchen Hbf',
}
const VIENNA = {
	identifiers: ['eva:8103000', 'oebb:1190100'],
	displayName: 'Wien Hbf',
}
const REQUEST: SellerQuoteRequest = {
	origin: MUNICH,
	destination: VIENNA,
	isoDay: '2026-10-13',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', age: 31, bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: { legs: [{
		mode: 'rail', origin: MUNICH, destination: VIENNA,
		departure: '2026-10-13T13:13:00+02:00',
		arrival: '2026-10-13T17:40:00+02:00',
		trainCategory: 'RJX', trainNumber: '67',
	}] },
}
const MUNICH_RECORD: OebbStationRecord = {
	searchNumber: 8000261, eva: 8000261, name: 'M\u00fcnchen Hbf', meta: '',
	latitude: 48140232, longitude: 11558335,
}
const VIENNA_RECORD: OebbStationRecord = {
	searchNumber: 1190100, eva: 8103000, name: '', meta: 'Wien',
	latitude: 48208548, longitude: 16372132,
}
const CONTEXT: OebbExactFareContext = {
	request: REQUEST,
	origin: MUNICH_RECORD,
	destination: VIENNA_RECORD,
	leg: {
		origin: MUNICH_RECORD,
		destination: VIENNA_RECORD,
		departure: '2026-10-13T13:13:00+02:00',
		arrival: '2026-10-13T17:40:00+02:00',
		trainCategory: 'RJX', trainNumber: '67',
	},
}

const RAW_FARE = {
	connectionId: 'a'.repeat(64),
	fareId: 'b'.repeat(32),
	fareName: 'Sparschiene',
	flexibility: 'NON-FLEX',
	total: { amount: 26.9, currency: 'EUR' },
	optionalSeatPriceEur: 3,
	reservationOnly: {
		offerId: 'd'.repeat(32), travelClass: 'second', amountEur: 3,
	},
	legs: [{
		originEva: 8000261, destinationEva: 8103000,
		departure: '2026-10-13T13:13:00.000', arrival: '2026-10-13T17:40:00.000',
		trainCategory: 'RJX', trainNumber: '67',
	}],
}

const bytes = (value: number) => (_length: number): Uint8Array => new Uint8Array(_length).fill(value)

interface FakeClient extends SellerCheckoutBrowserClient {
	emitLoaded (): void
	emitUrl (url: string): void
	emitMessage (detail: Record<string, unknown>): void
}

const fakeClient = (): FakeClient => {
	const listeners = new Map<string, Array<(event: never) => void>>()
	const add = (event: string, listener: (value: never) => void): Promise<PluginListenerHandle> => {
		listeners.set(event, [...(listeners.get(event) ?? []), listener])
		return Promise.resolve({ remove: vi.fn(async () => undefined) })
	}
	return {
		openWebView: vi.fn(async () => ({ id: 'oebb-webview' })),
		executeScript: vi.fn(async () => undefined),
		show: vi.fn(async () => undefined),
		close: vi.fn(async () => undefined),
		addListener: add as FakeClient['addListener'],
		emitLoaded: () => (listeners.get('browserPageLoaded') ?? []).forEach(listener =>
			listener({ id: 'oebb-webview' } as never)),
		emitUrl: url => (listeners.get('urlChangeEvent') ?? []).forEach(listener =>
			listener({ id: 'oebb-webview', url } as never)),
		emitMessage: detail => (listeners.get('messageFromWebview') ?? []).forEach(listener =>
			listener({ id: 'oebb-webview', detail } as never)),
	}
}

const handoff = (): OebbCheckoutHandoff => ({
	kind: 'ticket',
	originId: '8000261',
	destinationId: '1190100',
	isoDay: '2026-10-13',
	origin: MUNICH_RECORD,
	destination: VIENNA_RECORD,
	leg: RAW_FARE.legs[0],
	fareId: RAW_FARE.fareId,
	fareName: 'Sparschiene',
	flexibility: 'NON-FLEX',
	amountEur: 26.9,
	optionalSeatPriceEur: 3,
})

const AUSTRIA_RESERVATION: ReservationRequest = {
	firstClass: false,
	seats: 1,
	train: {
		line: 'RJX 765', product: 'EC_IC', category: 'RJX', number: '765',
		from: 'Wien Hbf', to: 'Salzburg Hbf', fromExtId: '8103000', toExtId: '8100002',
		fromUic: null, toUic: null,
		departure: '2026-10-13T13:28:00+02:00', arrival: '2026-10-13T15:53:00+02:00',
		fromPlatform: null, toPlatform: null, fromPlatformActual: null, toPlatformActual: null,
		departureRealtime: null, arrivalRealtime: null, samePlatformAfter: false,
		direction: null, amenities: [], occupancy: null, cancelled: false,
	},
}

const VIENNA_AUSTRIA: OebbStationRecord = {
	searchNumber: 1190100, eva: 8103000, name: '', meta: 'Wien',
	latitude: 48208548, longitude: 16372132,
}
const SALZBURG_AUSTRIA: OebbStationRecord = {
	searchNumber: 8100002, eva: 8100002, name: 'Salzburg Hbf', meta: '',
	latitude: 47812933, longitude: 13045694,
}
const AUSTRIA_CONTEXT: OebbExactFareContext = {
	request: {
		origin: { identifiers: ['eva:8103000', 'oebb:1190100'], displayName: 'Wien Hbf' },
		destination: { identifiers: ['eva:8100002', 'oebb:8100002'], displayName: 'Salzburg Hbf' },
		isoDay: '2026-10-13', travelClass: 'second',
		travellers: [{ type: 'ERWACHSENER', age: 31, bahncard: null, deutschlandTicket: false }],
		bikeCarriage: false,
		itinerary: { legs: [{
			mode: 'rail',
			origin: { identifiers: ['eva:8103000', 'oebb:1190100'] },
			destination: { identifiers: ['eva:8100002', 'oebb:8100002'] },
			departure: '2026-10-13T13:28:00+02:00', arrival: '2026-10-13T15:53:00+02:00',
			trainCategory: 'RJX', trainNumber: '765',
		}] },
	},
	origin: VIENNA_AUSTRIA,
	destination: SALZBURG_AUSTRIA,
	leg: {
		origin: VIENNA_AUSTRIA, destination: SALZBURG_AUSTRIA,
		departure: '2026-10-13T13:28:00+02:00', arrival: '2026-10-13T15:53:00+02:00',
		trainCategory: 'RJX', trainNumber: '765',
	},
}

describe('OEBB hidden quote and exact checkout', () => {
	it('quotes in an isolated official page and retains only a one-use exact handoff', async () => {
		const client = fakeClient()
		const store = createOebbCheckoutHandoffStore({ randomBytes: bytes(1) })
		const resolver = createOebbWebViewQuoteResolver({
			client, store, randomBytes: bytes(2), timeoutMs: 1_000,
		})
		const pending = resolver(CONTEXT)
		await vi.waitFor(() => expect(client.openWebView).toHaveBeenCalled())
		expect(client.openWebView).toHaveBeenCalledWith({
			url: 'https://shop.oebbtickets.at/en/ticket',
			hidden: true,
			persistWebViewData: false,
			openBlankTargetInWebView: true,
		})

		client.emitLoaded()
		await vi.waitFor(() => expect(client.executeScript).toHaveBeenCalled())
		const script = vi.mocked(client.executeScript).mock.calls[0]?.[0].code ?? ''
		expect(() => new Function(script)).not.toThrow()
		expect(script).toContain('/api/domain/v1/anonymousToken')
		expect(script).toContain('/api/domain/v1/initUserData')
		expect(script).toContain('/api/offer/v2/travelActions')
		expect(script).toContain('/api/hafas/v4/timetable')
		expect(script).toContain('/api/offer/v1/prices')
		expect(script).toContain('/api/offer/v6/offers')
		expect(script).not.toMatch(/shoppingCart|\/api\/order|\/api\/payment/i)

		client.emitMessage({
			kind: 'bahnsparer-oebb-quote-ready',
			providerId: 'oebb',
			requestId: '02'.repeat(16),
			fares: [RAW_FARE],
		})
		const result = await pending
		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.fares[0]).toMatchObject({
			fareName: 'Sparschiene', total: { amount: 26.9, currency: 'EUR' },
			terms: {
				trainBinding: 'bound', validity: { kind: 'itinerary' },
				refund: 'not-permitted', exchange: 'not-permitted',
				seatReservation: 'not-included',
			},
			booking: { precision: 'fare', automation: 'same-origin-webview' },
		})
		const state = parseAutomatedSellerCheckoutLink(result.fares[0]?.booking.href ?? '')
		expect(state).toMatchObject({
			providerId: 'oebb', originId: '8000261', destinationId: '1190100',
			fareId: 'b'.repeat(32), handoffToken: '01'.repeat(32),
		})
		expect(client.close).toHaveBeenCalledWith({ id: 'oebb-webview' })
	})

	it('rejects an untrusted redirect and never accepts another request correlation id', async () => {
		const client = fakeClient()
		const store = createOebbCheckoutHandoffStore({ randomBytes: bytes(3) })
		const resolver = createOebbWebViewQuoteResolver({
			client, store, randomBytes: bytes(4), timeoutMs: 1_000,
		})
		const pending = resolver(CONTEXT)
		await vi.waitFor(() => expect(client.openWebView).toHaveBeenCalled())
		client.emitMessage({
			kind: 'bahnsparer-oebb-quote-ready', providerId: 'oebb',
			requestId: 'wrong', fares: [RAW_FARE],
		})
		expect(client.close).not.toHaveBeenCalled()
		client.emitUrl('https://attacker.invalid/checkout')
		await expect(pending).resolves.toMatchObject({
			kind: 'failure', failure: { code: 'blocked', retryable: false },
		})
	})

	it('maps a trusted local Cloudflare failure without manufacturing no-offer evidence', async () => {
		const client = fakeClient()
		const store = createOebbCheckoutHandoffStore({ randomBytes: bytes(5) })
		const pending = createOebbWebViewQuoteResolver({
			client, store, randomBytes: bytes(6), timeoutMs: 1_000,
		})(CONTEXT)
		await vi.waitFor(() => expect(client.openWebView).toHaveBeenCalled())
		client.emitMessage({
			kind: 'bahnsparer-oebb-quote-error', providerId: 'oebb',
			requestId: '06'.repeat(16), code: 'challenge',
		})
		await expect(pending).resolves.toMatchObject({
			kind: 'failure', failure: { code: 'challenge', retryable: false },
		})
	})

	it('reruns fare proof, selects route and fare automatically, then stops before passenger or order', () => {
		const store = createOebbCheckoutHandoffStore({ randomBytes: bytes(7) })
		const token = store.put(handoff())
		const href = token && `bahnsparer-seller://open?state=${encodeURIComponent(JSON.stringify({
			version: 1,
			providerId: 'oebb', originId: '8000261', destinationId: '1190100',
			isoDay: '2026-10-13', travelClass: 'second', fareId: 'b'.repeat(32),
			fareName: 'Sparschiene', handoffToken: token,
			legs: [{
				originId: '8000261', destinationId: '1190100',
				departure: '2026-10-13T13:13:00+02:00', arrival: '2026-10-13T17:40:00+02:00',
				trainCategory: 'RJX', trainNumber: '67',
			}],
		}))}`
		const state = parseAutomatedSellerCheckoutLink(href ?? '')
		if (!state) throw new Error('checkout state missing')
		const flow = createOebbSellerCheckoutFlow(store)
		const entry = flow.scriptFor('https://shop.oebbtickets.at/en/ticket', state) ?? ''
		const timetable = flow.scriptFor(
			'https://shop.oebbtickets.at/en/ticket/timetable', state,
		) ?? ''
		const offer = flow.scriptFor('https://shop.oebbtickets.at/en/ticket/offer', state) ?? ''

		for (const script of [entry, timetable, offer]) {
			expect(() => new Function(script)).not.toThrow()
		}
		expect(flow.persistWebViewData).toBe(false)
		expect(entry).toContain('/api/offer/v6/offers')
		expect(entry).toContain('data-unique-id="test_')
		expect(entry).toContain("find[0].click()")
		expect(timetable).toContain("buttons[0].click()")
		expect(offer).toContain("pick this service")
		expect(offer).toContain("buttons[0].click()")
		expect(offer).toContain("kind:'bahnsparer-seller-ready'")
		expect(offer).not.toMatch(/continueButtons\[0\]\.click|shoppingCart|\/api\/order|\/api\/payment/i)
		expect(flow.isReadyUrl('https://shop.oebbtickets.at/en/ticket/offer', state)).toBe(true)
		expect(flow.isReadyUrl('https://shop.oebbtickets.at/en/ticket/timetable', state)).toBe(false)
	})

	it('allows only the official three-stage route and destroys claimed state', () => {
		const store = createOebbCheckoutHandoffStore({ randomBytes: bytes(8) })
		const token = store.put(handoff())
		if (!token) throw new Error('token missing')
		const state = {
			version: 1 as const,
			providerId: 'oebb', originId: '8000261', destinationId: '1190100',
			isoDay: '2026-10-13', travelClass: 'second' as const,
			fareId: 'b'.repeat(32), fareName: 'Sparschiene', handoffToken: token,
			legs: [{
				originId: '8000261', destinationId: '1190100',
				departure: '2026-10-13T13:13:00+02:00', arrival: '2026-10-13T17:40:00+02:00',
				trainCategory: 'RJX', trainNumber: '67',
			}],
		}
		const flow = createOebbSellerCheckoutFlow(store)
		expect(flow.allowsUrl('https://shop.oebbtickets.at/en/ticket', state)).toBe(true)
		expect(flow.allowsUrl('https://shop.oebbtickets.at/en/ticket/timetable', state)).toBe(true)
		expect(flow.allowsUrl('https://shop.oebbtickets.at/en/ticket/offer', state)).toBe(true)
		expect(flow.allowsUrl('http://shop.oebbtickets.at/en/ticket', state)).toBe(false)
		expect(flow.allowsUrl('https://evil.shop.oebbtickets.at/en/ticket', state)).toBe(false)
		expect(flow.allowsUrl('https://shop.oebbtickets.at/en/ticket/offer?next=evil', state)).toBe(false)
		expect(flow.scriptFor('https://shop.oebbtickets.at/en/ticket', state)).toContain('anonymousToken')
		flow.finish?.(state, 'failed')
		expect(flow.scriptFor('https://shop.oebbtickets.at/en/ticket', state))
			.toContain('bahnsparer-seller-error')
	})

	it('opens an Austrian seat quote at the exact reservation preference dialog', async () => {
		const store = createOebbCheckoutHandoffStore({ randomBytes: bytes(10) })
		const booking = await createOebbReservationBookingResolver(store)({
			request: AUSTRIA_RESERVATION,
			fareContext: AUSTRIA_CONTEXT,
			evidence: { offerId: 'd'.repeat(32), travelClass: 'second', amountEur: 3 },
		})
		const state = parseAutomatedSellerCheckoutLink(booking?.url ?? '')
		if (!state) throw new Error('reservation state missing')
		const flow = createOebbSellerCheckoutFlow(store)
		const entryUrl = 'https://shop.oebbtickets.at/en/ticket'
		const timetableUrl = 'https://shop.oebbtickets.at/en/ticket/timetable'
		const offerUrl = 'https://shop.oebbtickets.at/en/ticket/offer'
		const reservationUrl = 'https://shop.oebbtickets.at/en/ticket/offer/reservation'
		const entry = flow.scriptFor(entryUrl, state) ?? ''
		const timetable = flow.scriptFor(timetableUrl, state) ?? ''
		const offer = flow.scriptFor(offerUrl, state) ?? ''
		const reservation = flow.scriptFor(reservationUrl, state) ?? ''

		for (const script of [entry, timetable, offer, reservation]) {
			expect(() => new Function(script)).not.toThrow()
		}
		expect(state).toMatchObject({
			providerId: 'oebb', originId: '1190100', destinationId: '8100002',
			fareId: 'd'.repeat(32), fareName: 'Seat reservation',
		})
		expect(entry).toContain("expected.kind==='reservation'")
		expect(timetable).toContain("buttons[0].click()")
		expect(offer).toContain('seat reservation only')
		expect(offer).toContain("continueButtons[0].click()")
		expect(reservation).toContain('make your reservation')
		expect(reservation).toContain("kind:'bahnsparer-seller-ready'")
		expect(reservation).not.toContain("continueButtons[0].click()")
		expect(flow.allowsUrl(reservationUrl, state)).toBe(true)
		expect(flow.isReadyUrl(reservationUrl, state)).toBe(true)
		expect(flow.isReadyUrl(offerUrl, state)).toBe(false)
	})

	it('expires and evicts exact fare handoffs at the configured bounds', () => {
		let now = 1_000
		let seed = 9
		const store = createOebbCheckoutHandoffStore({
			now: () => now,
			ttlMs: 1_000,
			maxEntries: 1,
			randomBytes: length => new Uint8Array(length).fill(seed++),
		})
		const first = store.put(handoff())
		const second = store.put({ ...handoff(), fareId: 'c'.repeat(32), fareName: 'Another fare' })
		expect(store.take(first ?? '')).toBeNull()
		now = 2_001
		expect(store.take(second ?? '')).toBeNull()
	})
})
