import type { PluginListenerHandle } from '@capacitor/core'
import type { SellerCheckoutBrowserClient } from '../src/lib/seller-checkout-runtime.js'
import { CdpClient, evaluatedString } from './provider-benchmark-android-http-client-cdp.js'
import { plainObject } from './provider-benchmark-android-http-client-device.js'
import {
	SNCF_BINDING, bindingMessage, capgoCloseExpression, capgoOpenExpression, parseOpenedId, sameOriginScript,
	topFrameUrl, traceSameOriginResponse, validSncfScript, waitForSncfWarmPage,
} from './provider-benchmark-android-http-client-sncf-page.js'
import { SNCF_WARM_URL, sncfPageTarget } from './provider-benchmark-android-http-client-targets.js'

type SncfBrowserEventName = 'urlChangeEvent' | 'browserPageLoaded' | 'closeEvent' | 'messageFromWebview'
type SncfBrowserEvent = { id?: string, url?: string, detail?: Record<string, unknown> }

export interface AndroidSncfWarmBrowserOptions {
	url: string
	hidden: boolean
	persistWebViewData: boolean
	openBlankTargetInWebView: boolean
}

interface ActiveSncfBrowser {
	id: string
	target: CdpClient
	url: string
	closing: boolean
	closeEmitted: boolean
	ready: boolean
	removeEvent: () => void
	removeClose: () => void
}

/** Match the production SNCF same-origin session, including its DOM storage. */
export const validAndroidSncfWarmBrowserOptions = (
	options: AndroidSncfWarmBrowserOptions,
): boolean => options.url === SNCF_WARM_URL && options.hidden === true &&
	options.persistWebViewData === true && options.openBlankTargetInWebView === true

/** Seller browser client backed by Capgo's hidden in-app browser in the development app. */
export class AndroidSncfBrowserClient implements SellerCheckoutBrowserClient {
	readonly #main: CdpClient
	readonly #port: number
	readonly #trace: boolean
	readonly #listeners = new Map<SncfBrowserEventName, Set<(event: SncfBrowserEvent) => void>>()
	#active: ActiveSncfBrowser | null = null

	constructor (main: CdpClient, port: number, trace: boolean) {
		this.#main = main
		this.#port = port
		this.#trace = trace
	}

