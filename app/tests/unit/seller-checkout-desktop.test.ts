import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	createDesktopSellerCheckoutBrowserClient, desktopCheckoutAllowsNavigation,
	desktopCheckoutCanSettleAbortedLoad, desktopCheckoutIsReadyUrl, desktopCheckoutMessageMatchesProvider,
	desktopCheckoutProviderForEntry, MAX_DESKTOP_CHECKOUT_CODE_BYTES,
	validateDesktopCheckoutChildMessage, validateDesktopCheckoutExecuteOptions,
	validateDesktopCheckoutIdOptions, validateDesktopCheckoutOpenOptions,
	wrapDesktopCheckoutScript,
} from '../../src/lib/seller-checkout-desktop.js'

const ID = 'a'.repeat(32)
const CAPABILITY = 'b'.repeat(64)
const MAV_ENTRY = 'https://jegy.mav.hu/'
const CD_ENTRY = 'https://www.cd.cz/en/spojeni-a-jizdenka/'
const CD_TRANSITION = `${CD_ENTRY}772e9880-61bf-4487-9d76-7fff0a3ea66a`
const CD_READY = `${CD_ENTRY}cesta/772e9880-61bf-4487-9d76-7fff0a3ea66a`
const OEBB_ENTRY = 'https://shop.oebbtickets.at/en/ticket'
const OEBB_TICKET_READY = 'https://shop.oebbtickets.at/en/ticket/offer'
const OEBB_SEAT_READY = 'https://shop.oebbtickets.at/en/ticket/offer/reservation'
const EUROPEAN_SLEEPER_ENTRY = 'https://booking.europeansleeper.eu/en'
const EUROPEAN_SLEEPER_READY = 'https://booking.europeansleeper.eu/en/fare-selection'
const SNALLTAGET_ENTRY =
	'https://boka.snalltaget.se/en?showBooking=true&from=Berlin&to=740000001&single=true&date=2026-09-18'
const PKP_ENTRY = 'https://ebilet.intercity.pl/polaczenia-miedzynarodowe?' +
	'dwyj=2026-10-13&swyj=8011102&sprzy=5100065&time=06%3A00&przy=0&sprzez=' +
	'&ticket100=1010&ticket50=&polbez=0'
const PKP_READY = PKP_ENTRY.replace(
	'/polaczenia-miedzynarodowe?', '/polaczenia-miedzynarodowe/wybormiejsc?',
)
const TRENITALIA_ENTRY = 'https://www.lefrecce.it/Channels.Website.WEB/?cid=app&lang=en'
const TRENITALIA_READY = `${TRENITALIA_ENTRY}#/travellers/x772e9880-61bf-4487-9d76-7fff0a3ea66a`

const openOptions = (url = MAV_ENTRY) => ({
	url,
	hidden: true,
	persistWebViewData: true,
	openBlankTargetInWebView: true,
})

