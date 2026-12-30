import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	CD_RESERVATION_CHECKOUT_ID, createCdReservationBookingResolver,
	createCdReservationCheckoutFlow, createCdReservationCheckoutStore,
} from '../../src/lib/cd-reservation-checkout.js'
import {
	parseAutomatedSellerCheckoutLink, type AutomatedSellerCheckoutState,
} from '../../src/lib/seller-checkout-link.js'
import type { ReservationRequest } from '../../src/lib/reservation-providers.js'
import { makeLeg } from '../support/factories.js'

const ENTRY_URL = 'https://www.cd.cz/en/spojeni-a-jizdenka/'
const READY_URL =
	'https://www.cd.cz/en/spojeni-a-jizdenka/cesta/772e9880-61bf-4487-9d76-7fff0a3ea66a'
const INTERNAL_LIST_URL =
	'https://www.cd.cz/en/spojeni-a-jizdenka/spojeni-tam/772e9880-61bf-4487-9d76-7fff0a3ea66a'
const INTERNAL_SELECT_URL = 'https://www.cd.cz/en/spojeni-a-jizdenka/selectconnection/'

const request = (): ReservationRequest => ({
	train: makeLeg({
		line: 'ICE 1131',
		number: '1131',
		from: 'Berlin Hbf',
		to: 'Frankfurt(Main)Hbf',
		fromExtId: '8098160',
		toExtId: '8000105',
		departure: '2026-09-02T08:00:00+02:00',
		arrival: '2026-09-02T11:56:00+02:00',
	}),
	firstClass: false,
	seats: 1,
})

const randomBytes = (value: number): (() => Uint8Array) =>
	() => new Uint8Array(32).fill(value)

const prepare = async ({
	seed = 1,
	now,
	reservationRequest = request(),
	expectedPriceCzk = 74,
}: {
	seed?: number
	now?: () => number
	reservationRequest?: ReservationRequest
	expectedPriceCzk?: number
} = {}) => {
	const store = createCdReservationCheckoutStore({ randomBytes: randomBytes(seed), now })
	const booking = await createCdReservationBookingResolver(store)({
		request: reservationRequest,
		expectedPriceCzk,
	})
	const state = parseAutomatedSellerCheckoutLink(booking?.url ?? '')
	if (!booking || !state) throw new Error('CD checkout fixture could not be prepared')
	return { booking, flow: createCdReservationCheckoutFlow(store), state, store }
}

afterEach(() => {
	vi.clearAllTimers()
	vi.useRealTimers()
	document.body.innerHTML = ''
	Reflect.deleteProperty(document.body, 'innerText')
	const checkoutWindow = window as Window & {
		__bahnsparerCdReservationReady?: boolean
		mobileApp?: { postMessage: (message: unknown) => void }
	}
	delete checkoutWindow.__bahnsparerCdReservationReady
	delete checkoutWindow.mobileApp
})

