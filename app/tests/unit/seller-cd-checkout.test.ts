import { Script } from 'node:vm'
import type { PluginListenerHandle } from '@capacitor/core'
import { describe, expect, it, vi } from 'vitest'
import {
	cdCartCounterIsEmpty, createCdAutomatedBookingResolver, createCdSellerCheckoutFlow,
	createCdSellerCheckoutStore, createCdWebFareEvidenceResolver,
	type CdSellerCheckoutHandoff,
} from '../../src/lib/seller-cd-checkout.js'
import { parseAutomatedSellerCheckoutLink } from '../../src/lib/seller-checkout-link.js'
import type { SellerCheckoutBrowserClient } from '../../src/lib/seller-checkout-runtime.js'
import type {
	CdExactBookingContext, CdFareEvidence, CdFareEvidenceContext, CdSellerRoute,
} from '../../src/lib/seller-cd-types.js'
import type { SellerQuoteRequest } from '../../src/lib/seller-quotes.js'

const ENTRY_URL = 'https://www.cd.cz/en/spojeni-a-jizdenka/'
const GUID = 'f53f6593-403c-4fe8-ae18-032eabea59ba'
const TRANSITION_URL = `${ENTRY_URL}${GUID}`
const LIST_URL = `${ENTRY_URL}spojeni-tam/${GUID}`
const FARE_URL = `${ENTRY_URL}volba-ceny/${GUID}`
const JOURNEY_URL = `${ENTRY_URL}cesta/${GUID}`
const FARE_ID = 'cd-1-1-0'

describe('CD empty cart counter', () => {
	it('accepts only exact zero-item and zero-CZK forms', () => {
		for (const value of [
			'0', '0 items 0 CZK', `0\u00a0items\u202f0 CZK`, '0 0 items 0 CZK',
			'0,0 items 0 CZK', '0,00 items 0 CZK', '0.00 items 0 CZK',
		]) expect(cdCartCounterIsEmpty(value), value).toBe(true)
		for (const value of [
			'1 items 0 CZK', '0 items 1 CZK', '0 items', '0 CZK', 'empty', '0 items 0 EUR',
		]) expect(cdCartCounterIsEmpty(value), value).toBe(false)
	})
})

const BERLIN = {
	identifiers: ['eva:8011160', 'db:8011160', 'cd:8098160'],
	displayName: 'Berlin Hbf',
}
const PRAGUE = {
	identifiers: ['eva:5400014', 'db:5400014', 'cd:5457076'],
	displayName: 'Praha hl.n.',
}
const REQUEST: SellerQuoteRequest = {
	origin: BERLIN,
	destination: PRAGUE,
	isoDay: '2026-10-15',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: { legs: [{
		mode: 'rail', origin: BERLIN, destination: PRAGUE,
		departure: '2026-10-15T19:28:00+02:00', arrival: '2026-10-15T23:31:00+02:00',
		trainCategory: 'rj', trainNumber: '179',
	}] },
}
const ROUTE: CdSellerRoute = {
	origin: {
		searchListId: 100003, searchName: 'Berlin Hbf', webSearchName: 'Berlin Hbf; Germany',
		stationKeys: [8098160], stationNames: ['Berlin Hbf (tief)'], identity: BERLIN,
	},
	destination: {
		searchListId: 100003, searchName: 'Praha hl.n.', webSearchName: 'Praha hl.n.',
		stationKeys: [5457076], stationNames: ['Praha hl.n.'], identity: PRAGUE,
	},
	stations: [],
}
const CONTEXT: CdFareEvidenceContext = {
	request: REQUEST,
	route: ROUTE,
	sessionId: 'mobile-session',
	handle: 95535774,
	connectionId: 174113259,
	connectionFlags: 1,
	priceFlags: 1,
	priceHellers: 42000,
	itinerary: {
		legs: [{
			mode: 'rail', origin: BERLIN, destination: PRAGUE,
			departure: '2026-10-15T17:28:00.000Z', arrival: '2026-10-15T21:31:00.000Z',
			trainCategory: 'rj', trainNumber: '179',
		}],
	},
	rawConnection: { iID: 174113259 },
	rawPrice: { iPrice: 42000 },
}
const FARE: CdFareEvidence = {
	fareId: FARE_ID,
	fareName: 'First Minute Europe',
	terms: {
		trainBinding: 'bound', validity: { kind: 'period', days: 2 },
		refund: 'permitted-with-fee', exchange: 'not-permitted',
		seatReservation: 'included', localTransit: 'not-included',
	},
	requiredFees: 'none',
	requiredAddOns: 'none',
	operators: [
		{ id: 'db-fernverkehr', name: 'DB Fernverkehr' },
		{ id: 'cd', name: '\u010cesk\u00e9 dr\u00e1hy' },
	],
}
const EXACT_CONTEXT: CdExactBookingContext = { ...CONTEXT, fare: FARE }

