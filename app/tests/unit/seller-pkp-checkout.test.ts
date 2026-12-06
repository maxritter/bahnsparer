import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import {
	createPkpAutomatedBookingResolver, createPkpCheckoutHandoffStore, createPkpSellerCheckoutFlow,
} from '../../src/lib/seller-pkp-checkout.js'
import { parseAutomatedSellerCheckoutLink } from '../../src/lib/seller-checkout-link.js'
import type { PkpExactBookingContext } from '../../src/lib/seller-pkp.js'

const NOW = Date.parse('2026-08-24T16:45:00Z')

const context = (): PkpExactBookingContext => ({
	request: {
		origin: { identifiers: ['pkp:8011102'], displayName: 'Berlin Gesundbrunnen' },
		destination: { identifiers: ['pkp:242'], displayName: 'Warszawa Centralna' },
		isoDay: '2026-09-18',
		travelClass: 'second',
		travellers: [{ type: 'ERWACHSENER', age: 30, bahncard: null, deutschlandTicket: false }],
		bikeCarriage: false,
		itinerary: { legs: [{
			mode: 'rail',
			origin: { identifiers: ['pkp:8011102'], displayName: 'Berlin Gesundbrunnen' },
			destination: { identifiers: ['pkp:242'], displayName: 'Warszawa Centralna' },
			departure: '2026-09-18T07:44:00+02:00',
			arrival: '2026-09-18T13:00:00+02:00',
			trainCategory: 'EC',
			trainNumber: '43',
		}] },
	},
	entryUrl: 'https://ebilet.intercity.pl/polaczenia-miedzynarodowe?' +
		'dwyj=2026-09-18&swyj=8011102&sprzy=5100065&time=07%3A44&przy=0&sprzez=' +
		'&ticket100=1010&ticket50=&polbez=0',
	connectionKey: '2026-09-18 07:44:00_2026-09-18 13:00:00_2_43_8011102',
	proposalId: '5c316780-0d1a-477b-a458-bea06bb4f95b',
	proposalExpiresAt: NOW + 120_000,
	fareName: 'Super Promo International',
	total: { amount: 152.51, currency: 'PLN' },
	travelClass: 2,
	placeType: 1,
	segments: [{
		trainNumber: 43,
		trainCategory: 'EC',
		departureLocal: '2026-09-18 07:44:00',
		arrivalLocal: '2026-09-18 13:00:00',
		originUic: 8011102,
		destinationUic: 5100065,
	}],
})

const setup = async () => {
	const store = createPkpCheckoutHandoffStore({
		now: () => NOW,
		randomBytes: () => new Uint8Array(32).fill(6),
	})
	const booking = await createPkpAutomatedBookingResolver(store, () => NOW)(context())
	const state = parseAutomatedSellerCheckoutLink(booking?.href ?? '')
	return { store, booking, state }
}