describe('CD reservation checkout handoff', () => {
	it('keeps private handoff data in bounded one-use memory and links exact public proof', async () => {
		const { booking, state, store } = await prepare({ seed: 1 })
		expect(booking).toEqual({
			url: expect.stringMatching(/^bahnsparer-seller:\/\/open\?state=/),
			precision: 'fare',
			automation: 'same-origin-webview',
		})
		expect(state).toEqual({
			version: 1,
			providerId: CD_RESERVATION_CHECKOUT_ID,
			originId: '8098160',
			destinationId: '8000105',
			isoDay: '2026-09-02',
			travelClass: 'second',
			fareId: 'seat-reservation',
			fareName: 'Seat reservation',
			handoffToken: '01'.repeat(32),
			legs: [{
				originId: '8098160',
				destinationId: '8000105',
				departure: '2026-09-02T08:00:00+02:00',
				arrival: '2026-09-02T11:56:00+02:00',
				trainCategory: 'ICE',
				trainNumber: '1131',
			}],
		})
		expect(booking.url).not.toContain('Berlin')
		expect(booking.url).not.toContain('Frankfurt')
		expect(booking.url).not.toContain('74')

		expect(store.take(state.handoffToken ?? '')).toMatchObject({
			originName: 'Berlin Hbf',
			destinationName: 'Frankfurt(Main)Hbf',
			expectedPriceCzk: 74,
		})
		expect(store.take(state.handoffToken ?? '')).toBeNull()
	})

	it('expires entries, evicts the oldest entry, and consumes every token once', () => {
		let now = 1_000
		let seed = 1
		const store = createCdReservationCheckoutStore({
			now: () => now,
			ttlMs: 1_000,
			maxEntries: 2,
			randomBytes: () => new Uint8Array(32).fill(seed++),
		})
		const handoff = {
			originId: '8098160', destinationId: '8000105',
			originName: 'Berlin Hbf', destinationName: 'Frankfurt(Main)Hbf',
			isoDay: '2026-09-02',
			departure: '2026-09-02T08:00:00+02:00',
			arrival: '2026-09-02T11:56:00+02:00',
			departureDate: '2.9.2026', arrivalDate: '2.9.2026',
			departureTime: '08:00', arrivalTime: '11:56',
			trainCategory: 'ICE', trainNumber: '1131', expectedPriceCzk: 74,
		}
		const first = store.put(handoff)
		const second = store.put({ ...handoff, trainNumber: '1132' })
		const third = store.put({ ...handoff, trainNumber: '1133' })
		expect(store.take(first ?? '')).toBeNull()
		expect(store.take(second ?? '')?.trainNumber).toBe('1132')
		expect(store.take(second ?? '')).toBeNull()
		now = 2_001
		expect(store.take(third ?? '')).toBeNull()
	})

	it.each([
		['short TTL', { ttlMs: 999 }],
		['long TTL', { ttlMs: 15 * 60_000 + 1 }],
		['empty store', { maxEntries: 0 }],
		['oversized store', { maxEntries: 33 }],
	])('rejects invalid %s bounds', (_label, options) => {
		expect(() => createCdReservationCheckoutStore(options)).toThrow('bounds')
	})

	it('fails closed when secure token generation throws, is malformed, or collides', () => {
		const throws = createCdReservationCheckoutStore({ randomBytes: () => { throw new Error('rng') } })
		const malformed = createCdReservationCheckoutStore({
			randomBytes: () => new Uint8Array(31),
		})
		const collides = createCdReservationCheckoutStore({ randomBytes: randomBytes(7) })
		const handoff = {
			originId: '8098160', destinationId: '8000105',
			originName: 'Berlin Hbf', destinationName: 'Frankfurt(Main)Hbf',
			isoDay: '2026-09-02',
			departure: '2026-09-02T08:00:00+02:00',
			arrival: '2026-09-02T11:56:00+02:00',
			departureDate: '2.9.2026', arrivalDate: '2.9.2026',
			departureTime: '08:00', arrivalTime: '11:56',
			trainCategory: 'ICE', trainNumber: '1131', expectedPriceCzk: 74,
		}
		expect(throws.put(handoff)).toBeNull()
		expect(malformed.put(handoff)).toBeNull()
		expect(collides.put(handoff)).toBe('07'.repeat(32))
		expect(collides.put(handoff)).toBeNull()
	})

	it.each([
		['multiple seats', (value: ReservationRequest) => ({ ...value, seats: 2 })],
		['unsupported train', (value: ReservationRequest) => ({
			...value, train: { ...value.train, category: 'RE' },
		})],
		['foreign station', (value: ReservationRequest) => ({
			...value, train: { ...value.train, toExtId: '8503000' },
		})],
		['invalid departure', (value: ReservationRequest) => ({
			...value, train: { ...value.train, departure: '2026-02-31T08:00:00' },
		})],
	])('does not create an automatic checkout for %s', async (_label, mutate) => {
		const store = createCdReservationCheckoutStore({ randomBytes: randomBytes(2) })
		await expect(createCdReservationBookingResolver(store)({
			request: mutate(request()), expectedPriceCzk: 74,
		})).resolves.toBeNull()
	})

	it('creates exact first-class and cross-border RJX/CZ checkout handoffs', async () => {
		const firstClass = await prepare({
			seed: 21,
			reservationRequest: { ...request(), firstClass: true },
			expectedPriceCzk: 75,
		})
		expect(firstClass.state.travelClass).toBe('first')
		const firstBootstrap = firstClass.flow.scriptFor(ENTRY_URL, firstClass.state) ?? ''
		expect(firstBootstrap).toContain('"firstClass":true')
		expect(firstBootstrap).toContain("serviceClass:expected.firstClass?'Class1':'Class2'")

		const rjx = await prepare({
			seed: 22,
			reservationRequest: {
				train: makeLeg({
					line: 'RJX 63', category: 'RJX', number: '63',
					from: 'M\u00fcnchen Hbf', to: 'Wien Hbf',
					fromExtId: '8000261', toExtId: '8103000',
					departure: '2027-01-14T09:28:00+01:00', arrival: '2027-01-14T13:32:00+01:00',
				}),
				firstClass: false,
				seats: 1,
			},
			expectedPriceCzk: 75,
		})
		const rjxBootstrap = rjx.flow.scriptFor(ENTRY_URL, rjx.state) ?? ''
		expect(rjxBootstrap).toContain('"destinationSearchName":"Wien Hbf; Austria"')
		expect(rjxBootstrap).toContain('"trainCategory":"RJX"')
	})

	it('accepts timezone-free DB wall time and makes the Berlin offset explicit in the handoff', async () => {
		const local = request()
		local.train.departure = '2026-09-02T08:00:00'
		local.train.arrival = '2026-09-02T11:56:00'
		const store = createCdReservationCheckoutStore({ randomBytes: randomBytes(11) })
		const booking = await createCdReservationBookingResolver(store)({
			request: local, expectedPriceCzk: 74,
		})
		const state = parseAutomatedSellerCheckoutLink(booking?.url ?? '')
		expect(state?.legs[0]).toMatchObject({
			departure: '2026-09-02T08:00:00+02:00',
			arrival: '2026-09-02T11:56:00+02:00',
		})
	})

	it.each([0, Number.NaN, 74.001])('rejects an unproven checkout price of %s CZK', async price => {
		const store = createCdReservationCheckoutStore({ randomBytes: randomBytes(2) })
		await expect(createCdReservationBookingResolver(store)({
			request: request(), expectedPriceCzk: price,
		})).resolves.toBeNull()
	})
})