const WEB_LEG = {
	originId: '8098160', destinationId: '5457076',
	originKey: 8098160, destinationKey: 5457076,
	originNames: ['Berlin Hbf (tief)'], destinationNames: ['Praha hl.n.'],
	departure: '2026-10-15T19:28:00+02:00', arrival: '2026-10-15T23:31:00+02:00',
	departureDate: '15.10.2026', arrivalDate: '15.10.2026',
	departureTime: '19:28', arrivalTime: '23:31',
	trainCategory: 'rj', trainNumber: '179',
}

const FARE_PROOF = {
	fareId: FARE_ID,
	fareName: 'First Minute Europe',
	priceHellers: 42000,
	validityDays: 2,
	trainBinding: 'bound',
	refund: 'permitted-with-fee',
	exchange: 'not-permitted',
	localTransit: 'not-included',
}
const SELECTION_PROOF = {
	fareId: null,
	fareName: 'First Minute Europe',
	priceHellers: 42000,
	seatReservation: 'included',
	operatorNames: [
		'DSB Danish State Railways', 'Deutsche Bahn AG', '\u010cesk\u00e9 dr\u00e1hy, a.s.',
	],
	legs: [WEB_LEG],
}

interface FakeClient extends SellerCheckoutBrowserClient {
	emitLoaded (url?: string): void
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
		openWebView: vi.fn(async () => ({ id: 'cd-webview' })),
		executeScript: vi.fn(async () => undefined),
		show: vi.fn(async () => undefined),
		close: vi.fn(async () => undefined),
		addListener: add as FakeClient['addListener'],
		emitLoaded: url => (listeners.get('browserPageLoaded') ?? []).forEach(listener =>
			listener({ id: 'cd-webview', url } as never)),
		emitUrl: url => (listeners.get('urlChangeEvent') ?? []).forEach(listener =>
			listener({ id: 'cd-webview', url } as never)),
		emitMessage: detail => (listeners.get('messageFromWebview') ?? []).forEach(listener =>
			listener({ id: 'cd-webview', detail } as never)),
	}
}

const bytes = (value: number) => (length: number): Uint8Array => new Uint8Array(length).fill(value)

const handoff = (): CdSellerCheckoutHandoff => ({
	originId: '8098160', destinationId: '5457076',
	originSearchListId: 100003, destinationSearchListId: 100003,
	originSearchName: 'Berlin Hbf; Germany', destinationSearchName: 'Praha hl.n.',
	isoDay: '2026-10-15', departureDate: '15.10.2026', departureTime: '19:28',
	priceHellers: 42000, legs: [WEB_LEG], fare: FARE,
})