	#emit (eventName: SncfBrowserEventName, event: SncfBrowserEvent): void {
		for (const listener of this.#listeners.get(eventName) ?? []) {
			listener(event)
		}
	}

	async #closeActive (active: ActiveSncfBrowser, emitClose: boolean): Promise<void> {
		if (active.closing) {
			return
		}
		active.closing = true
		if (this.#active === active) {
			this.#active = null
		}
		active.removeEvent()
		active.removeClose()
		await evaluatedString(this.#main, capgoCloseExpression(active.id)).catch(() => undefined)
		await active.target.close().catch(() => undefined)
		if (emitClose && !active.closeEmitted) {
			active.closeEmitted = true
			this.#emit('closeEvent', { id: active.id, url: active.url })
		}
	}

	#onBinding (active: ActiveSncfBrowser, params: Record<string, unknown>): void {
		const message = bindingMessage(params)
		if (!message || !plainObject(message.detail)) {
			return
		}
		if (this.#trace) {
			traceSameOriginResponse(message.detail)
		}
		this.#emit('messageFromWebview', { id: active.id, detail: message.detail })
	}

	#onPageEvent (active: ActiveSncfBrowser, method: string, params: Record<string, unknown>): void {
		if (method === 'Runtime.bindingCalled') {
			this.#onBinding(active, params)
			return
		}
		if (method === 'Page.frameNavigated') {
			const url = topFrameUrl(params)
			if (url !== null) {
				active.url = url
				this.#emit('urlChangeEvent', { id: active.id, url })
			}
			return
		}
		if (method === 'Page.loadEventFired' && active.ready) {
			this.#emit('browserPageLoaded', { id: active.id, url: active.url })
		}
	}

	#onTargetClosed (active: ActiveSncfBrowser): void {
		if (!active.closeEmitted) {
			active.closeEmitted = true
			this.#emit('closeEvent', { id: active.id, url: active.url })
		}
		if (!active.closing) {
			void this.#closeActive(active, false)
		}
	}

	async #attach (id: string, target: CdpClient, url: string): Promise<void> {
		const active: ActiveSncfBrowser = {
			id,
			target,
			url,
			closing: false,
			closeEmitted: false,
			ready: false,
			removeEvent: () => undefined,
			removeClose: () => undefined,
		}
		this.#active = active
		active.removeEvent = target.onEvent((method, params) => this.#onPageEvent(active, method, params))
		active.removeClose = target.onClose(() => this.#onTargetClosed(active))
		await target.command('Runtime.enable', {})
		await target.command('Page.enable', {})
		await target.command('Runtime.addBinding', { name: SNCF_BINDING })
		const ready = await waitForSncfWarmPage(target)
		active.url = ready.url
		active.ready = true
		this.#emit('urlChangeEvent', { id, url: ready.url })
		this.#emit('browserPageLoaded', { id, url: ready.url })
		if (this.#trace) {
			process.stdout.write(`[sncf-android] hidden same-origin session ready datadome=` +
				`${ready.hasDatadome ? 'present' : 'not-visible'}\n`)
		}
	}

	async openWebView (options: AndroidSncfWarmBrowserOptions): Promise<{ id: string }> {
		if (this.#active || !validAndroidSncfWarmBrowserOptions(options)) {
			throw new Error('Invalid SNCF Android warm-browser options')
		}
		const id = parseOpenedId(await evaluatedString(this.#main, capgoOpenExpression({ ...options })))
		let target: CdpClient | null = null
		try {
			const found = await sncfPageTarget(this.#port)
			target = await CdpClient.connect(found.debuggerUrl)
			await this.#attach(id, target, found.url)
			return { id }
		} catch (error) {
			await target?.close().catch(() => undefined)
			await evaluatedString(this.#main, capgoCloseExpression(id)).catch(() => undefined)
			throw error
		}
	}

	async executeScript (options: { id: string, code: string }): Promise<void> {
		const active = this.#active
		if (!active || active.id !== options.id || active.closing || !validSncfScript(options.code)) {
			throw new Error('Invalid SNCF Android same-origin script')
		}
		const result = await active.target.command('Runtime.evaluate', {
			expression: sameOriginScript(options.code),
			returnByValue: true,
		})
		if (result.exceptionDetails) {
			throw new Error('SNCF Android same-origin script failed')
		}
	}

	async show (): Promise<void> {
		throw new Error('SNCF benchmark warm browser cannot be shown')
	}

	async close (options: { id: string }): Promise<unknown> {
		const active = this.#active
		if (active?.id === options.id) {
			await this.#closeActive(active, false)
		}
		return null
	}

	addListener (
		eventName: 'urlChangeEvent' | 'closeEvent',
		listener: (event: { id?: string, url: string }) => void,
	): Promise<PluginListenerHandle>
	addListener (
		eventName: 'browserPageLoaded',
		listener: (event: { id?: string, url?: string }) => void,
	): Promise<PluginListenerHandle>
	addListener (
		eventName: 'messageFromWebview',
		listener: (event: { id?: string, detail?: Record<string, unknown> }) => void,
	): Promise<PluginListenerHandle>
	addListener (
		eventName: SncfBrowserEventName,
		listener: (event: never) => void,
	): Promise<PluginListenerHandle> {
		const listeners = this.#listeners.get(eventName) ?? new Set()
		listeners.add(listener as (event: SncfBrowserEvent) => void)
		this.#listeners.set(eventName, listeners)
		return Promise.resolve({
			remove: async () => {
				listeners.delete(listener as (event: SncfBrowserEvent) => void)
			},
		})
	}

	async shutdown (): Promise<void> {
		const active = this.#active
		if (active) {
			await this.#closeActive(active, false)
		}
		this.#listeners.clear()
	}
}