describe('CD reservation checkout flow', () => {
	it('allows only the exact HTTPS entry and strictly shaped journey URL', async () => {
		const { flow, state } = await prepare({ seed: 3 })
		expect(flow.persistWebViewData).toBe(true)
		expect(flow.allowsUrl(ENTRY_URL, state)).toBe(true)
		expect(flow.allowsUrl(INTERNAL_LIST_URL, state)).toBe(true)
		expect(flow.allowsUrl(INTERNAL_SELECT_URL, state)).toBe(true)
		expect(flow.allowsUrl(READY_URL, state)).toBe(true)
		expect(flow.scriptFor(INTERNAL_LIST_URL, state)).toBeNull()
		expect(flow.scriptFor(INTERNAL_SELECT_URL, state)).toBeNull()

		for (const url of [
			'http://www.cd.cz/en/spojeni-a-jizdenka/',
			'https://evil.www.cd.cz/en/spojeni-a-jizdenka/',
			'https://user@www.cd.cz/en/spojeni-a-jizdenka/cesta/772e9880-61bf-4487-9d76-7fff0a3ea66a',
			`${ENTRY_URL}?next=https://attacker.invalid`,
			`${ENTRY_URL}#fragment`,
			`${READY_URL}/`,
			`${READY_URL}?step=payment`,
			'https://www.cd.cz/en/spojeni-a-jizdenka/cesta/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
			'https://www.cd.cz/en/spojeni-a-jizdenka/cesta/772e9880-61bf-4487-9d76-7fff0a3ea66g',
		]) expect(flow.allowsUrl(url, state), url).toBe(false)
	})

	it('builds syntactically valid trusted scripts for exact search, selection, and readiness', async () => {
		const { flow, state } = await prepare({ seed: 4 })
		const bootstrap = flow.scriptFor(ENTRY_URL, state) ?? ''
		const ready = flow.scriptFor(READY_URL, state) ?? ''
		expect(() => new Function(bootstrap)).not.toThrow()
		expect(() => new Function(ready)).not.toThrow()

		expect(bootstrap).toContain("expected.originSearchName||(expected.originName+'; Germany')")
		expect(bootstrap).toContain('onlyDirectConnections:true')
		expect(bootstrap).toContain("maxChanges:'0'")
		expect(bootstrap).toContain('trains.length===1')
		expect(bootstrap).toContain('matches.length!==1')
		expect(bootstrap).toContain("['model[isBuyOnlyReservation]','true']")
		expect(bootstrap).toContain(`location.assign('${ENTRY_URL}cesta/'+guid)`)
		expect(ready).toContain("expectedPrice='procure for '+expected.expectedPriceCzk+' czk'")
		expect(ready).toContain('cartButtons.every')
		expect(ready).toContain('priceActions.length>0&&cartSafe')
	})

	it('uses only read-only search and exact selection calls before revealing the provider', async () => {
		const { flow, state } = await prepare({ seed: 5 })
		const bootstrap = flow.scriptFor(ENTRY_URL, state) ?? ''
		const ready = flow.scriptFor(READY_URL, state) ?? ''
		const fetchTargets = Array.from(
			bootstrap.matchAll(/fetch\(('(?:[^'\\]|\\.)*'(?:\+guid)?)/g),
			match => match[1],
		)
		expect(fetchTargets).toEqual([
			`'${ENTRY_URL}'`,
			`'${ENTRY_URL}spojeni-tam/'+guid`,
			`'${ENTRY_URL}selectconnection/'`,
		])
		expect(fetchTargets.join('\n')).not.toMatch(/cart|basket|procure|purchase|payment|service.*price/i)
		expect(ready).not.toContain('fetch(')
		expect(ready).not.toMatch(/\.click\(|\.submit\(|requestSubmit|location\.assign/)
	})

	it('posts readiness at the exact reservation dialog when responsive chrome omits the cart control', async () => {
		vi.useFakeTimers()
		vi.setSystemTime(new Date('2026-08-24T12:00:00Z'))
		const { flow, state } = await prepare({ seed: 6 })
		const ready = flow.scriptFor(READY_URL, state) ?? ''
		const postMessage = vi.fn()
		const checkoutWindow = window as Window & {
			mobileApp?: { postMessage: (message: unknown) => void }
		}
		checkoutWindow.mobileApp = { postMessage }
		document.body.innerHTML = [
			'<a href="#">Procure for 74 CZK</a>',
			'<a href="#">Procure for 74 CZK</a>',
		].join('')
		Object.defineProperty(document.body, 'innerText', {
			configurable: true,
			value: 'Reservation ICE 1131 Berlin Hbf Frankfurt(Main)Hbf 08:00 11:56',
		})

		new Function(ready)()
		await vi.advanceTimersByTimeAsync(100)

		expect(postMessage).toHaveBeenCalledOnce()
		expect(postMessage).toHaveBeenCalledWith({ detail: {
			kind: 'bahnsparer-seller-ready', providerId: CD_RESERVATION_CHECKOUT_ID,
		} })
	})

	it('never exposes a reservation beside a visibly non-empty cart', async () => {
		vi.useFakeTimers()
		vi.setSystemTime(new Date('2026-08-24T12:00:00Z'))
		const { flow, state } = await prepare({ seed: 12 })
		const ready = flow.scriptFor(READY_URL, state) ?? ''
		const postMessage = vi.fn()
		const checkoutWindow = window as Window & {
			mobileApp?: { postMessage: (message: unknown) => void }
		}
		checkoutWindow.mobileApp = { postMessage }
		document.body.innerHTML = [
			'<button>Procure for 74 CZK</button>',
			'<button>Shopping cart for 10 CZK</button>',
		].join('')
		Object.defineProperty(document.body, 'innerText', {
			configurable: true,
			value: 'Journey Reservation ICE 1131 Berlin Hbf Frankfurt(Main)Hbf 08:00 11:56',
		})

		new Function(ready)()
		await vi.advanceTimersByTimeAsync(20_100)

		expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({
			detail: expect.objectContaining({ kind: 'bahnsparer-seller-ready' }),
		}))
		expect(postMessage).toHaveBeenCalledWith({ detail: expect.objectContaining({
			kind: 'bahnsparer-seller-error', providerId: CD_RESERVATION_CHECKOUT_ID,
		}) })
	})

	it('never exposes a mismatched price as ready and reports the bounded timeout', async () => {
		vi.useFakeTimers()
		vi.setSystemTime(new Date('2026-08-24T12:00:00Z'))
		const { flow, state } = await prepare({ seed: 7 })
		const ready = flow.scriptFor(READY_URL, state) ?? ''
		const postMessage = vi.fn()
		const checkoutWindow = window as Window & {
			mobileApp?: { postMessage: (message: unknown) => void }
		}
		checkoutWindow.mobileApp = { postMessage }
		document.body.innerHTML = [
			'<button>Procure for 75 CZK</button>',
			'<button>Shopping cart for 0 CZK</button>',
		].join('')
		Object.defineProperty(document.body, 'innerText', {
			configurable: true,
			value: 'Journey Reservation ICE 1131 Berlin Hbf Frankfurt(Main)Hbf 08:00 11:56',
		})

		new Function(ready)()
		await vi.advanceTimersByTimeAsync(20_100)

		expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({
			detail: expect.objectContaining({ kind: 'bahnsparer-seller-ready' }),
		}))
		expect(postMessage).toHaveBeenCalledWith({ detail: expect.objectContaining({
			kind: 'bahnsparer-seller-error', providerId: CD_RESERVATION_CHECKOUT_ID,
		}) })
	})

	it.each([
		['provider', (state: AutomatedSellerCheckoutState) => ({ ...state, providerId: 'cd' })],
		['origin', (state: AutomatedSellerCheckoutState) => ({ ...state, originId: '8000261' })],
		['date', (state: AutomatedSellerCheckoutState) => ({ ...state, isoDay: '2026-09-03' })],
		['class', (state: AutomatedSellerCheckoutState) => ({
			...state, travelClass: 'first' as const,
		})],
		['fare', (state: AutomatedSellerCheckoutState) => ({ ...state, fareId: 'ticket' })],
		['train', (state: AutomatedSellerCheckoutState) => ({
			...state, legs: [{ ...state.legs[0]!, trainNumber: '1132' }],
		})],
	])('rejects a checkout state with mismatched %s proof', async (_label, mutate) => {
		const { flow, state } = await prepare({ seed: 8 })
		const script = flow.scriptFor(ENTRY_URL, mutate(state)) ?? ''
		expect(script).toContain('bahnsparer-seller-error')
		expect(script).not.toContain('selectconnection')
	})

	it('rejects expired, replayed, and explicitly finished handoffs', async () => {
		let now = 1_000
		const expired = await prepare({ seed: 9, now: () => now })
		now = 5 * 60_000 + 1_001
		expect(expired.flow.scriptFor(ENTRY_URL, expired.state)).toContain('bahnsparer-seller-error')

		const active = await prepare({ seed: 10 })
		expect(active.flow.scriptFor(ENTRY_URL, active.state)).toContain('selectconnection')
		expect(active.flow.scriptFor(READY_URL, active.state)).toContain('expectedPrice')
		const replay = createCdReservationCheckoutFlow(active.store)
		expect(replay.scriptFor(ENTRY_URL, active.state)).toContain('bahnsparer-seller-error')
		active.flow.finish?.(active.state, 'ready')
		expect(active.flow.scriptFor(ENTRY_URL, active.state)).toContain('bahnsparer-seller-error')
	})
})