describe('CD full-ticket web fare proof', () => {
	it('accepts the measured CD and OEBB onward segment without requiring DB to operate it', async () => {
		const client = fakeClient()
		const pending = createCdWebFareEvidenceResolver({ client, timeoutMs: 2_000, randomBytes: bytes(6) })(CONTEXT)
		await vi.waitFor(() => expect(client.openWebView).toHaveBeenCalled())
		client.emitMessage({ kind: 'bahnsparer-cd-fare-proof', providerId: 'cd', requestId: '06'.repeat(16), proof: FARE_PROOF })
		client.emitMessage({
			kind: 'bahnsparer-cd-selection-ready', providerId: 'cd', requestId: '06'.repeat(16),
			proof: { ...SELECTION_PROOF, operatorNames: ['\u010cesk\u00e9 dr\u00e1hy, a.s.', '\u00d6BB Personenverkehr'] },
		})
		const fare = await pending
		expect(fare?.operators).toEqual([
			{ id: 'cd', name: '\u010cesk\u00e9 dr\u00e1hy' }, { id: 'oebb', name: '\u00d6BB Personenverkehr' },
		])
		expect(fare).not.toBeNull()
		const booking = await createCdAutomatedBookingResolver(createCdSellerCheckoutStore())({ ...CONTEXT, fare: fare! })
		expect(booking?.precision).toBe('fare')
	})

	it('reconstructs the exact official session and returns only complete final evidence', async () => {
		const client = fakeClient()
		const onDiagnostic = vi.fn()
		const resolver = createCdWebFareEvidenceResolver({
			client, timeoutMs: 2_000, randomBytes: bytes(2), onDiagnostic,
		})
		const pending = resolver(CONTEXT)
		await vi.waitFor(() => expect(client.openWebView).toHaveBeenCalled())
		expect(client.openWebView).toHaveBeenCalledWith({
			url: ENTRY_URL, hidden: true, persistWebViewData: true, openBlankTargetInWebView: true,
		})

		client.emitLoaded(ENTRY_URL)
		await vi.waitFor(() => expect(client.executeScript).toHaveBeenCalledTimes(1))
		client.emitUrl(TRANSITION_URL)
		client.emitLoaded(TRANSITION_URL)
		await new Promise(resolve => setTimeout(resolve, 10))
		expect(client.executeScript).toHaveBeenCalledTimes(1)
		client.emitUrl(LIST_URL)
		client.emitLoaded(LIST_URL)
		await vi.waitFor(() => expect(client.executeScript).toHaveBeenCalledTimes(2))
		client.emitUrl(FARE_URL)
		client.emitLoaded(FARE_URL)
		await vi.waitFor(() => expect(client.executeScript).toHaveBeenCalledTimes(3))
		client.emitMessage({
			kind: 'bahnsparer-cd-fare-proof', providerId: 'cd', requestId: '02'.repeat(16),
			proof: FARE_PROOF,
		})
		client.emitUrl(JOURNEY_URL)
		client.emitLoaded(JOURNEY_URL)
		await vi.waitFor(() => expect(client.executeScript).toHaveBeenCalledTimes(4))
		client.emitMessage({
			kind: 'bahnsparer-cd-selection-ready', providerId: 'cd', requestId: '02'.repeat(16),
			proof: SELECTION_PROOF,
		})

		await expect(pending).resolves.toEqual(FARE)
		expect(onDiagnostic.mock.calls.map(([diagnostic]) => diagnostic.phase)).toEqual([
			'input-accepted', 'listeners-ready', 'browser-opening', 'browser-opened', 'success',
		])
		expect(client.close).toHaveBeenCalledWith({ id: 'cd-webview' })
		for (const [index, [{ code }]] of vi.mocked(client.executeScript).mock.calls.entries()) {
			expect(() => new Script(code, { filename: `quote-${index}.js` }), `quote stage ${index}`).not.toThrow()
		}
		const fareScript = vi.mocked(client.executeScript).mock.calls[2]?.[0].code ?? ''
		expect(fareScript).toContain("selected.fareName==='International'")
		expect(fareScript).toContain("interruption&&freeReturnAndExchange?'unbound':null")
		expect(fareScript).toContain('card.getClientRects().length===0')
		const journeyScript = vi.mocked(client.executeScript).mock.calls[3]?.[0].code ?? ''
		expect(journeyScript).toContain("expected.fare.trainBinding==='unbound'")
		expect(journeyScript).toContain('ticket.obligatoryTrains.length===0')
	})

	it('reports the exact safe input invariant before browser startup', async () => {
		const client = fakeClient()
		const onDiagnostic = vi.fn()
		const resolver = createCdWebFareEvidenceResolver({
			client, timeoutMs: 2_000, randomBytes: bytes(9), onDiagnostic,
		})

		await expect(resolver({ ...CONTEXT, priceHellers: 42000.5 })).resolves.toBeNull()

		expect(onDiagnostic).toHaveBeenCalledWith({ phase: 'input-rejected', reason: 'price' })
		expect(client.openWebView).not.toHaveBeenCalled()
	})

	it('accepts the current flexible International fare only with its exact known terms', async () => {
		const client = fakeClient()
		const resolver = createCdWebFareEvidenceResolver({
			client, timeoutMs: 2_000, randomBytes: bytes(8),
		})
		const pending = resolver(CONTEXT)
		await vi.waitFor(() => expect(client.openWebView).toHaveBeenCalled())
		client.emitMessage({
			kind: 'bahnsparer-cd-fare-proof', providerId: 'cd', requestId: '08'.repeat(16),
			proof: {
				fareId: 'cd-1-1-0', fareName: 'International', priceHellers: 42000,
				validityDays: 2, trainBinding: 'unbound', refund: 'permitted-free',
				exchange: 'permitted-free', localTransit: 'not-included',
			},
		})
		client.emitMessage({
			kind: 'bahnsparer-cd-selection-ready', providerId: 'cd', requestId: '08'.repeat(16),
			proof: { ...SELECTION_PROOF, fareName: 'International' },
		})

		await expect(pending).resolves.toMatchObject({
			fareId: 'cd-1-1-0',
			fareName: 'International',
			terms: {
				trainBinding: 'unbound', validity: { kind: 'period', days: 2 },
				refund: 'permitted-free', exchange: 'permitted-free',
			},
		})
	})

	it('fails closed on an untrusted redirect or mismatched final price', async () => {
		const redirected = fakeClient()
		const redirectPending = createCdWebFareEvidenceResolver({
			client: redirected, timeoutMs: 2_000, randomBytes: bytes(3),
		})(CONTEXT)
		await vi.waitFor(() => expect(redirected.openWebView).toHaveBeenCalled())
		redirected.emitUrl('https://evil.cd.cz/en/spojeni-a-jizdenka/')
		await expect(redirectPending).resolves.toBeNull()

		const mismatched = fakeClient()
		const mismatchPending = createCdWebFareEvidenceResolver({
			client: mismatched, timeoutMs: 2_000, randomBytes: bytes(4),
		})(CONTEXT)
		await vi.waitFor(() => expect(mismatched.openWebView).toHaveBeenCalled())
		mismatched.emitMessage({
			kind: 'bahnsparer-cd-fare-proof', providerId: 'cd', requestId: '04'.repeat(16),
			proof: { ...FARE_PROOF, priceHellers: 42100 },
		})
		await expect(mismatchPending).resolves.toBeNull()
	})
})

