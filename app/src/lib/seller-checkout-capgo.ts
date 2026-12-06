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

type CheckoutEventName = 'urlChangeEvent' | 'browserPageLoaded' | 'closeEvent' | 'messageFromWebview'
type CheckoutEvent = { id?: string, url?: string, detail?: Record<string, unknown> }
type CheckoutListener = (event: CheckoutEvent) => void
type Capabilities = Map<string, Set<string>>
type WebviewMessage = { id?: string, detail?: unknown }

const MAX_CAPABILITIES_PER_VIEW = 8

const withinMessageLimit = (message: Record<string, unknown>): boolean => {
	let serialized: string
	try {
		serialized = JSON.stringify(message)
	} catch {
		return false
	}
	return new TextEncoder().encode(serialized).byteLength <= MAX_MESSAGE_BYTES
}

/** Accept one authenticated message per capability; anything else is dropped. */
const authenticatedMessage = (
	capabilities: Capabilities,
	event: WebviewMessage,
): { id: string, detail: Record<string, unknown> } | null => {
	if (!event.id || !record(event.detail)) {
		return null
	}
	const { capability, message } = event.detail
	if (typeof capability !== 'string' || !CAPABILITY.test(capability)) {
		return null
	}
	const allowed = capabilities.get(event.id)
	if (!allowed?.has(capability) || !record(message) || !withinMessageLimit(message)) {
		return null
	}
	allowed.delete(capability)
	return { id: event.id, detail: { ...message } }
}

const createListenerAdapter = (plugin: CapgoCheckoutPlugin, capabilities: Capabilities) => (
	eventName: CheckoutEventName,
	listener: CheckoutListener,
): Promise<PluginListenerHandle> => {
	if (eventName === 'messageFromWebview') {
		return plugin.addListener('messageFromWebview', event => {
			const accepted = authenticatedMessage(capabilities, event)
			if (accepted) {
				listener(accepted)
			}
		})
	}
	if (eventName === 'urlChangeEvent') {
		return plugin.addListener('urlChangeEvent', event => {
			listener({ id: event.id, url: event.url })
		})
	}
	if (eventName === 'browserPageLoaded') {
		return plugin.addListener('browserPageLoaded', event => {
			listener({ id: event.id })
		})
	}
	return plugin.addListener('closeEvent', event => {
		listener({ id: event.id, url: event.url })
	})
}

/** Grant a fresh capability, evicting the oldest ones beyond the per-view limit. */
const grantCapability = (capabilities: Capabilities, id: string): { allowed: Set<string>, capability: string } => {
	const capability = randomCapability()
	const allowed = capabilities.get(id) ?? new Set<string>()
	for (const oldest of [...allowed].slice(0, Math.max(0, allowed.size - MAX_CAPABILITIES_PER_VIEW + 1))) {
		allowed.delete(oldest)
	}
	allowed.add(capability)
	capabilities.set(id, allowed)
	return { allowed, capability }
}

/** Adapt Capgo's managed native WebView without exposing any broader browser API. */
export const createCapgoSellerCheckoutBrowserClient = (
	plugin: CapgoCheckoutPlugin = InAppBrowser,
): SellerCheckoutBrowserClient => {
	const capabilities: Capabilities = new Map()
	const addListener = createListenerAdapter(plugin, capabilities) as SellerCheckoutBrowserClient['addListener']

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
			const { allowed, capability } = grantCapability(capabilities, options.id)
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