describe('desktop seller checkout validation', () => {
	it('admits mapped Snalltaget stations in either direction without loosening the URL boundary', () => {
		const hamburg = SNALLTAGET_ENTRY.replace('from=Berlin', 'from=Hamburg')
		expect(desktopCheckoutProviderForEntry(hamburg)).toBe('snalltaget')
		expect(desktopCheckoutProviderForEntry(hamburg.replace('from=Hamburg&to=740000001', 'from=740000001&to=Hamburg'))).toBe('snalltaget')
		for (const invalid of [
			hamburg.replace('from=Hamburg', 'from=https%3A%2F%2Fevil.example'),
			hamburg.replace('to=740000001', 'to=999999999'),
			`${hamburg}&redirect=https://evil.example`,
			hamburg.replace('/en?', '/payment?'),
		]) expect(desktopCheckoutProviderForEntry(invalid)).toBeNull()
	})

	it('settles only an aborted SPA load with a non-empty actual allowed URL', () => {
		const aborted = Object.assign(new Error('ERR_ABORTED (-3)'), { code: 'ERR_ABORTED', errno: -3 })
		expect(desktopCheckoutCanSettleAbortedLoad('mav', aborted, MAV_ENTRY)).toBe(true)
		expect(desktopCheckoutCanSettleAbortedLoad('mav', aborted, '')).toBe(false)
		expect(desktopCheckoutCanSettleAbortedLoad('mav', aborted, 'https://evil.example/')).toBe(false)
		expect(desktopCheckoutCanSettleAbortedLoad('mav', new Error('ERR_FAILED'), MAV_ENTRY)).toBe(false)
	})

	it('admits only the measured provider entry pages', () => {
		expect(desktopCheckoutProviderForEntry(MAV_ENTRY)).toBe('mav')
		expect(desktopCheckoutProviderForEntry(CD_ENTRY)).toBe('cd')
		expect(desktopCheckoutProviderForEntry(OEBB_ENTRY)).toBe('oebb')
		expect(desktopCheckoutProviderForEntry(EUROPEAN_SLEEPER_ENTRY)).toBe('european-sleeper')
		expect(desktopCheckoutProviderForEntry(SNALLTAGET_ENTRY)).toBe('snalltaget')
		expect(desktopCheckoutProviderForEntry(PKP_ENTRY)).toBe('pkp')
		expect(desktopCheckoutProviderForEntry(TRENITALIA_ENTRY)).toBe('trenitalia')
		for (const url of [
			'http://jegy.mav.hu/',
			'https://evil.jegy.mav.hu/',
			'https://user@jegy.mav.hu/',
			'https://jegy.mav.hu:444/',
			'https://jegy.mav.hu/jegy/ajanlatok?step=5',
			'https://www.cd.cz/en/spojeni-a-jizdenka/?next=evil',
			'https://www.lefrecce.it/Channels.Website.WEB/?cid=app&lang=de',
			TRENITALIA_READY,
			'https://www.sncf-connect.com/en-en',
			'https://shop.sbb.ch/offers/en/alw/ip-offers/outward?tripId=trip-verified-123456789',
		]) expect(desktopCheckoutProviderForEntry(url), url).toBeNull()
	})

	it('allows only exact preparation redirects, then only the same official origin', () => {
		expect(desktopCheckoutAllowsNavigation('mav', MAV_ENTRY, false)).toBe(true)
		expect(desktopCheckoutAllowsNavigation(
			'mav',
			'https://jegy.mav.hu/jegy/szeretne-helyetfoglalni?step=2&placeReservationNeeded=false',
			false,
		)).toBe(true)
		expect(desktopCheckoutAllowsNavigation(
			'mav', 'https://jegy.mav.hu/jegy/ajanlatok?step=5', false,
		)).toBe(true)
		expect(desktopCheckoutAllowsNavigation(
			'mav',
			'https://jegy.mav.hu/bejelentkezes?ticketPurchaseInProgress=true&redirect=%2Fjegy%2Fajanlatok%3Fstep%3D5',
			false,
		)).toBe(true)
		expect(desktopCheckoutAllowsNavigation('cd', CD_READY, false)).toBe(true)
		expect(desktopCheckoutAllowsNavigation('cd', CD_TRANSITION, false)).toBe(true)
		expect(desktopCheckoutAllowsNavigation(
			'cd', `${CD_ENTRY}spojeni-tam/772e9880-61bf-4487-9d76-7fff0a3ea66a`, false,
		)).toBe(true)
		expect(desktopCheckoutAllowsNavigation(
			'cd', `${CD_ENTRY}volba-ceny/772e9880-61bf-4487-9d76-7fff0a3ea66a`, false,
		)).toBe(true)
		expect(desktopCheckoutIsReadyUrl('cd', CD_READY)).toBe(true)
		expect(desktopCheckoutIsReadyUrl('mav',
			'https://jegy.mav.hu/bejelentkezes?ticketPurchaseInProgress=true&redirect=%2Fjegy%2Fajanlatok%3Fstep%3D5',
		)).toBe(true)
		expect(desktopCheckoutIsReadyUrl('mav', MAV_ENTRY)).toBe(false)
		expect(desktopCheckoutAllowsNavigation('oebb', OEBB_ENTRY, false)).toBe(true)
		expect(desktopCheckoutAllowsNavigation('oebb', OEBB_TICKET_READY, false)).toBe(true)
		expect(desktopCheckoutIsReadyUrl('oebb', OEBB_TICKET_READY)).toBe(true)
		expect(desktopCheckoutIsReadyUrl('oebb', OEBB_SEAT_READY)).toBe(true)
		expect(desktopCheckoutAllowsNavigation('oebb', `${OEBB_ENTRY}?next=evil`, false)).toBe(false)
		expect(desktopCheckoutAllowsNavigation(
			'european-sleeper', EUROPEAN_SLEEPER_ENTRY, false,
		)).toBe(true)
		expect(desktopCheckoutIsReadyUrl('european-sleeper', EUROPEAN_SLEEPER_READY)).toBe(true)
		expect(desktopCheckoutAllowsNavigation('snalltaget', SNALLTAGET_ENTRY, false)).toBe(true)
		expect(desktopCheckoutIsReadyUrl('snalltaget', SNALLTAGET_ENTRY)).toBe(true)
		expect(desktopCheckoutAllowsNavigation(
			'snalltaget', `${SNALLTAGET_ENTRY}&booking=true`, false,
		)).toBe(false)
		expect(desktopCheckoutAllowsNavigation('pkp', PKP_ENTRY, false)).toBe(true)
		expect(desktopCheckoutAllowsNavigation('pkp', PKP_READY, false)).toBe(true)
		expect(desktopCheckoutIsReadyUrl('pkp', PKP_READY)).toBe(true)
		expect(desktopCheckoutAllowsNavigation('pkp', `${PKP_READY}&payment=true`, false)).toBe(false)
		expect(desktopCheckoutAllowsNavigation('trenitalia', TRENITALIA_ENTRY, false)).toBe(true)
		expect(desktopCheckoutAllowsNavigation('trenitalia', TRENITALIA_READY, false)).toBe(true)
		expect(desktopCheckoutIsReadyUrl('trenitalia', TRENITALIA_ENTRY)).toBe(false)
		expect(desktopCheckoutIsReadyUrl('trenitalia', TRENITALIA_READY)).toBe(true)
		expect(desktopCheckoutAllowsNavigation('trenitalia', `${TRENITALIA_ENTRY}#/payment`, false)).toBe(false)
		expect(desktopCheckoutAllowsNavigation('trenitalia', `${TRENITALIA_ENTRY}#/payment`, true)).toBe(true)

		expect(desktopCheckoutAllowsNavigation('mav', 'https://jegy.mav.hu/payment', false)).toBe(false)
		expect(desktopCheckoutAllowsNavigation('mav', 'https://jegy.mav.hu/payment', true)).toBe(true)
		expect(desktopCheckoutAllowsNavigation('mav', 'https://pay.attacker.invalid/', true)).toBe(false)
		expect(desktopCheckoutAllowsNavigation('cd', `${CD_READY}?payment=true`, false)).toBe(false)
	})

	it('maps both CD flows to one isolated desktop origin without accepting another provider', () => {
		expect(desktopCheckoutMessageMatchesProvider('cd', 'cd')).toBe(true)
		expect(desktopCheckoutMessageMatchesProvider('cd', 'cd-reservation')).toBe(true)
		expect(desktopCheckoutMessageMatchesProvider('cd', 'mav')).toBe(false)
		expect(desktopCheckoutMessageMatchesProvider('mav', 'cd')).toBe(false)
		expect(desktopCheckoutMessageMatchesProvider('mav', 'mav-reservation')).toBe(true)
		expect(desktopCheckoutMessageMatchesProvider('trenitalia', 'trenitalia')).toBe(true)
		expect(desktopCheckoutMessageMatchesProvider('trenitalia', 'mav')).toBe(false)
	})

	it('rejects headers, bodies, visibility overrides and unknown fields at open', () => {
		expect(validateDesktopCheckoutOpenOptions(openOptions())).toEqual(openOptions())
		expect(validateDesktopCheckoutOpenOptions({ ...openOptions(), title: 'M\u00c1V' }))
			.toEqual({ ...openOptions(), title: 'M\u00c1V' })
		for (const value of [
			{ ...openOptions(), headers: { Authorization: 'secret' } },
			{ ...openOptions(), body: '{}' },
			{ ...openOptions(), hidden: false },
			{ ...openOptions(), openBlankTargetInWebView: false },
			{ ...openOptions(), persistWebViewData: 'yes' },
			{ ...openOptions(), title: '' },
			{ ...openOptions(), title: 'x'.repeat(81) },
			{ ...openOptions(), title: 'MAV\nCheckout' },
		]) expect(() => validateDesktopCheckoutOpenOptions(value)).toThrow()
	})

	it('bounds identifiers and trusted local code without accepting extra controls', () => {
		expect(validateDesktopCheckoutIdOptions({ id: ID })).toEqual({ id: ID })
		expect(validateDesktopCheckoutExecuteOptions({ id: ID, code: 'prepare()' }))
			.toEqual({ id: ID, code: 'prepare()' })
		expect(() => validateDesktopCheckoutIdOptions({ id: `${ID}0` })).toThrow()
		expect(() => validateDesktopCheckoutExecuteOptions({ id: ID, code: '' })).toThrow()
		expect(() => validateDesktopCheckoutExecuteOptions({
			id: ID, code: 'x'.repeat(MAX_DESKTOP_CHECKOUT_CODE_BYTES + 1),
		})).toThrow('invalid seller checkout script')
		expect(() => validateDesktopCheckoutExecuteOptions({
			id: ID, code: 'prepare()', body: '{}', headers: {},
		})).toThrow()
	})

	it('accepts only a bounded message carrying a live one-use capability', () => {
		const capabilities = new Set([CAPABILITY])
		const ready = {
			capability: CAPABILITY,
			message: { detail: { kind: 'bahnsparer-seller-ready', providerId: 'mav' } },
		}
		expect(validateDesktopCheckoutChildMessage(ready, capabilities)).toEqual({
			capability: CAPABILITY,
			detail: { kind: 'bahnsparer-seller-ready', providerId: 'mav' },
		})
		expect(validateDesktopCheckoutChildMessage({
			capability: CAPABILITY,
			message: { detail: {
				kind: 'bahnsparer-seller-ready', providerId: 'cd-reservation',
			} },
		}, capabilities)).toMatchObject({
			detail: { providerId: 'cd-reservation' },
		})
		for (const spoofed of [
			{ ...ready, capability: 'c'.repeat(64) },
			{ ...ready, message: { detail: { ...ready.message.detail, providerId: 'evil' } } },
			{ ...ready, message: { detail: { ...ready.message.detail, message: 'forged' } } },
			{ ...ready, message: { detail: { ...ready.message.detail, extra: true } } },
			{
				capability: CAPABILITY,
				message: { detail: {
					kind: 'bahnsparer-seller-error', providerId: 'mav', message: 'x'.repeat(241),
				} },
			},
		]) expect(validateDesktopCheckoutChildMessage(spoofed, capabilities)).toBeNull()
	})

	it('forwards only bounded sanitized quote proofs from the injected local script', () => {
		const capabilities = new Set([CAPABILITY])
		const quote = {
			capability: CAPABILITY,
			message: { detail: {
				kind: 'bahnsparer-oebb-quote-ready', providerId: 'oebb', requestId: ID,
				fares: [{ fareId: 'a'.repeat(32), price: 26.9 }],
			} },
		}
		expect(validateDesktopCheckoutChildMessage(quote, capabilities)).toMatchObject({
			detail: { kind: 'bahnsparer-oebb-quote-ready', providerId: 'oebb' },
		})
		expect(validateDesktopCheckoutChildMessage({
			...quote,
			message: { detail: { ...quote.message.detail, cookie: 'secret' } },
		}, capabilities)).toBeNull()
		expect(validateDesktopCheckoutChildMessage({
			capability: CAPABILITY,
			message: { detail: {
				kind: 'bahnsparer-cd-fare-proof', providerId: 'cd', requestId: ID,
				proof: { accessToken: 'secret' },
			} },
		}, capabilities)).toBeNull()
	})

	it('shadows mobileApp only inside locally wrapped code', () => {
		const postMessage = vi.fn()
		const checkoutGlobal = globalThis as typeof globalThis & {
			bahnsparerCheckoutMessage?: { postMessage: (capability: string, message: unknown) => void }
			mobileApp?: unknown
		}
		checkoutGlobal.bahnsparerCheckoutMessage = { postMessage }
		new Function(wrapDesktopCheckoutScript(
			`window.mobileApp.postMessage({detail:{kind:'bahnsparer-seller-ready',providerId:'mav'}});`,
			CAPABILITY,
		))()
		expect(postMessage).toHaveBeenCalledWith(CAPABILITY, {
			detail: { kind: 'bahnsparer-seller-ready', providerId: 'mav' },
		})
		expect(checkoutGlobal.mobileApp).toBeUndefined()
		delete checkoutGlobal.bahnsparerCheckoutMessage
	})

	it('persists retained checkout proof and safely proxies PKP network guards across injections', () => {
		const checkoutGlobal = globalThis as typeof globalThis & {
			bahnsparerCheckoutMessage?: { postMessage: () => void }
			__bahnsparerEuropeanSleeperEntry?: unknown
			__bahnsparerPkpExact?: unknown
			__bahnsparerPkpNetwork?: unknown
			__bahnsparerTrenitaliaStage?: unknown
			__bahnsparerTrenitaliaCheckout?: unknown
		}
		const originalFetch = globalThis.fetch
		checkoutGlobal.bahnsparerCheckoutMessage = { postMessage: () => undefined }
		try {
			new Function(wrapDesktopCheckoutScript(`
				window.__bahnsparerEuropeanSleeperEntry=true;
				window.__bahnsparerPkpExact={phase:'confirmed'};
				const guarded=window.fetch.bind(window);
				window.fetch=guarded;
				window.__bahnsparerPkpNetwork={restore:true};
				window.__bahnsparerTrenitaliaStage='bootstrap';
				window.__bahnsparerTrenitaliaCheckout={cartId:'cart-1'};
			`, CAPABILITY))()
			expect(checkoutGlobal.__bahnsparerEuropeanSleeperEntry).toBe(true)
			expect(checkoutGlobal.__bahnsparerPkpExact).toEqual({ phase: 'confirmed' })
			expect(checkoutGlobal.__bahnsparerPkpNetwork).toEqual({ restore: true })
			expect(checkoutGlobal.__bahnsparerTrenitaliaStage).toBe('bootstrap')
			expect(checkoutGlobal.__bahnsparerTrenitaliaCheckout).toEqual({ cartId: 'cart-1' })
			expect(globalThis.fetch).toBeTypeOf('function')
		} finally {
			globalThis.fetch = originalFetch
			delete checkoutGlobal.bahnsparerCheckoutMessage
			delete checkoutGlobal.__bahnsparerEuropeanSleeperEntry
			delete checkoutGlobal.__bahnsparerPkpExact
			delete checkoutGlobal.__bahnsparerPkpNetwork
			delete checkoutGlobal.__bahnsparerTrenitaliaStage
			delete checkoutGlobal.__bahnsparerTrenitaliaCheckout
		}
	})
})

