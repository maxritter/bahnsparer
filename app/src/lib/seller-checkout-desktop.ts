import type { PluginListenerHandle } from '@capacitor/core'
import { snalltagetSearchValueKnown } from './operator-snalltaget-stations.js'
import type { SellerCheckoutBrowserClient } from './seller-checkout-runtime.js'

export const DESKTOP_CHECKOUT_IPC = Object.freeze({
	open: 'bahnsparer:seller-checkout-open',
	execute: 'bahnsparer:seller-checkout-execute',
	show: 'bahnsparer:seller-checkout-show',
	close: 'bahnsparer:seller-checkout-close',
	event: 'bahnsparer:seller-checkout-event',
	childMessage: 'bahnsparer:seller-checkout-child-message',
})

export const MAX_DESKTOP_CHECKOUT_URL_LENGTH = 8_192
export const MAX_DESKTOP_CHECKOUT_CODE_BYTES = 256 * 1024
export const MAX_DESKTOP_CHECKOUT_MESSAGE_BYTES = 256 * 1024

const CHECKOUT_ID = /^[a-f0-9]{32}$/
const CHECKOUT_CAPABILITY = /^[a-f0-9]{64}$/
const CD_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAV_ORIGIN = 'https://jegy.mav.hu'
const CD_ORIGIN = 'https://www.cd.cz'
const OEBB_ORIGIN = 'https://shop.oebbtickets.at'
const EUROPEAN_SLEEPER_ORIGIN = 'https://booking.europeansleeper.eu'
const SNALLTAGET_ORIGIN = 'https://boka.snalltaget.se'
const PKP_ORIGIN = 'https://ebilet.intercity.pl'

export type DesktopCheckoutProviderId =
	'mav' | 'cd' | 'oebb' | 'european-sleeper' | 'snalltaget' | 'pkp'
export type DesktopCheckoutMessageProviderId =
	DesktopCheckoutProviderId | 'cd-reservation' | 'mav-reservation'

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

export interface DesktopCheckoutMessageDetail {
	kind: string
	providerId: DesktopCheckoutMessageProviderId
	message?: string
	[key: string]: unknown
}

export const desktopCheckoutMessageMatchesProvider = (
	providerId: DesktopCheckoutProviderId,
	messageProviderId: DesktopCheckoutMessageProviderId,
): boolean => providerId === 'cd'
	? messageProviderId === 'cd' || messageProviderId === 'cd-reservation'
	: providerId === 'mav'
		? messageProviderId === 'mav' || messageProviderId === 'mav-reservation'
		: providerId === messageProviderId

export type DesktopCheckoutEvent =
	| { type: 'urlChangeEvent', id: string, url: string }
	| { type: 'browserPageLoaded', id: string, url?: string }
	| { type: 'closeEvent', id: string, url: string }
	| { type: 'messageFromWebview', id: string, detail: DesktopCheckoutMessageDetail }

interface DesktopSellerCheckoutBridge {
	openWebView (options: DesktopCheckoutOpenOptions): Promise<{ id: string }>
	executeScript (options: DesktopCheckoutExecuteOptions): Promise<void>
	show (options: DesktopCheckoutIdOptions): Promise<void>
	close (options: DesktopCheckoutIdOptions): Promise<unknown>
	onEvent (listener: (event: unknown) => void): void
}

const record = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

const exactKeys = (value: Record<string, unknown>, expected: readonly string[]): boolean => {
	const keys = Object.keys(value).sort((a, b) => a.localeCompare(b))
	const sortedExpected = [...expected].sort((a, b) => a.localeCompare(b))
	return keys.length === expected.length && keys.every((key, index) => key === sortedExpected[index])
}

const byteLength = (value: string): number => new TextEncoder().encode(value).byteLength

const safeHttpsUrl = (value: unknown): URL | null => {
	if (typeof value !== 'string' || value.length === 0 ||
		value.length > MAX_DESKTOP_CHECKOUT_URL_LENGTH) return null
	try {
		const url = new URL(value)
		if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
		return url
	} catch {
		return null
	}
}