describe('PKP exact checkout', () => {
	it('selects the exact connection and fare before PKP ticket generation', async () => {
		const { store, booking, state } = await setup()
		expect(booking).toMatchObject({ precision: 'fare', automation: 'same-origin-webview' })
		expect(state).toMatchObject({
			providerId: 'pkp',
			fareId: '5c316780-0d1a-477b-a458-bea06bb4f95b',
			fareName: 'Super Promo International',
		})

		const flow = createPkpSellerCheckoutFlow(store)
		const entry = flow.entryUrl(state!)
		const entryScript = flow.scriptFor(entry, state!) ?? ''
		expect(entryScript).toContain('2026-09-18 07:44:00_2026-09-18 13:00:00_2_43_8011102')
		expect(entryScript).toContain('SuperPromo-select-seat-type-1')
		expect(entryScript).toContain('button[data-testid="ConfirmButton"]')
		expect(entryScript).toContain("normalized(button.textContent)==='necessarycookiesonly'")
		expect(entryScript).toContain('button,[role="button"]')
		expect(entryScript).toContain('button.getClientRects().length===1')
		expect(entryScript).toContain("throw new Error('ambiguous-consent')")
		expect(entryScript).toContain('/server/private/')
		expect(entryScript).toContain('sprawdzCene')
		expect(entryScript).toContain('PKP checkout mutation blocked')
		expect(entryScript).toContain('full.length>12&&text.includes(full.slice(0,12))')
		expect(entryScript).not.toContain("metoda:'wygenerujBilet'")
		expect(() => Function(entryScript)).not.toThrow()

		const choice = entry.replace('/polaczenia-miedzynarodowe?', '/polaczenia-miedzynarodowe/wybormiejsc?')
		expect(flow.allowsUrl(choice, state!)).toBe(true)
		expect(flow.isReadyUrl(choice, state!)).toBe(true)
		const choiceScript = flow.scriptFor(choice, state!) ?? ''
		expect(choiceScript).toContain("marker.phase!=='confirmed'")
		expect(() => Function(choiceScript)).not.toThrow()
	})

	it('rejects route substitution and consumes the handoff once', async () => {
		const { store, state } = await setup()
		const flow = createPkpSellerCheckoutFlow(store)
		const entry = flow.entryUrl(state!)
		const changed = entry.replace('sprzy=5100065', 'sprzy=5100081')
		const changedChoice = changed.replace(
			'/polaczenia-miedzynarodowe?', '/polaczenia-miedzynarodowe/wybormiejsc?',
		)
		expect(flow.allowsUrl(changedChoice, state!)).toBe(false)

		flow.finish?.(state!, 'failed')
		expect(flow.scriptFor(entry, state!)).toContain('abgelaufen')
	})

	it('fails closed after the official proposal expiry', async () => {
		let now = NOW
		const store = createPkpCheckoutHandoffStore({
			now: () => now,
			randomBytes: () => new Uint8Array(32).fill(7),
		})
		const booking = await createPkpAutomatedBookingResolver(store, () => now)(context())
		const state = parseAutomatedSellerCheckoutLink(booking?.href ?? '')!
		now = NOW + 120_001
		const flow = createPkpSellerCheckoutFlow(store)
		expect(flow.scriptFor(context().entryUrl, state)).toContain('abgelaufen')
	})

	it('keeps token, expiry and handoff under one cap of 8 unopened proposals', async () => {
		const maps: Array<Map<unknown, unknown>> = []
		class TrackedMap<K, V> extends Map<K, V> {
			constructor (entries?: Iterable<readonly [K, V]> | null) {
				super(entries)
				maps.push(this as Map<unknown, unknown>)
			}
		}
		let seed = 0
		vi.stubGlobal('Map', TrackedMap)
		let store: ReturnType<typeof createPkpCheckoutHandoffStore>
		try {
			store = createPkpCheckoutHandoffStore({
				now: () => NOW,
				randomBytes: () => new Uint8Array(32).fill(seed += 1),
			})
		} finally {
			vi.unstubAllGlobals()
		}
		expect(maps).toHaveLength(2)
		const resolve = createPkpAutomatedBookingResolver(store, () => NOW)
		const tokens: string[] = []
		for (let index = 0; index < 12; index += 1) {
			const booking = await resolve(context())
			tokens.push(parseAutomatedSellerCheckoutLink(booking?.href ?? '')?.handoffToken ?? '')
		}
		expect(new Set(tokens).size).toBe(12)
		expect(maps.map(map => map.size)).toEqual(maps.map(() => 8))
		for (const token of tokens.slice(0, 4)) expect(store.take(token)).toBeNull()
		for (const token of tokens.slice(4)) expect(store.take(token)?.proposalId).toBe(context().proposalId)
		expect(maps.map(map => map.size)).toEqual(maps.map(() => 0))
	})

	it('purges every expired proposal on take so a clock rollback cannot revive it', async () => {
		const maps: Array<Map<unknown, unknown>> = []
		class TrackedMap<K, V> extends Map<K, V> {
			constructor (entries?: Iterable<readonly [K, V]> | null) {
				super(entries)
				maps.push(this as Map<unknown, unknown>)
			}
		}
		let now = NOW
		let seed = 0
		vi.stubGlobal('Map', TrackedMap)
		let store: ReturnType<typeof createPkpCheckoutHandoffStore>
		try {
			store = createPkpCheckoutHandoffStore({
				now: () => now,
				randomBytes: () => new Uint8Array(32).fill(seed += 1),
			})
		} finally {
			vi.unstubAllGlobals()
		}
		const resolve = createPkpAutomatedBookingResolver(store, () => now)
		const tokenFor = async (proposalExpiresAt: number): Promise<string> => {
			const booking = await resolve({ ...context(), proposalExpiresAt })
			return parseAutomatedSellerCheckoutLink(booking?.href ?? '')?.handoffToken ?? ''
		}
		const tokenA = await tokenFor(NOW + 60_000)
		const tokenB = await tokenFor(NOW + 120_000)
		expect(tokenA).not.toBe(tokenB)
		expect(maps.map(map => map.size)).toEqual(maps.map(() => 2))

		now = NOW + 60_000
		expect(store.take(tokenB)?.proposalExpiresAt).toBe(NOW + 120_000)
		expect(maps.map(map => map.size)).toEqual(maps.map(() => 0))

		now = NOW
		expect(store.take(tokenA)).toBeNull()
	})
})