describe('desktop seller checkout browser client', () => {
	afterEach(() => vi.restoreAllMocks())

	it('forwards commands and adapts only authenticated main-process events', async () => {
		const bridgeEvents: { emit: ((event: unknown) => void) | null } = { emit: null }
		const bridge = {
			openWebView: vi.fn(async () => ({ id: ID })),
			executeScript: vi.fn(async () => undefined),
			show: vi.fn(async () => undefined),
			close: vi.fn(async () => undefined),
			onEvent: vi.fn((listener: (event: unknown) => void) => {
				bridgeEvents.emit = listener
			}),
		}
		const client = createDesktopSellerCheckoutBrowserClient(bridge)
		expect(client).not.toBeNull()
		await expect(client?.openWebView(openOptions())).resolves.toEqual({ id: ID })
		await client?.executeScript({ id: ID, code: 'prepare()' })
		await client?.show({ id: ID })
		await client?.close({ id: ID })
		expect(bridge.openWebView).toHaveBeenCalledWith(openOptions())

		const onUrl = vi.fn()
		const handle = await client?.addListener('urlChangeEvent', onUrl)
		bridgeEvents.emit?.({ type: 'urlChangeEvent', id: ID, url: MAV_ENTRY })
		bridgeEvents.emit?.({ type: 'urlChangeEvent', id: 'spoofed', url: MAV_ENTRY })
		bridgeEvents.emit?.({ type: 'messageFromWebview', id: ID, detail: {
			kind: 'bahnsparer-seller-ready', providerId: 'evil',
		} })
		expect(onUrl).toHaveBeenCalledOnce()
		expect(onUrl).toHaveBeenCalledWith({ id: ID, url: MAV_ENTRY })
		await handle?.remove()
		bridgeEvents.emit?.({ type: 'urlChangeEvent', id: ID, url: MAV_ENTRY })
		expect(onUrl).toHaveBeenCalledOnce()
	})

	it('is absent when the checkout preload bridge is unavailable', () => {
		expect(createDesktopSellerCheckoutBrowserClient(null)).toBeNull()
	})
})