const exactMavPage = (url: URL): boolean => {
	if (url.origin !== MAV_ORIGIN || url.hash) return false
	if (url.pathname === '/' && !url.search) return true
	if (url.pathname === '/jegy/szeretne-helyetfoglalni' && url.searchParams.size === 2 &&
		url.searchParams.get('step') === '2' &&
		url.searchParams.get('placeReservationNeeded') === 'false') return true
	if (url.pathname === '/jegy/ajanlatok' && url.searchParams.size === 1 &&
		url.searchParams.get('step') === '5') return true
	return url.pathname === '/bejelentkezes' && url.searchParams.size === 2 &&
		url.searchParams.get('ticketPurchaseInProgress') === 'true' &&
		url.searchParams.get('redirect') === '/jegy/ajanlatok?step=5'
}

const exactCdPage = (url: URL): boolean => {
	if (url.origin !== CD_ORIGIN || url.search || url.hash) return false
	if (url.pathname === '/en/spojeni-a-jizdenka/') return true
	if (url.pathname.startsWith('/en/spojeni-a-jizdenka/') &&
		CD_GUID.test(url.pathname.slice('/en/spojeni-a-jizdenka/'.length))) return true
	return [
		'/en/spojeni-a-jizdenka/spojeni-tam/',
		'/en/spojeni-a-jizdenka/volba-ceny/',
		'/en/spojeni-a-jizdenka/cesta/',
	].some(prefix => url.pathname.startsWith(prefix) && CD_GUID.test(url.pathname.slice(prefix.length)))
}

const exactOebbPage = (url: URL): boolean => url.origin === OEBB_ORIGIN && !url.search && !url.hash && [
	'/en/ticket', '/en/ticket/timetable', '/en/ticket/offer', '/en/ticket/offer/reservation',
].includes(url.pathname)

const exactEuropeanSleeperPage = (url: URL): boolean =>
	url.origin === EUROPEAN_SLEEPER_ORIGIN && !url.search && !url.hash &&
	(url.pathname === '/en' || url.pathname === '/en/fare-selection')

const exactSnalltagetPage = (url: URL): boolean =>
	url.origin === SNALLTAGET_ORIGIN && url.pathname === '/en' && !url.hash &&
	url.searchParams.size === 5 && url.searchParams.get('showBooking') === 'true' &&
	snalltagetSearchValueKnown(url.searchParams.get('from')) && snalltagetSearchValueKnown(url.searchParams.get('to')) &&
	url.searchParams.get('from') !== url.searchParams.get('to') &&
	url.searchParams.get('single') === 'true' &&
	/^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('date') ?? '')

const exactPkpPage = (url: URL): boolean => {
	if (url.origin !== PKP_ORIGIN || url.hash || ![
		'/polaczenia-miedzynarodowe', '/polaczenia-miedzynarodowe/wybormiejsc',
	].includes(url.pathname)) return false
	const allowed = new Set([
		'dwyj', 'swyj', 'sprzy', 'time', 'przy', 'sprzez', 'ticket100', 'ticket50', 'polbez',
	])
	if ([...url.searchParams.keys()].some(key => !allowed.has(key))) return false
	return /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('dwyj') ?? '') &&
		/^\d{7}$/.test(url.searchParams.get('swyj') ?? '') &&
		/^\d{7}$/.test(url.searchParams.get('sprzy') ?? '') &&
		/^\d{2}:\d{2}$/.test(url.searchParams.get('time') ?? '') &&
		url.searchParams.get('przy') === '0' && (url.searchParams.get('sprzez') ?? '') === '' &&
		url.searchParams.get('ticket100') === '1010' &&
		(url.searchParams.get('ticket50') ?? '') === '' && url.searchParams.get('polbez') === '0'
}

