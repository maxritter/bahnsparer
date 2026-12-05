import { describe, expect, it, vi } from 'vitest'
import type { PluginListenerHandle } from '@capacitor/core'
import {
	createSellerCheckoutRuntime, sellerCheckoutReadyScript,
	type SellerCheckoutBrowserClient, type SellerCheckoutFlow,
} from '../../src/lib/seller-checkout-runtime.js'
import { createAutomatedSellerBookingLink } from '../../src/lib/seller-checkout-link.js'
import type { SellerQuoteRequest } from '../../src/lib/seller-quotes.js'

const request: SellerQuoteRequest = {
	origin: { identifiers: ['mav:from'] },
	destination: { identifiers: ['mav:to'] },
	isoDay: '2026-09-18',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', bahncard: null }],
	bikeCarriage: false,
	itinerary: { legs: [{
		mode: 'rail', origin: { identifiers: ['mav:from'] }, destination: { identifiers: ['mav:to'] },
		departure: '2026-09-18T11:13:00+02:00', arrival: '2026-09-18T18:29:00+02:00',
		trainCategory: 'RJX', trainNumber: '65',
	}] },
}
const href = createAutomatedSellerBookingLink('mav', request, 'fare', 'START Europa')?.href ?? ''
const cdHref = createAutomatedSellerBookingLink('cd', {
	...request,
	origin: { identifiers: ['cd:from'] },
	destination: { identifiers: ['cd:to'] },
	itinerary: { legs: [{
		...request.itinerary.legs[0]!,
		origin: { identifiers: ['cd:from'] },
		destination: { identifiers: ['cd:to'] },
	}] },
}, 'fare', 'First Minute Europe')?.href ?? ''
const cdReservationHref = createAutomatedSellerBookingLink('cd-reservation', {
	...request,
	origin: { identifiers: ['cd-reservation:from'] },
	destination: { identifiers: ['cd-reservation:to'] },
	itinerary: { legs: [{
		...request.itinerary.legs[0]!,
		origin: { identifiers: ['cd-reservation:from'] },
		destination: { identifiers: ['cd-reservation:to'] },
	}] },
}, 'seat-reservation', 'Seat reservation', 'a'.repeat(64))?.href ?? ''

interface FakeClient extends SellerCheckoutBrowserClient {
	emitUrl (url: string): void
	emitLoaded (url: string): void
	emitMessage (detail: Record<string, unknown>): void
}

const client = (): FakeClient => {
	const listeners = new Map<string, Array<(event: never) => void>>()
	const handle = (): PluginListenerHandle => ({ remove: vi.fn(async () => undefined) })
	const add = (event: string, listener: (value: never) => void) => {
		listeners.set(event, [...(listeners.get(event) ?? []), listener])
		return Promise.resolve(handle())
	}
	return {
		openWebView: vi.fn(async () => ({ id: 'webview-1' })),
		executeScript: vi.fn(async () => undefined),
		show: vi.fn(async () => undefined),
		close: vi.fn(async () => undefined),
		addListener: add as FakeClient['addListener'],
		emitUrl: url => (listeners.get('urlChangeEvent') ?? []).forEach(listener =>
			listener({ id: 'webview-1', url } as never)),
		emitLoaded: url => (listeners.get('browserPageLoaded') ?? []).forEach(listener =>
			listener({ id: 'webview-1', url } as never)),
		emitMessage: detail => (listeners.get('messageFromWebview') ?? []).forEach(listener =>
			listener({ id: 'webview-1', detail } as never)),
	}
}

const flow: SellerCheckoutFlow = {
	providerId: 'mav',
	title: 'M\u00c1V',
	entryUrl: () => 'https://jegy.mav.hu/',
	allowsUrl: url => url.startsWith('https://jegy.mav.hu/'),
	scriptFor: url => url.endsWith('/ready') ? sellerCheckoutReadyScript('mav') : 'prepare()',
	isReadyUrl: url => url.endsWith('/ready'),
}