/** Runs the confirmed-page script for one origin name on one page text; true when PKP is reported ready. */
const choicePageReady = async (originName: string, pageText: string): Promise<boolean> => {
	const store = createPkpCheckoutHandoffStore({ now: () => NOW, randomBytes: () => new Uint8Array(32).fill(6) })
	const base = context()
	const origin = { ...base.request.origin, displayName: originName }
	const legs = base.request.itinerary.legs.map(leg => ({ ...leg, origin }))
	const booking = await createPkpAutomatedBookingResolver(store, () => NOW)({
		...base,
		request: { ...base.request, origin, itinerary: { legs } },
	})
	const state = parseAutomatedSellerCheckoutLink(booking?.href ?? '')
	const flow = createPkpSellerCheckoutFlow(store)
	const choice = flow.entryUrl(state!).replace('/polaczenia-miedzynarodowe?', '/polaczenia-miedzynarodowe/wybormiejsc?')
	const script = flow.scriptFor(choice, state!) ?? ''
	const messages: Array<{ detail?: { kind?: string } }> = []
	const window = {
		fetch: () => Promise.resolve(),
		mobileApp: { postMessage: (message: { detail?: { kind?: string } }) => messages.push(message) },
		__bahnsparerPkpExact: {
			token: /"token":"([^"]+)"/.exec(script)?.[1],
			proposalId: /"proposalId":"([^"]+)"/.exec(script)?.[1],
			phase: 'confirmed',
		},
	}
	runInNewContext(script, {
		window,
		document: { body: { textContent: pageText } },
		XMLHttpRequest: class {},
		Date: { now: () => NOW },
		setTimeout: () => 0,
		location: { href: choice },
		URL,
	})
	return messages.some(message => message.detail?.kind === 'bahnsparer-seller-ready')
}

describe('PKP confirmed-page route check', () => {
	it('accepts PKP spelling out Hbf as Hauptbahnhof', async () => {
		await expect(choicePageReady('Berlin Hbf',
			'Berlin Hauptbahnhof 07:44 Warszawa Centralna 13:00 EC 43')).resolves.toBe(true)
	})

	it('still matches a station PKP writes as DB does', async () => {
		await expect(choicePageReady('Berlin Gesundbrunnen',
			'Berlin Gesundbrunnen 07:44 Warszawa Centralna 13:00 EC 43')).resolves.toBe(true)
	})

	it('refuses a page that names another origin', async () => {
		await expect(choicePageReady('Berlin Hbf',
			'Berlin Ostbahnhof 07:44 Warszawa Centralna 13:00 EC 43')).resolves.toBe(false)
	})
})