/** Resolve only the two measured official entry pages supported by the local flows. */
export const desktopCheckoutProviderForEntry = (value: unknown): DesktopCheckoutProviderId | null => {
	const url = safeHttpsUrl(value)
	if (!url) return null
	if (url.href === `${MAV_ORIGIN}/`) return 'mav'
	if (url.href === `${CD_ORIGIN}/en/spojeni-a-jizdenka/`) return 'cd'
	if (url.href === `${OEBB_ORIGIN}/en/ticket`) return 'oebb'
	if (url.href === `${EUROPEAN_SLEEPER_ORIGIN}/en`) return 'european-sleeper'
	if (exactSnalltagetPage(url)) return 'snalltaget'
	if (exactPkpPage(url) && url.pathname === '/polaczenia-miedzynarodowe') return 'pkp'
	return null
}

/** Keep preparation on exact flow pages; after reveal stay on that official origin. */
export const desktopCheckoutAllowsNavigation = (
	providerId: DesktopCheckoutProviderId,
	value: unknown,
	revealed: boolean,
): boolean => {
	const url = safeHttpsUrl(value)
	if (!url) return false
	const origin = providerId === 'mav' ? MAV_ORIGIN :
		providerId === 'cd' ? CD_ORIGIN :
			providerId === 'oebb' ? OEBB_ORIGIN :
				providerId === 'european-sleeper' ? EUROPEAN_SLEEPER_ORIGIN :
					providerId === 'snalltaget' ? SNALLTAGET_ORIGIN : PKP_ORIGIN
	if (url.origin !== origin) return false
	return revealed || (providerId === 'mav' ? exactMavPage(url) :
		providerId === 'cd' ? exactCdPage(url) :
			providerId === 'oebb' ? exactOebbPage(url) :
				providerId === 'european-sleeper' ? exactEuropeanSleeperPage(url) :
					providerId === 'snalltaget' ? exactSnalltagetPage(url) : exactPkpPage(url))
}

/** Whether one aborted SPA load may settle on this actual, still-hidden provider page. */
export const desktopCheckoutCanSettleAbortedLoad = (
	providerId: DesktopCheckoutProviderId,
	error: unknown,
	currentUrl: unknown,
): boolean => {
	const failure = record(error) ? error : null
	const aborted = failure?.code === 'ERR_ABORTED' || failure?.errno === -3 ||
		typeof failure?.message === 'string' && /ERR_ABORTED/.test(failure.message)
	return aborted && typeof currentUrl === 'string' && currentUrl.length > 0 &&
		desktopCheckoutAllowsNavigation(providerId, currentUrl, false)
}

/** Confirm the exact manual-checkout page reached after local preparation. */
export const desktopCheckoutIsReadyUrl = (
	providerId: DesktopCheckoutProviderId,
	value: unknown,
): boolean => {
	const url = safeHttpsUrl(value)
	if (!url) return false
	if (providerId === 'mav') {
		return url.origin === MAV_ORIGIN && !url.hash && url.pathname === '/bejelentkezes' &&
			url.searchParams.size === 2 && url.searchParams.get('ticketPurchaseInProgress') === 'true' &&
			url.searchParams.get('redirect') === '/jegy/ajanlatok?step=5'
	}
	if (providerId === 'oebb') {
		return exactOebbPage(url) &&
			(url.pathname === '/en/ticket/offer' || url.pathname === '/en/ticket/offer/reservation')
	}
	if (providerId === 'european-sleeper') {
		return exactEuropeanSleeperPage(url) && url.pathname === '/en/fare-selection'
	}
	if (providerId === 'snalltaget') return exactSnalltagetPage(url)
	if (providerId === 'pkp') {
		return exactPkpPage(url) && url.pathname === '/polaczenia-miedzynarodowe/wybormiejsc'
	}
	if (url.origin !== CD_ORIGIN || url.search || url.hash) return false
	const prefix = '/en/spojeni-a-jizdenka/cesta/'
	return url.pathname.startsWith(prefix) && CD_GUID.test(url.pathname.slice(prefix.length))
}