describe('seller checkout runtime', () => {
	it('keeps the browser hidden until trusted URL and local readiness proof agree', async () => {
		const browser = client()
		const runtime = createSellerCheckoutRuntime({ client: browser, flows: [flow], timeoutMs: 1_000 })
		const opened = runtime.open(href)
		await vi.waitFor(() => expect(browser.openWebView).toHaveBeenCalled())
		expect(browser.openWebView).toHaveBeenCalledWith(expect.objectContaining({ title: 'M\u00c1V' }))
		expect(browser.show).not.toHaveBeenCalled()

		browser.emitMessage({ kind: 'bahnsparer-seller-ready', providerId: 'mav' })
		expect(browser.show).not.toHaveBeenCalled()
		browser.emitUrl('https://jegy.mav.hu/ready')
		expect(browser.executeScript).not.toHaveBeenCalled()
		browser.emitLoaded('https://jegy.mav.hu/ready')
		browser.emitMessage({ kind: 'bahnsparer-seller-ready', providerId: 'mav' })
		await expect(opened).resolves.toBeUndefined()
		expect(browser.show).toHaveBeenCalledWith({ id: 'webview-1' })
		expect(browser.executeScript).toHaveBeenCalledWith({
			id: 'webview-1', code: sellerCheckoutReadyScript('mav'),
		})
	})

	it('closes on an untrusted redirect before checkout is ready', async () => {
		const browser = client()
		const opened = createSellerCheckoutRuntime({ client: browser, flows: [flow] }).open(href)
		await vi.waitFor(() => expect(browser.openWebView).toHaveBeenCalled())
		browser.emitUrl('https://attacker.invalid/steal')
		await expect(opened).rejects.toThrow('verlassen')
		expect(browser.close).toHaveBeenCalledWith({ id: 'webview-1' })
	})

	it('injects again after an allowed SPA history change without another load event', async () => {
		const browser = client()
		const runtime = createSellerCheckoutRuntime({ client: browser, flows: [flow], timeoutMs: 1_000 })
		const opened = runtime.open(href)
		await vi.waitFor(() => expect(browser.openWebView).toHaveBeenCalled())
		browser.emitLoaded('https://jegy.mav.hu/')
		await vi.waitFor(() => expect(browser.executeScript).toHaveBeenCalledWith({
			id: 'webview-1', code: 'prepare()',
		}))

		browser.emitUrl('https://jegy.mav.hu/ready')
		await vi.waitFor(() => expect(browser.executeScript).toHaveBeenCalledWith({
			id: 'webview-1', code: sellerCheckoutReadyScript('mav'),
		}))
		browser.emitMessage({ kind: 'bahnsparer-seller-ready', providerId: 'mav' })
		await expect(opened).resolves.toBeUndefined()
	})

	it.each([
		['cd', cdHref],
		['cd-reservation', cdReservationHref],
	])('keeps a verified %s journey load authoritative over a delayed stale history event', async (
		providerId, checkoutHref,
	) => {
		const browser = client()
		const cdFlow: SellerCheckoutFlow = {
			providerId,
			entryUrl: () => 'https://www.cd.cz/en/spojeni-a-jizdenka/',
			allowsUrl: url => url.startsWith('https://www.cd.cz/en/spojeni-a-jizdenka/'),
			scriptFor: url => url.includes('/cesta/') ? sellerCheckoutReadyScript(providerId) : 'prepareCd()',
			isReadyUrl: url => url.includes('/cesta/'),
		}
		const opened = createSellerCheckoutRuntime({
			client: browser, flows: [cdFlow], timeoutMs: 1_000,
		}).open(checkoutHref)
		await vi.waitFor(() => expect(browser.openWebView).toHaveBeenCalled())
		const journey = 'https://www.cd.cz/en/spojeni-a-jizdenka/cesta/verified-guid'
		browser.emitUrl(journey)
		expect(browser.executeScript).not.toHaveBeenCalled()
		browser.emitLoaded(journey)
		browser.emitUrl('https://www.cd.cz/en/spojeni-a-jizdenka/spojeni-tam/stale-guid')
		await vi.waitFor(() => expect(browser.executeScript).toHaveBeenCalledWith({
			id: 'webview-1', code: sellerCheckoutReadyScript(providerId),
		}))
		browser.emitMessage({ kind: 'bahnsparer-seller-ready', providerId })

		await expect(opened).resolves.toBeUndefined()
		expect(browser.show).toHaveBeenCalledWith({ id: 'webview-1' })
		expect(browser.executeScript).toHaveBeenCalledTimes(1)
	})

	it('enables DOM storage only for a flow that requires it and releases opaque state on failure', async () => {
		const browser = client()
		const finish = vi.fn()
		const persistentFlow: SellerCheckoutFlow = {
			...flow,
			persistWebViewData: true,
			finish,
		}
		const opened = createSellerCheckoutRuntime({ client: browser, flows: [persistentFlow] }).open(href)
		await vi.waitFor(() => expect(browser.openWebView).toHaveBeenCalled())
		expect(browser.openWebView).toHaveBeenCalledWith(expect.objectContaining({
			persistWebViewData: true,
		}))
		browser.emitUrl('https://attacker.invalid/steal')
		await expect(opened).rejects.toThrow('verlassen')
		expect(finish).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'mav' }), 'failed')
	})

	it('ignores readiness messages for another provider', async () => {
		vi.useFakeTimers()
		const browser = client()
		const opened = createSellerCheckoutRuntime({ client: browser, flows: [flow], timeoutMs: 100 }).open(href)
		const rejected = expect(opened).rejects.toThrow('nicht rechtzeitig')
		browser.emitMessage({ kind: 'bahnsparer-seller-ready', providerId: 'cd' })
		await vi.runAllTimersAsync()
		await rejected
		vi.useRealTimers()
	})

	it('rejects malformed internal state before opening a browser', async () => {
		const browser = client()
		await expect(createSellerCheckoutRuntime({ client: browser, flows: [flow] }).open('https://example.com'))
			.rejects.toThrow('Ung\u00fcltiger')
		expect(browser.openWebView).not.toHaveBeenCalled()
	})

	it('wraps local readiness messages in Capgo structured detail', () => {
		expect(sellerCheckoutReadyScript('mav')).toContain('postMessage({detail:{kind:')
	})
})
