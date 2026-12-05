import {
	InAppBrowser, InvisibilityMode, type InAppBrowserPlugin,
} from '@capgo/capacitor-inappbrowser'
import type { PluginListenerHandle } from '@capacitor/core'
import type { SellerCheckoutBrowserClient } from './seller-checkout-runtime.js'

type CapgoCheckoutPlugin = Pick<
	InAppBrowserPlugin,
	'openWebView' | 'executeScript' | 'show' | 'close' | 'addListener'
>

const CAPABILITY = /^[a-f0-9]{64}$/
const MAX_MESSAGE_BYTES = 256 * 1024

const record = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

const randomCapability = (): string => {
	const bytes = new Uint8Array(32)
	globalThis.crypto.getRandomValues(bytes)
	return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

const wrapCapgoScript = (code: string, capability: string): string => `void(()=>{
	const bridge=globalThis.mobileApp;
	if(!bridge||typeof bridge.postMessage!=='function')throw new Error('checkout bridge unavailable');
	const authenticated={postMessage:value=>bridge.postMessage({detail:{
		capability:${JSON.stringify(capability)},message:value&&value.detail}})};
	const window=new Proxy(globalThis,{get:(target,key)=>key==='mobileApp'?authenticated:Reflect.get(target,key),
		set:(target,key,value)=>Reflect.set(target,key,value,target)});
	${code}
})()`

/** Adapt Capgo's managed native WebView without exposing any broader browser API. */
export const createCapgoSellerCheckoutBrowserClient = (
	plugin: CapgoCheckoutPlugin = InAppBrowser,
): SellerCheckoutBrowserClient => {
	const capabilities = new Map<string, Set<string>>()
	const addListener = ((
		eventName: 'urlChangeEvent' | 'browserPageLoaded' | 'closeEvent' | 'messageFromWebview',
		listener: (event: { id?: string, url?: string, detail?: Record<string, unknown> }) => void,
	): Promise<PluginListenerHandle> => {
		if (eventName === 'messageFromWebview') {
			return plugin.addListener('messageFromWebview', event => {
				if (!event.id || !record(event.detail)) return
				const capability = event.detail.capability
				const message = event.detail.message
				const allowed = typeof capability === 'string' ? capabilities.get(event.id) : null
				if (!CAPABILITY.test(typeof capability === 'string' ? capability : '') ||
					!allowed?.has(capability as string) || !record(message)) return
				let serialized: string
				try { serialized = JSON.stringify(message) } catch { return }
				if (new TextEncoder().encode(serialized).byteLength > MAX_MESSAGE_BYTES) return
				allowed.delete(capability as string)
				listener({ id: event.id, detail: { ...message } })
			})
		}
		if (eventName === 'urlChangeEvent') return plugin.addListener('urlChangeEvent', event => {
			listener({ id: event.id, url: event.url })
		})
		if (eventName === 'browserPageLoaded') return plugin.addListener('browserPageLoaded', event => {
			listener({ id: event.id })
		})
		return plugin.addListener('closeEvent', event => {
			listener({ id: event.id, url: event.url })
		})
	}) as SellerCheckoutBrowserClient['addListener']

	return {
		openWebView: async options => {
			// Automated provider pages must retain a real viewport while hidden.
			// In AWARE mode iOS attaches the WKWebView at 1x1, so responsive pages
			// can never reach the exact state that the trusted checkout script waits
			// for and the originating button appears inert for the whole timeout.
			const opened = await plugin.openWebView({
				...options,
				invisibilityMode: InvisibilityMode.FAKE_VISIBLE,
			})
			capabilities.set(opened.id, new Set())
			return opened
		},
		executeScript: async options => {
			const capability = randomCapability()
			const allowed = capabilities.get(options.id) ?? new Set<string>()
			while (allowed.size >= 8) {
				const oldest = allowed.values().next().value
				if (!oldest) break
				allowed.delete(oldest)
			}
			allowed.add(capability)
			capabilities.set(options.id, allowed)
			try {
				await plugin.executeScript({ ...options, code: wrapCapgoScript(options.code, capability) })
			} catch (error) {
				allowed.delete(capability)
				throw error
			}
		},
		show: options => plugin.show(options),
		close: async options => {
			capabilities.delete(options.id)
			return plugin.close(options)
		},
		addListener,
	}
}

export const capgoSellerCheckoutBrowserClient = createCapgoSellerCheckoutBrowserClient()
