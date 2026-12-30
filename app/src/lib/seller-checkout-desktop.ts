import type { PluginListenerHandle } from '@capacitor/core'
import type { SellerCheckoutBrowserClient } from './seller-checkout-runtime.js'
import {
	byteLength, CHECKOUT_CAPABILITY, CHECKOUT_ID, CONTROL_CHARACTER, exactKeys, record,
} from './seller-checkout-desktop-shared.js'
import { desktopCheckoutProviderForEntry } from './seller-checkout-desktop-pages.js'
import { parseDesktopCheckoutEvent, type DesktopCheckoutEvent } from './seller-checkout-desktop-events.js'

export {
	MAX_DESKTOP_CHECKOUT_URL_LENGTH,
	desktopCheckoutAllowsNavigation,
	desktopCheckoutCanSettleAbortedLoad,
	desktopCheckoutIsReadyUrl,
	desktopCheckoutProviderForEntry,
} from './seller-checkout-desktop-pages.js'
export type { DesktopCheckoutProviderId } from './seller-checkout-desktop-pages.js'
export {
	MAX_DESKTOP_CHECKOUT_MESSAGE_BYTES,
	desktopCheckoutMessageMatchesProvider,
	validateDesktopCheckoutChildMessage,
} from './seller-checkout-desktop-messages.js'
export type {
	DesktopCheckoutMessageDetail,
	DesktopCheckoutMessageProviderId,
} from './seller-checkout-desktop-messages.js'
export type { DesktopCheckoutEvent } from './seller-checkout-desktop-events.js'

export const DESKTOP_CHECKOUT_IPC = Object.freeze({
	open: 'bahnsparer:seller-checkout-open',
	execute: 'bahnsparer:seller-checkout-execute',
	show: 'bahnsparer:seller-checkout-show',
	close: 'bahnsparer:seller-checkout-close',
	event: 'bahnsparer:seller-checkout-event',
	childMessage: 'bahnsparer:seller-checkout-child-message',
})

export const MAX_DESKTOP_CHECKOUT_CODE_BYTES = 256 * 1024

const INVALID_OPEN_REQUEST = 'invalid seller checkout open request'
const INVALID_SCRIPT = 'invalid seller checkout script'

export interface DesktopCheckoutOpenOptions {
	url: string
	title?: string
	hidden: true
	persistWebViewData: boolean
	openBlankTargetInWebView: true
}

export interface DesktopCheckoutExecuteOptions {
	id: string
	code: string
}

export interface DesktopCheckoutIdOptions {
	id: string
}

interface DesktopSellerCheckoutBridge {
	openWebView (options: DesktopCheckoutOpenOptions): Promise<{ id: string }>
	executeScript (options: DesktopCheckoutExecuteOptions): Promise<void>
	show (options: DesktopCheckoutIdOptions): Promise<void>
	close (options: DesktopCheckoutIdOptions): Promise<unknown>
	onEvent (listener: (event: unknown) => void): void
}

const validTitleText = (title: string): boolean =>
	title.length >= 1 && title.length <= 80 && !CONTROL_CHARACTER.test(title)

const validTitle = (title: unknown): boolean =>
	title === undefined || (typeof title === 'string' && validTitleText(title))

const validOpenFlags = (value: Record<string, unknown>): boolean =>
	value.hidden === true && value.openBlankTargetInWebView === true

/** Validate the hidden-window command and reject unbounded headers, bodies or extra controls. */
export const validateDesktopCheckoutOpenOptions = (value: unknown): DesktopCheckoutOpenOptions => {
	if (!record(value)) {
		throw new TypeError(INVALID_OPEN_REQUEST)
	}
	const expected = value.title === undefined
		? ['hidden', 'openBlankTargetInWebView', 'persistWebViewData', 'url']
		: ['hidden', 'openBlankTargetInWebView', 'persistWebViewData', 'title', 'url']
	if (!exactKeys(value, expected)) {
		throw new TypeError(INVALID_OPEN_REQUEST)
	}
	const { persistWebViewData } = value
	if (desktopCheckoutProviderForEntry(value.url) === null || !validOpenFlags(value) ||
		typeof persistWebViewData !== 'boolean' || !validTitle(value.title)) {
		throw new TypeError(INVALID_OPEN_REQUEST)
	}
	return {
		url: value.url as string,
		...(typeof value.title === 'string' ? { title: value.title } : {}),
		hidden: true,
		persistWebViewData,
		openBlankTargetInWebView: true,
	}
}