/** Validate the hidden-window command and reject unbounded headers, bodies or extra controls. */
export const validateDesktopCheckoutOpenOptions = (value: unknown): DesktopCheckoutOpenOptions => {
	if (!record(value)) throw new TypeError('invalid seller checkout open request')
	const expected = value.title === undefined
		? ['hidden', 'openBlankTargetInWebView', 'persistWebViewData', 'url']
		: ['hidden', 'openBlankTargetInWebView', 'persistWebViewData', 'title', 'url']
	if (!exactKeys(value, expected)) throw new TypeError('invalid seller checkout open request')
	if (desktopCheckoutProviderForEntry(value.url) === null || value.hidden !== true ||
		value.openBlankTargetInWebView !== true || typeof value.persistWebViewData !== 'boolean' ||
		value.title !== undefined && (typeof value.title !== 'string' || value.title.length < 1 ||
			value.title.length > 80 || /[\u0000-\u001f\u007f]/.test(value.title))) {
		throw new TypeError('invalid seller checkout open request')
	}
	return {
		url: value.url as string,
		...(typeof value.title === 'string' ? { title: value.title } : {}),
		hidden: true,
		persistWebViewData: value.persistWebViewData,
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

/** Validate trusted local JavaScript before it crosses into a provider page. */
export const validateDesktopCheckoutExecuteOptions = (value: unknown): DesktopCheckoutExecuteOptions => {
	if (!record(value) || !exactKeys(value, ['code', 'id'])) {
		throw new TypeError('invalid seller checkout script')
	}
	const { id } = validateDesktopCheckoutIdOptions({ id: value.id })
	if (typeof value.code !== 'string' || value.code.length === 0 ||
		byteLength(value.code) > MAX_DESKTOP_CHECKOUT_CODE_BYTES) {
		throw new TypeError('invalid seller checkout script')
	}
	return { id, code: value.code }
}

const messageProvider = (value: unknown): value is DesktopCheckoutMessageProviderId =>
	value === 'mav' || value === 'mav-reservation' || value === 'cd' ||
	value === 'cd-reservation' || value === 'oebb' || value === 'european-sleeper' ||
	value === 'snalltaget' || value === 'pkp'

const forbiddenProofKey = (value: unknown, depth = 0): boolean => {
	if (depth > 12) return true
	if (Array.isArray(value)) return value.some(item => forbiddenProofKey(item, depth + 1))
	if (!record(value)) return false
	return Object.entries(value).some(([key, child]) =>
		/(?:cookie|csrf|access.?token|refresh.?token|authorization|password|payment)/i.test(key) ||
		forbiddenProofKey(child, depth + 1))
}

const QUOTE_MESSAGE_KEYS: Readonly<Record<string, readonly string[]>> = {
	'bahnsparer-cd-quote-error': ['kind', 'message', 'providerId', 'requestId'],
	'bahnsparer-cd-fare-proof': ['kind', 'proof', 'providerId', 'requestId'],
	'bahnsparer-cd-selection-ready': ['kind', 'proof', 'providerId', 'requestId'],
	'bahnsparer-oebb-quote-ready': ['fares', 'kind', 'providerId', 'requestId'],
	'bahnsparer-oebb-quote-error': ['code', 'kind', 'providerId', 'requestId'],
}

const messageDetail = (value: unknown): DesktopCheckoutMessageDetail | null => {
	if (!record(value) || !messageProvider(value.providerId) || typeof value.kind !== 'string') return null
	if (value.kind === 'bahnsparer-seller-ready' || value.kind === 'bahnsparer-seller-error') {
		if (!exactKeys(value, value.kind === 'bahnsparer-seller-error'
			? ['kind', 'message', 'providerId'] : ['kind', 'providerId'])) return null
		if (value.kind === 'bahnsparer-seller-error' &&
			(typeof value.message !== 'string' || value.message.length === 0 || value.message.length > 240 ||
			/[\u0000-\u001f\u007f]/.test(value.message))) return null
		return value.kind === 'bahnsparer-seller-ready'
			? { kind: value.kind, providerId: value.providerId }
			: { kind: value.kind, providerId: value.providerId, message: value.message as string }
	}
	const expectedKeys = QUOTE_MESSAGE_KEYS[value.kind]
	if (!expectedKeys || !exactKeys(value, expectedKeys) ||
		typeof value.requestId !== 'string' || !CHECKOUT_ID.test(value.requestId) ||
		forbiddenProofKey(value)) return null
	if (value.kind.startsWith('bahnsparer-cd-') && value.providerId !== 'cd') return null
	if (value.kind.startsWith('bahnsparer-oebb-') && value.providerId !== 'oebb') return null
	if ('message' in value && (typeof value.message !== 'string' || value.message.length > 240)) return null
	if ('code' in value && (typeof value.code !== 'string' || value.code.length > 80)) return null
	return { ...value } as DesktopCheckoutMessageDetail
}

/** Authenticate and sanitize a one-use message from a sandboxed provider page. */
export const validateDesktopCheckoutChildMessage = (
	value: unknown,
	expectedCapabilities: ReadonlySet<string>,
): { capability: string, detail: DesktopCheckoutMessageDetail } | null => {
	if (!record(value) || !exactKeys(value, ['capability', 'message']) ||
		typeof value.capability !== 'string' || !CHECKOUT_CAPABILITY.test(value.capability) ||
		!expectedCapabilities.has(value.capability) || !record(value.message) ||
		!exactKeys(value.message, ['detail'])) return null
	let serialized: string
	try {
		serialized = JSON.stringify(value.message)
	} catch {
		return null
	}
	if (byteLength(serialized) > MAX_DESKTOP_CHECKOUT_MESSAGE_BYTES) return null
	const detail = messageDetail(value.message.detail)
	return detail ? { capability: value.capability, detail } : null
}

/** Bind local checkout code to an unguessable one-use child-preload capability. */
export const wrapDesktopCheckoutScript = (code: string, capability: string): string => {
	if (!CHECKOUT_CAPABILITY.test(capability)) throw new TypeError('invalid seller checkout capability')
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
			`\t\tget fetch() { return globalThis.fetch; },\n` +
			`\t\tset fetch(value) { globalThis.fetch = value; },\n` +
		`\t};\n${code}\n})()`
}

const checkoutEvent = (value: unknown): DesktopCheckoutEvent | null => {
	if (!record(value) || typeof value.type !== 'string' ||
		typeof value.id !== 'string' || !CHECKOUT_ID.test(value.id)) return null
	if (value.type === 'messageFromWebview') {
		const detail = messageDetail(value.detail)
		return detail ? { type: value.type, id: value.id, detail } : null
	}
	if (value.type === 'browserPageLoaded') {
		if (value.url !== undefined && safeHttpsUrl(value.url) === null) return null
		return typeof value.url === 'string'
			? { type: value.type, id: value.id, url: value.url }
			: { type: value.type, id: value.id }
	}
	if ((value.type === 'urlChangeEvent' || value.type === 'closeEvent') &&
		typeof value.url === 'string' && safeHttpsUrl(value.url)) {
		return { type: value.type, id: value.id, url: value.url }
	}
	return null
}

const availableBridge = (): DesktopSellerCheckoutBridge | null => {
	if (typeof window === 'undefined') return null
	const root = (window as unknown as {
		bahnsparerDesktop?: { sellerCheckout?: DesktopSellerCheckoutBridge }
	}).bahnsparerDesktop
	const bridge = root?.sellerCheckout
	if (!bridge || typeof bridge.openWebView !== 'function' ||
		typeof bridge.executeScript !== 'function' || typeof bridge.show !== 'function' ||
		typeof bridge.close !== 'function' || typeof bridge.onEvent !== 'function') return null
	return bridge
}

/** Adapt Electron's narrow preload bridge to the shared checkout runtime. */
export const createDesktopSellerCheckoutBrowserClient = (
	bridge: DesktopSellerCheckoutBridge | null = availableBridge(),
): SellerCheckoutBrowserClient | null => {
	if (!bridge) return null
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
		const event = checkoutEvent(value)
		if (!event) return
		const payload = event.type === 'messageFromWebview'
			? { id: event.id, detail: { ...event.detail } }
			: { id: event.id, url: event.url }
		for (const listener of listeners.get(event.type) ?? []) listener(payload)
	})

	const addListener = ((eventName: DesktopCheckoutEvent['type'], listener: Listener) => {
		listeners.get(eventName)?.add(listener)
		const handle: PluginListenerHandle = {
			remove: async () => { listeners.get(eventName)?.delete(listener) },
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