describe('CD full-ticket exact checkout', () => {
	it('keeps opaque one-use state and binds every public field to the quote', async () => {
		const store = createCdSellerCheckoutStore({ randomBytes: bytes(5) })
		const booking = await createCdAutomatedBookingResolver(store)(EXACT_CONTEXT)
		const state = parseAutomatedSellerCheckoutLink(booking?.href ?? '')
		expect(booking).toMatchObject({ precision: 'fare', automation: 'same-origin-webview' })
		expect(state).toMatchObject({
			providerId: 'cd', originId: '8098160', destinationId: '5457076',
			isoDay: '2026-10-15', fareId: FARE_ID, fareName: 'First Minute Europe',
			handoffToken: '05'.repeat(32),
			legs: [{ trainCategory: 'rj', trainNumber: '179' }],
		})
		expect(booking?.href).not.toContain('Berlin')
		expect(booking?.href).not.toContain('42000')
		expect(store.take(state?.handoffToken ?? '')).toEqual(handoff())
		expect(store.take(state?.handoffToken ?? '')).toBeNull()
	})

	it('selects route and fare automatically, then stops before the cart', async () => {
		const store = createCdSellerCheckoutStore({ randomBytes: bytes(6) })
		const booking = await createCdAutomatedBookingResolver(store)(EXACT_CONTEXT)
		const state = parseAutomatedSellerCheckoutLink(booking?.href ?? '')
		if (!state) throw new Error('CD checkout state missing')
		const flow = createCdSellerCheckoutFlow(store)
		const entry = flow.scriptFor(ENTRY_URL, state) ?? ''
		expect(flow.scriptFor(TRANSITION_URL, state)).toBeNull()
		const list = flow.scriptFor(LIST_URL, state) ?? ''
		const fare = flow.scriptFor(FARE_URL, state) ?? ''
		const journey = flow.scriptFor(JOURNEY_URL, state) ?? ''

		for (const [stage, script] of Object.entries({ entry, list, fare, journey })) {
			expect(() => new Script(script, { filename: `${stage}.js` }), stage).not.toThrow()
		}
		expect(entry).toContain(`fetch('${ENTRY_URL}'`)
		expect(entry).toContain('onlyDirectConnections:true')
		expect(entry).toContain("maxChanges:'0'")
		expect(list).toContain('buyButtonClick')
		expect(list).toContain('/GetConnListPrice/')
		expect(list).toContain('/StoreConnListPrice/')
		expect(list).toContain('buttons[0].click()')
		expect(fare).toContain('PriceSelectionDocumentConditions')
		expect(fare).toContain('selectAction')
		expect(fare).toContain('buttons[0].click()')
		expect(journey).toContain("kind:'bahnsparer-seller-ready'")
		expect(journey).toContain('if(actualPage!==expectedPage)return')
		expect(journey).toContain("error.message==='model-source'&&Date.now()<modelDeadline")
		expect(journey.indexOf("window.__bahnsparerCdSellerStage='journey'"))
			.toBeGreaterThan(journey.indexOf('emptyCartCounters.includes(value)'))
		expect(journey).toContain('emptyCartCounters.includes(value)')
		expect(journey).not.toMatch(/\.click\(|\.submit\(|requestSubmit/)
		expect([entry, list, fare, journey].join('\n')).not.toMatch(
			/fetch\([^\n]*(?:kosik|cart|basket|order|payment)|\.click\([^\n]*(?:kosik|cart|basket|payment)/i,
		)
		expect(flow.persistWebViewData).toBe(true)
		expect(flow.isReadyUrl(JOURNEY_URL, state)).toBe(true)
		expect(flow.isReadyUrl(FARE_URL, state)).toBe(false)
	})

	it('allows only exact HTTPS stages and rejects replay, expiry, or state tampering', async () => {
		let now = 1_000
		const store = createCdSellerCheckoutStore({ now: () => now, randomBytes: bytes(7), ttlMs: 1_000 })
		const booking = await createCdAutomatedBookingResolver(store)(EXACT_CONTEXT)
		const state = parseAutomatedSellerCheckoutLink(booking?.href ?? '')
		if (!state) throw new Error('CD checkout state missing')
		const flow = createCdSellerCheckoutFlow(store)
		for (const url of [ENTRY_URL, TRANSITION_URL, LIST_URL, FARE_URL, JOURNEY_URL]) {
			expect(flow.allowsUrl(url, state), url).toBe(true)
		}
		for (const url of [
			'http://www.cd.cz/en/spojeni-a-jizdenka/',
			'https://evil.www.cd.cz/en/spojeni-a-jizdenka/',
			`${ENTRY_URL}?next=https://evil.invalid`,
			`${JOURNEY_URL}/`,
			`${JOURNEY_URL}#payment`,
		]) expect(flow.allowsUrl(url, state), url).toBe(false)

		const tampered = { ...state, fareId: 'cd-1-1-1' }
		expect(flow.scriptFor(ENTRY_URL, tampered)).toContain('bahnsparer-seller-error')
		const replay = createCdSellerCheckoutFlow(store)
		expect(replay.scriptFor(ENTRY_URL, state)).toContain('bahnsparer-seller-error')
		flow.finish?.(state, 'failed')
		expect(flow.scriptFor(ENTRY_URL, state)).toContain('bahnsparer-seller-error')

		const expiredStore = createCdSellerCheckoutStore({ now: () => now, randomBytes: bytes(8), ttlMs: 1_000 })
		const expiredBooking = await createCdAutomatedBookingResolver(expiredStore)(EXACT_CONTEXT)
		const expiredState = parseAutomatedSellerCheckoutLink(expiredBooking?.href ?? '')
		if (!expiredState) throw new Error('CD expired state missing')
		now = 2_001
		expect(createCdSellerCheckoutFlow(expiredStore).scriptFor(ENTRY_URL, expiredState))
			.toContain('bahnsparer-seller-error')
	})

	it.each([
		['short TTL', { ttlMs: 999 }],
		['long TTL', { ttlMs: 15 * 60_000 + 1 }],
		['empty store', { maxEntries: 0 }],
		['oversized store', { maxEntries: 33 }],
	])('rejects invalid %s bounds', (_label, options) => {
		expect(() => createCdSellerCheckoutStore(options)).toThrow('bounds')
	})
})