/** Validate an opaque checkout-window identifier. */
export const validateDesktopCheckoutIdOptions = (value: unknown): DesktopCheckoutIdOptions => {
	if (!record(value) || !exactKeys(value, ['id']) ||
		typeof value.id !== 'string' || !CHECKOUT_ID.test(value.id)) {
		throw new TypeError('invalid seller checkout id')
	}
	return { id: value.id }
}

const validCode = (code: unknown): code is string =>
	typeof code === 'string' && code.length > 0 && byteLength(code) <= MAX_DESKTOP_CHECKOUT_CODE_BYTES

/** Validate trusted local JavaScript before it crosses into a provider page. */
export const validateDesktopCheckoutExecuteOptions = (value: unknown): DesktopCheckoutExecuteOptions => {
	if (!record(value) || !exactKeys(value, ['code', 'id'])) {
		throw new TypeError(INVALID_SCRIPT)
	}
	const { id } = validateDesktopCheckoutIdOptions({ id: value.id })
	if (!validCode(value.code)) {
		throw new TypeError(INVALID_SCRIPT)
	}
	return { id, code: value.code }
}

/** Bind local checkout code to an unguessable one-use child-preload capability. */
export const wrapDesktopCheckoutScript = (code: string, capability: string): string => {
	if (!CHECKOUT_CAPABILITY.test(capability)) {
		throw new TypeError('invalid seller checkout capability')
	}
	validateDesktopCheckoutExecuteOptions({ id: '0'.repeat(32), code })
	return `void (() => {\n` +
		`\tconst bridge = globalThis.bahnsparerCheckoutMessage;\n` +
		`\tconst postMessage = value => bridge.postMessage(${JSON.stringify(capability)}, value);\n` +
		`\tconst window = {\n` +
		`\t\tmobileApp: { postMessage },\n` +
		`\t\tget __bahnsparerMavStage() { return globalThis.__bahnsparerMavStage; },\n` +
		`\t\tset __bahnsparerMavStage(value) { globalThis.__bahnsparerMavStage = value; },\n` +
		`\t\tget __bahnsparerMavReservationStage() { return globalThis.__bahnsparerMavReservationStage; },\n` +
		`\t\tset __bahnsparerMavReservationStage(value) { globalThis.__bahnsparerMavReservationStage = value; },\n` +
		`\t\tget __bahnsparerCdReservation() { return globalThis.__bahnsparerCdReservation; },\n` +
		`\t\tset __bahnsparerCdReservation(value) { globalThis.__bahnsparerCdReservation = value; },\n` +
		`\t\tget __bahnsparerCdReservationReady() { return globalThis.__bahnsparerCdReservationReady; },\n` +
		`\t\tset __bahnsparerCdReservationReady(value) { globalThis.__bahnsparerCdReservationReady = value; },\n` +
		`\t\tget __bahnsparerCdSellerStage() { return globalThis.__bahnsparerCdSellerStage; },\n` +
		`\t\tset __bahnsparerCdSellerStage(value) { globalThis.__bahnsparerCdSellerStage = value; },\n` +
		`\t\tget __bahnsparerOebbQuote() { return globalThis.__bahnsparerOebbQuote; },\n` +
		`\t\tset __bahnsparerOebbQuote(value) { globalThis.__bahnsparerOebbQuote = value; },\n` +
		`\t\tget __bahnsparerOebbCheckout() { return globalThis.__bahnsparerOebbCheckout; },\n` +
		`\t\tset __bahnsparerOebbCheckout(value) { globalThis.__bahnsparerOebbCheckout = value; },\n` +
			`\t\tget __bahnsparerEuropeanSleeperStage() { return globalThis.__bahnsparerEuropeanSleeperStage; },\n` +
			`\t\tset __bahnsparerEuropeanSleeperStage(value) { globalThis.__bahnsparerEuropeanSleeperStage = value; },\n` +
			`\t\tget __bahnsparerEuropeanSleeperEntry() { return globalThis.__bahnsparerEuropeanSleeperEntry; },\n` +
			`\t\tset __bahnsparerEuropeanSleeperEntry(value) { globalThis.__bahnsparerEuropeanSleeperEntry = value; },\n` +
		`\t\tget __bahnsparerEuropeanSleeperReady() { return globalThis.__bahnsparerEuropeanSleeperReady; },\n` +
		`\t\tset __bahnsparerEuropeanSleeperReady(value) { globalThis.__bahnsparerEuropeanSleeperReady = value; },\n` +
		`\t\tget __bahnsparerSnalltagetFlow() { return globalThis.__bahnsparerSnalltagetFlow; },\n` +
		`\t\tset __bahnsparerSnalltagetFlow(value) { globalThis.__bahnsparerSnalltagetFlow = value; },\n` +
			`\t\tget __bahnsparerPkpExact() { return globalThis.__bahnsparerPkpExact; },\n` +
			`\t\tset __bahnsparerPkpExact(value) { globalThis.__bahnsparerPkpExact = value; },\n` +
			`\t\tget __bahnsparerPkpNetwork() { return globalThis.__bahnsparerPkpNetwork; },\n` +
			`\t\tset __bahnsparerPkpNetwork(value) { globalThis.__bahnsparerPkpNetwork = value; },\n` +
			`\t\tget __bahnsparerTrenitaliaStage() { return globalThis.__bahnsparerTrenitaliaStage; },\n` +
			`\t\tset __bahnsparerTrenitaliaStage(value) { globalThis.__bahnsparerTrenitaliaStage = value; },\n` +
			`\t\tget __bahnsparerTrenitaliaCheckout() { return globalThis.__bahnsparerTrenitaliaCheckout; },\n` +
			`\t\tset __bahnsparerTrenitaliaCheckout(value) { globalThis.__bahnsparerTrenitaliaCheckout = value; },\n` +
			`\t\tget fetch() { return globalThis.fetch; },\n` +
			`\t\tset fetch(value) { globalThis.fetch = value; },\n` +
		`\t};\n${code}\n})()`
}

const BRIDGE_METHODS = ['openWebView', 'executeScript', 'show', 'close', 'onEvent'] as const

/** The renderer window this module reads; absent outside the Electron renderer. */
interface DesktopSellerCheckoutWindow {
	bahnsparerDesktop?: { sellerCheckout?: DesktopSellerCheckoutBridge }
}

const availableBridge = (): DesktopSellerCheckoutBridge | null => {
	const desktopWindow = globalThis.window as unknown as DesktopSellerCheckoutWindow | undefined
	if (desktopWindow === undefined) {
		return null
	}
	const bridge = desktopWindow.bahnsparerDesktop?.sellerCheckout
	if (!bridge || !BRIDGE_METHODS.every(method => typeof bridge[method] === 'function')) {
		return null
	}
	return bridge
}

/** Adapt Electron's narrow preload bridge to the shared checkout runtime. */
export const createDesktopSellerCheckoutBrowserClient = (
	bridge: DesktopSellerCheckoutBridge | null = availableBridge(),
): SellerCheckoutBrowserClient | null => {
	if (!bridge) {
		return null
	}
	type Listener = (event: {
		id?: string
		url?: string
		detail?: Record<string, unknown>
	}) => void
	const listeners = new Map<DesktopCheckoutEvent['type'], Set<Listener>>([
		['urlChangeEvent', new Set()],
		['browserPageLoaded', new Set()],
		['closeEvent', new Set()],
		['messageFromWebview', new Set()],
	])
	bridge.onEvent(value => {
		const event = parseDesktopCheckoutEvent(value)
		if (!event) {
			return
		}
		const payload = event.type === 'messageFromWebview'
			? { id: event.id, detail: { ...event.detail } }
			: { id: event.id, url: event.url }
		for (const listener of listeners.get(event.type) ?? []) {
			listener(payload)
		}
	})

	const addListener = ((eventName: DesktopCheckoutEvent['type'], listener: Listener) => {
		listeners.get(eventName)?.add(listener)
		const handle: PluginListenerHandle = {
			remove: async () => {
				listeners.get(eventName)?.delete(listener)
			},
		}
		return Promise.resolve(handle)
	}) as SellerCheckoutBrowserClient['addListener']

	return {
		openWebView: options => bridge.openWebView(options as DesktopCheckoutOpenOptions),
		executeScript: options => bridge.executeScript(options),
		show: options => bridge.show(options),
		close: options => bridge.close(options),
		addListener,
	}
}

/** The Electron checkout client, or null in browser and Capacitor runtimes. */
export const desktopSellerCheckoutBrowserClient = (): SellerCheckoutBrowserClient | null =>
	createDesktopSellerCheckoutBrowserClient()
