import type { PluginListenerHandle } from '@capacitor/core'
import type { SellerCheckoutBrowserClient } from './seller-checkout-runtime.js'
import {
	SNCF_CONNECT_ITINERARIES_ENDPOINT, SNCF_CONNECT_PUBLIC_BFF_KEY,
	type SncfApiSession, type SncfApiSessionFactory,
} from './seller-sncf.js'
import type { TransportRequest, TransportResponse } from './types.js'

export const SNCF_DATADOME_ENDPOINT = 'https://api-js.datadome.co/js/'
export const SNCF_DATADOME_PUBLIC_SITE_KEY = '746B7C2640FFCBD6D2BEC599D9FB5F'
export const SNCF_DATADOME_TAG_VERSION = '5.9.2'

const SNCF_ORIGIN = 'https://www.sncf-connect.com'
const SNCF_REFERER = `${SNCF_ORIGIN}/en-en/`
const SNCF_WARM_URL = `${SNCF_ORIGIN}/en-en`
const DEFAULT_SESSION_TTL_MS = 10 * 60_000
const DEFAULT_BROWSER_TIMEOUT_MS = 20_000
const MAX_DATADOME_RESPONSE_BYTES = 32_000
const MAX_BFF_REQUEST_BYTES = 96_000
const MAX_BFF_RESPONSE_BYTES = 2_000_000
const MAX_COOKIE_BYTES = 4_096
const COOKIE_VALUE = /^[A-Za-z0-9._~-]{20,4090}$/
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/
const SESSION_TOKEN = /^[a-f0-9]{64}$/

const BFF_HEADERS: Readonly<Record<string, string>> = {
	accept: 'application/json, text/plain, */*',
	'accept-language': 'en-GB,en;q=0.9',
	'content-type': 'application/json',
	origin: SNCF_ORIGIN,
	referer: SNCF_REFERER,
	'x-api-env': 'production',
	'x-bff-key': SNCF_CONNECT_PUBLIC_BFF_KEY,
	'x-client-app-id': 'front-web',
	'x-client-channel': 'web',
	'x-market-locale': 'en_EN',
}

/** Actual browser values used for the anonymous SNCF DataDome telemetry call. */
export interface SncfRuntimeTelemetry {
	userAgent: string
	language: string
	hardwareConcurrency: number | null
	deviceMemoryGb: number | null
	outerWidth: number
	outerHeight: number
	screenWidth: number
	screenHeight: number
	availableWidth: number
	availableHeight: number
	colorDepth: number
	devicePixelRatio: number
	timezone: string
	timezoneOffsetMinutes: number
	vendor: string
	cookieEnabled: boolean
	sessionStorageAvailable: boolean
	localStorageAvailable: boolean
	indexedDbAvailable: boolean
}

/** Platform-native request boundary; Electron session.fetch or Capacitor fetch can implement it. */
export interface SncfPlatformRequest extends TransportRequest {
	/** Electron must pass this as RequestInit.referrer instead of a forbidden Referer header. */
	referrer: string
}

export interface SncfPlatformRequestBoundary {
	request (request: SncfPlatformRequest): Promise<TransportResponse>
}

export interface SncfDirectApiSessionFactoryOptions {
	platform: SncfPlatformRequestBoundary
	telemetry: () => SncfRuntimeTelemetry
	now?: () => number
	sessionTtlMs?: number
}

export interface SncfSameOriginApiSessionFactoryOptions {
	client: SellerCheckoutBrowserClient
	now?: () => number
	randomBytes?: (length: number) => Uint8Array
	sessionTtlMs?: number
	timeoutMs?: number
}

export interface SncfResilientApiSessionFactoryOptions {
	direct: SncfApiSessionFactory
	sameOrigin: SncfApiSessionFactory
}

interface DatadomeCookie {
	header: string
	expiresAt: number
}

interface PendingBrowserRequest {
	id: string
	resolve: (response: TransportResponse) => void
	reject: (error: Error) => void
	timer: ReturnType<typeof setTimeout>
}

class SncfDirectUnavailableError extends Error {}

const byteLength = (value: string): number => new TextEncoder().encode(value).byteLength

const boundedTtl = (value: number): number => {
	if (!Number.isFinite(value) || value < 1_000 || value > 30 * 60_000) {
		throw new Error('Invalid SNCF session lifetime')
	}
	return value
}

const boundedTimeout = (value: number): number => {
	if (!Number.isFinite(value) || value < 1_000 || value > 60_000) {
		throw new Error('Invalid SNCF browser timeout')
	}
	return value
}

const safeText = (value: string, maximum: number): string | null => {
	const trimmed = value.trim()
	return trimmed.length > 0 && trimmed.length <= maximum && !CONTROL_CHARACTER.test(trimmed)
		? trimmed
		: null
}

const finiteInteger = (value: number | null, minimum: number, maximum: number): number | null =>
	value !== null && Number.isSafeInteger(value) && value >= minimum && value <= maximum ? value : null

const finiteNumber = (value: number, minimum: number, maximum: number): number | null =>
	Number.isFinite(value) && value >= minimum && value <= maximum ? value : null

const storageAvailable = (name: 'localStorage' | 'sessionStorage'): boolean => {
	try {
		const storage = globalThis[name]
		if (!storage) return false
		const key = `bahnsparer-sncf-${name}`
		storage.setItem(key, key)
		storage.removeItem(key)
		return true
	} catch {
		return false
	}
}

/** Read browser telemetry from the actual app WebView instead of inventing a fingerprint. */
export const collectSncfRuntimeTelemetry = (): SncfRuntimeTelemetry => {
	if (typeof navigator === 'undefined' || typeof screen === 'undefined') {
		throw new Error('SNCF browser telemetry is unavailable')
	}
	const extendedNavigator = navigator as Navigator & { deviceMemory?: number }
	const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
	return {
		userAgent: navigator.userAgent,
		language: navigator.language,
		hardwareConcurrency: Number.isSafeInteger(navigator.hardwareConcurrency)
			? navigator.hardwareConcurrency : null,
		deviceMemoryGb: typeof extendedNavigator.deviceMemory === 'number'
			? extendedNavigator.deviceMemory : null,
		outerWidth: globalThis.outerWidth,
		outerHeight: globalThis.outerHeight,
		screenWidth: screen.width,
		screenHeight: screen.height,
		availableWidth: screen.availWidth,
		availableHeight: screen.availHeight,
		colorDepth: screen.colorDepth,
		devicePixelRatio: globalThis.devicePixelRatio,
		timezone,
		timezoneOffsetMinutes: new Date().getTimezoneOffset(),
		vendor: navigator.vendor,
		cookieEnabled: navigator.cookieEnabled,
		sessionStorageAvailable: storageAvailable('sessionStorage'),
		localStorageAvailable: storageAvailable('localStorage'),
		indexedDbAvailable: typeof indexedDB !== 'undefined',
	}
}

const validatedTelemetry = (value: SncfRuntimeTelemetry): SncfRuntimeTelemetry => {
	const userAgent = safeText(value.userAgent, 512)
	const language = safeText(value.language, 32)
	const timezone = safeText(value.timezone, 80)
	const vendor = value.vendor.trim().length === 0 ? '' : safeText(value.vendor, 120)
	const hardwareConcurrency = finiteInteger(value.hardwareConcurrency, 1, 256)
	const deviceMemoryGb = value.deviceMemoryGb === null
		? null : finiteNumber(value.deviceMemoryGb, 0.1, 1_024)
	const dimensions = [
		value.outerWidth, value.outerHeight, value.screenWidth, value.screenHeight,
		value.availableWidth, value.availableHeight,
	]
	if (!userAgent || !language || !timezone || vendor === null ||
		value.hardwareConcurrency !== null && hardwareConcurrency === null ||
		value.deviceMemoryGb !== null && deviceMemoryGb === null ||
		dimensions.some(dimension => finiteInteger(dimension, 0, 100_000) === null) ||
		finiteInteger(value.colorDepth, 1, 128) === null ||
		finiteNumber(value.devicePixelRatio, 0.1, 32) === null ||
		finiteInteger(value.timezoneOffsetMinutes, -1_440, 1_440) === null) {
		throw new Error('Invalid SNCF runtime telemetry')
	}
	return { ...value, userAgent, language, timezone, vendor, hardwareConcurrency, deviceMemoryGb }
}

const formBody = (fields: Readonly<Record<string, string>>): string => Object.entries(fields)
	.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
	.join('&')

const datadomeRequest = (telemetry: SncfRuntimeTelemetry, now: number): SncfPlatformRequest => {
	const value = validatedTelemetry(telemetry)
	const jsData = {
		ua: value.userAgent,
		lg: value.language,
		hc: value.hardwareConcurrency,
		dvm: value.deviceMemoryGb,
		br_ow: value.outerWidth,
		br_oh: value.outerHeight,
		br_w: value.screenWidth,
		br_h: value.screenHeight,
		rs_w: value.availableWidth,
		rs_h: value.availableHeight,
		rs_cd: value.colorDepth,
		pr: value.devicePixelRatio,
		tz: value.timezoneOffsetMinutes,
		tzp: value.timezone,
		vnd: value.vendor,
		ckwa: String(value.cookieEnabled),
		str_ss: String(value.sessionStorageAvailable),
		str_ls: String(value.localStorageAvailable),
		str_idb: String(value.indexedDbAvailable),
		jset: Math.floor(now / 1_000),
	}
	return {
		url: SNCF_DATADOME_ENDPOINT,
		referrer: SNCF_REFERER,
		method: 'POST',
		headers: {
			Accept: 'application/json, text/plain, */*',
			'Accept-Language': `${value.language},en;q=0.8`,
			'Content-Type': 'application/x-www-form-urlencoded',
			Origin: SNCF_ORIGIN,
			Referer: SNCF_REFERER,
			'User-Agent': value.userAgent,
		},
		body: formBody({
			ddv: SNCF_DATADOME_TAG_VERSION,
			eventCounters: '[]',
			jsType: 'ch',
			ddk: SNCF_DATADOME_PUBLIC_SITE_KEY,
			request: '/',
			responsePage: 'origin',
			cid: 'null',
			Referer: SNCF_ORIGIN,
			jsData: JSON.stringify(jsData),
		}),
	}
}

const cookieExpiry = (attributes: readonly string[], now: number, ttlMs: number): number => {
	let declared = now + ttlMs
	for (const attribute of attributes) {
		const [rawName, ...rawValue] = attribute.split('=')
		const name = rawName?.trim().toLowerCase()
		const value = rawValue.join('=').trim()
		if (name === 'max-age' && /^\d{1,10}$/.test(value)) {
			const seconds = Number(value)
			if (seconds <= 0) return now
			declared = Math.min(declared, now + seconds * 1_000)
		}
		if (name === 'expires') {
			const parsed = Date.parse(value)
			if (Number.isFinite(parsed) && parsed <= now) return now
			if (Number.isFinite(parsed)) declared = Math.min(declared, parsed)
		}
	}
	return declared
}

const datadomeCookie = (body: string, now: number, ttlMs: number): DatadomeCookie | null => {
	if (byteLength(body) > MAX_DATADOME_RESPONSE_BYTES) return null
	let value: unknown
	try {
		value = JSON.parse(body)
	} catch {
		return null
	}
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
	const record = value as Record<string, unknown>
	if (record.status !== 200) return null
	const rawCookie = record.cookie
	if (typeof rawCookie !== 'string' || rawCookie.length > MAX_COOKIE_BYTES) return null
	const parts = rawCookie.split(';')
	const pair = parts.shift()?.trim() ?? ''
	const separator = pair.indexOf('=')
	if (separator < 1 || pair.slice(0, separator) !== 'datadome') return null
	const cookieValue = pair.slice(separator + 1)
	if (!COOKIE_VALUE.test(cookieValue)) return null
	const expiresAt = cookieExpiry(parts, now, ttlMs)
	if (expiresAt <= now) return null
	return { header: `datadome=${cookieValue}`, expiresAt }
}

const normalizedHeaders = (headers: Readonly<Record<string, string>>): Record<string, string> | null => {
	const normalized: Record<string, string> = {}
	for (const [name, value] of Object.entries(headers)) {
		const key = name.toLowerCase()
		if (normalized[key] !== undefined || BFF_HEADERS[key] === undefined || value !== BFF_HEADERS[key]) {
			return null
		}
		normalized[key] = value
	}
	return Object.keys(normalized).length === Object.keys(BFF_HEADERS).length ? normalized : null
}

const exactBffRequest = (request: TransportRequest): { body: string, headers: Record<string, string> } => {
	if (request.url !== SNCF_CONNECT_ITINERARIES_ENDPOINT || request.method !== 'POST' ||
		request.body === null || byteLength(request.body) > MAX_BFF_REQUEST_BYTES ||
		!normalizedHeaders(request.headers)) throw new Error('Invalid SNCF BFF request')
	let parsed: unknown
	try {
		parsed = JSON.parse(request.body)
	} catch {
		throw new Error('Invalid SNCF BFF body')
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		throw new Error('Invalid SNCF BFF body')
	}
	return { body: request.body, headers: { ...BFF_HEADERS } }
}

const validResponse = (response: TransportResponse): TransportResponse => {
	if (!Number.isSafeInteger(response.status) || response.status < 100 || response.status > 599 ||
		typeof response.body !== 'string' || byteLength(response.body) > MAX_BFF_RESPONSE_BYTES) {
		throw new Error('Invalid SNCF platform response')
	}
	return { status: response.status, body: response.body }
}

/** Direct DataDome + BFF session. The cookie never leaves this closure or the exact BFF request. */
export const createSncfDirectApiSessionFactory = ({
	platform,
	telemetry,
	now = Date.now,
	sessionTtlMs = DEFAULT_SESSION_TTL_MS,
}: SncfDirectApiSessionFactoryOptions): SncfApiSessionFactory => {
	const ttlMs = boundedTtl(sessionTtlMs)
	let active: SncfApiSession | null = null
	let factoryQueue = Promise.resolve()
	const platformRequest = async (request: SncfPlatformRequest): Promise<TransportResponse> => {
		try {
			return await platform.request(request)
		} catch {
			throw new SncfDirectUnavailableError('SNCF direct transport unavailable')
		}
	}
	const openSession = async (): Promise<SncfApiSession> => {
		const startedAt = now()
		const currentTelemetry = validatedTelemetry(telemetry())
		const response = await platformRequest(datadomeRequest(currentTelemetry, startedAt))
		if (response.status === 401 || response.status === 403) {
			throw new SncfDirectUnavailableError('SNCF telemetry access was rejected')
		}
		if (response.status !== 200) throw new Error('SNCF telemetry was rejected')
		const parsedCookie = datadomeCookie(response.body, startedAt, ttlMs)
		if (!parsedCookie) throw new Error('Invalid SNCF telemetry response')
		let cookie: string | null = parsedCookie.header
		let closed = false
		let queue = Promise.resolve()
		const run = async (request: TransportRequest): Promise<TransportResponse> => {
			if (closed || !cookie || parsedCookie.expiresAt <= now()) {
				throw new Error('SNCF session expired')
			}
			const exact = exactBffRequest(request)
			return validResponse(await platformRequest({
				url: SNCF_CONNECT_ITINERARIES_ENDPOINT,
				referrer: SNCF_REFERER,
				method: 'POST',
				headers: { ...exact.headers, Cookie: cookie, 'User-Agent': currentTelemetry.userAgent },
				body: exact.body,
			}))
		}
		return {
			mode: 'fingerprinted-direct',
			expiresAt: parsedCookie.expiresAt,
			request (request): Promise<TransportResponse> {
				const pending = queue.then(() => run(request))
				queue = pending.then(() => undefined, () => undefined)
				return pending
			},
			async close (): Promise<void> {
				closed = true
				cookie = null
				await queue
			},
		}
	}
	return {
		createSession (): Promise<SncfApiSession> {
			const creating = factoryQueue.then(async () => {
				if (active) await active.close().catch(() => undefined)
				active = await openSession()
				return active
			})
			factoryQueue = creating.then(() => undefined, () => undefined)
			return creating
		},
	}
}

const directAccessFailure = (response: TransportResponse): boolean =>
	response.status === 401 || response.status === 403

const directTransportFailure = (error: unknown): boolean =>
	error instanceof SncfDirectUnavailableError

/** Prefer the direct API, then remember one same-origin fallback after TLS or access rejection. */
export const createSncfResilientApiSessionFactory = ({
	direct,
	sameOrigin,
}: SncfResilientApiSessionFactoryOptions): SncfApiSessionFactory => {
	let preferSameOrigin = false
	let active: SncfApiSession | null = null
	let factoryQueue = Promise.resolve()
	const openSameOrigin = async (): Promise<SncfApiSession> => {
		const session = await sameOrigin.createSession()
		if (session.mode === 'same-origin-browser') return session
		await session.close().catch(() => undefined)
		throw new Error('Invalid SNCF same-origin session mode')
	}
	const open = async (): Promise<SncfApiSession> => {
		if (preferSameOrigin) return openSameOrigin()
		try {
			const session = await direct.createSession()
			if (session.mode === 'fingerprinted-direct') return session
			await session.close().catch(() => undefined)
			throw new Error('Invalid SNCF direct session mode')
		} catch (error) {
			if (!directTransportFailure(error)) throw error
			const session = await openSameOrigin()
			preferSameOrigin = true
			return session
		}
	}
	return {
		createSession (): Promise<SncfApiSession> {
			const creating = factoryQueue.then(async () => {
				const previous = active
				active = null
				if (previous) await previous.close().catch(() => undefined)
				let current = await open()
				let closed = false
				let switched = current.mode === 'same-origin-browser'
				let requestQueue = Promise.resolve()
				const switchToSameOrigin = async (): Promise<void> => {
					if (switched) return
					await current.close().catch(() => undefined)
					const replacement = await openSameOrigin()
					current = replacement
					switched = true
					preferSameOrigin = true
				}
				const run = async (request: TransportRequest): Promise<TransportResponse> => {
					if (closed) throw new Error('SNCF session expired')
					exactBffRequest(request)
					try {
						const response = await current.request(request)
						if (!switched && directAccessFailure(response)) {
							await switchToSameOrigin()
							return current.request(request)
						}
						return response
					} catch (error) {
						if (switched || !directTransportFailure(error)) throw error
						await switchToSameOrigin()
						return current.request(request)
					}
				}
				let wrapper: SncfApiSession
				wrapper = {
					get mode () { return current.mode },
					get expiresAt () { return current.expiresAt },
					request (request: TransportRequest): Promise<TransportResponse> {
						const pending = requestQueue.then(() => run(request))
						requestQueue = pending.then(() => undefined, () => undefined)
						return pending
					},
					async close (): Promise<void> {
						if (closed) return
						closed = true
						await requestQueue
						try {
							await current.close()
						} finally {
							if (active === wrapper) active = null
						}
					},
				}
				active = wrapper
				return wrapper
			})
			factoryQueue = creating.then(() => undefined, () => undefined)
			return creating
		},
	}
}

const randomToken = (randomBytes: (length: number) => Uint8Array): string => {
	const bytes = randomBytes(32)
	const token = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
	if (bytes.length !== 32 || !SESSION_TOKEN.test(token)) throw new Error('Invalid SNCF session token')
	return token
}

const defaultRandomBytes = (length: number): Uint8Array => {
	const bytes = new Uint8Array(length)
	globalThis.crypto.getRandomValues(bytes)
	return bytes
}

const warmUrl = (value: string): boolean => {
	try {
		const parsed = new URL(value)
		return parsed.origin === SNCF_ORIGIN && parsed.username === '' && parsed.password === '' &&
			parsed.search === '' && parsed.hash === '' &&
			(parsed.pathname === '/en-en' || parsed.pathname === '/en-en/')
	} catch {
		return false
	}
}

const scriptJson = (value: unknown): string => JSON.stringify(value)
	.replace(/</g, '\\u003c')
	.replace(/>/g, '\\u003e')
	.replace(/&/g, '\\u0026')
	.replace(/\u2028/g, '\\u2028')
	.replace(/\u2029/g, '\\u2029')

const browserFetchScript = (
	request: { body: string, headers: Record<string, string> },
	channel: string,
	requestId: string,
): string => `void(async()=>{\n` +
	`const send=detail=>window.mobileApp.postMessage({detail:{channel:${scriptJson(channel)},` +
	`providerId:'sncf',requestId:${scriptJson(requestId)},...detail}});\n` +
	`let stage='warmup';try{const pageDeadline=Date.now()+15000;while(document.readyState!=='complete'&&` +
	`Date.now()<pageDeadline)await new Promise(resolve=>setTimeout(resolve,100));` +
	`if(document.readyState!=='complete')throw new Error('warmup');` +
	`await new Promise(resolve=>setTimeout(resolve,2000));` +
	`const telemetry={ua:navigator.userAgent,lg:navigator.language,hc:navigator.hardwareConcurrency||null,` +
	`dvm:navigator.deviceMemory||null,br_ow:outerWidth,br_oh:outerHeight,br_w:screen.width,br_h:screen.height,` +
	`rs_w:screen.availWidth,rs_h:screen.availHeight,rs_cd:screen.colorDepth,pr:devicePixelRatio,` +
	`tz:new Date().getTimezoneOffset(),tzp:Intl.DateTimeFormat().resolvedOptions().timeZone,vnd:navigator.vendor,` +
	`ckwa:String(navigator.cookieEnabled),str_ss:String(typeof sessionStorage!=='undefined'),` +
	`str_ls:String(typeof localStorage!=='undefined'),str_idb:String(typeof indexedDB!=='undefined'),` +
	`jset:Math.floor(Date.now()/1000)};` +
	`stage='datadome';const ddBody=new URLSearchParams({ddv:${scriptJson(SNCF_DATADOME_TAG_VERSION)},eventCounters:'[]',` +
	`jsType:'ch',ddk:${scriptJson(SNCF_DATADOME_PUBLIC_SITE_KEY)},request:'/',responsePage:'origin',cid:'null',` +
	`Referer:${scriptJson(SNCF_ORIGIN)},jsData:JSON.stringify(telemetry)});` +
	`const ddResponse=await fetch(${scriptJson(SNCF_DATADOME_ENDPOINT)},{method:'POST',credentials:'omit',headers:{` +
	`Accept:'application/json, text/plain, */*','Content-Type':'application/x-www-form-urlencoded'},` +
	`body:ddBody.toString()});if(!ddResponse.ok)throw new Error('datadome');const dd=await ddResponse.json();` +
	`const rawCookie=dd&&dd.status===200&&typeof dd.cookie==='string'&&dd.cookie.length<=${MAX_COOKIE_BYTES}` +
	`?dd.cookie:'';const pair=rawCookie.split(';')[0].trim();` +
	`if(!/^datadome=[A-Za-z0-9._~-]{20,4090}$/.test(pair))throw new Error('datadome');` +
	`document.cookie=rawCookie;const cookieDeadline=Date.now()+15000;` +
	`while(!document.cookie.split(';').some(value=>value.trim().startsWith('datadome='))&&` +
	`Date.now()<cookieDeadline)await new Promise(resolve=>setTimeout(resolve,100));` +
	`if(!document.cookie.split(';').some(value=>value.trim().startsWith('datadome=')))` +
	`throw new Error('datadome');stage='bff';` +
	`const response=await fetch(${scriptJson(SNCF_CONNECT_ITINERARIES_ENDPOINT)},{` +
	`method:'POST',credentials:'include',headers:${scriptJson(request.headers)},body:${scriptJson(request.body)}});` +
	`const body=await response.text();if(new TextEncoder().encode(body).byteLength>` +
	`${MAX_BFF_RESPONSE_BYTES})throw new Error('response');` +
	`send({kind:'bahnsparer-sncf-session-response',status:response.status,body});` +
	`}catch(_){send({kind:'bahnsparer-sncf-session-error',stage});}})();`

const createBrowserSession = async (
	options: Required<Pick<SncfSameOriginApiSessionFactoryOptions, 'client' | 'now' | 'randomBytes'>> & {
		ttlMs: number
		timeoutMs: number
	},
): Promise<SncfApiSession> => {
	const { client, now, randomBytes, ttlMs, timeoutMs } = options
	const channel = randomToken(randomBytes)
	const expiresAt = now() + ttlMs
	const handles: PluginListenerHandle[] = []
	let activeId: string | null = null
	let currentUrl = SNCF_WARM_URL
	let closed = false
	let pending: PendingBrowserRequest | null = null
	let requestQueue = Promise.resolve()
	const queuedUrls: Array<{ id?: string, url: string }> = []
	const queuedLoads: Array<{ id?: string, url?: string }> = []
	const queuedCloses: Array<{ id?: string, url: string }> = []

	const rejectPending = (message: string): void => {
		const current = pending
		pending = null
		if (!current) return
		clearTimeout(current.timer)
		current.reject(new Error(message))
	}
	const removeHandles = async (): Promise<void> => {
		await Promise.all(handles.splice(0).map(handle => handle.remove().catch(() => undefined)))
	}
	const destroy = async (closeView: boolean): Promise<void> => {
		if (closed) return
		closed = true
		rejectPending('SNCF browser session closed')
		await removeHandles()
		if (closeView && activeId) await client.close({ id: activeId }).catch(() => undefined)
		activeId = null
	}

	await new Promise<void>((resolve, reject) => {
		let settled = false
		const timer = setTimeout(() => {
			if (settled) return
			settled = true
			void destroy(true).then(() => reject(new Error('SNCF browser warmup timed out')))
		}, timeoutMs)
		const fail = (message: string): void => {
			if (settled) return
			settled = true
			clearTimeout(timer)
			void destroy(true).then(() => reject(new Error(message)))
		}
		const ready = (): void => {
			if (settled || !activeId || !warmUrl(currentUrl)) return
			settled = true
			clearTimeout(timer)
			resolve()
		}
		const handleUrl = (event: { id?: string, url: string }): void => {
			if (settled && closed) return
			if (activeId !== null && event.id !== undefined && event.id !== activeId) return
			if (!warmUrl(event.url)) {
				if (!settled) fail('SNCF browser left its warm page')
				else void destroy(true)
				return
			}
			currentUrl = event.url
		}
		const handleLoaded = (event: { id?: string, url?: string }): void => {
			if (settled && closed) return
			if (activeId !== null && event.id !== undefined && event.id !== activeId) return
			const loadedUrl = event.url ?? currentUrl
			if (!warmUrl(loadedUrl)) {
				if (!settled) fail('SNCF browser left its warm page')
				else void destroy(true)
				return
			}
			currentUrl = loadedUrl
			ready()
		}
		const handleClose = (event: { id?: string, url: string }): void => {
			if (activeId !== null && event.id !== undefined && event.id !== activeId) return
			if (!settled) fail('SNCF browser session closed during warmup')
			else void destroy(false)
		}
		void (async () => {
		try {
			handles.push(await client.addListener('urlChangeEvent', event => {
				if (activeId === null) { queuedUrls.push(event); return }
				handleUrl(event)
			}))
			handles.push(await client.addListener('browserPageLoaded', event => {
				if (activeId === null) { queuedLoads.push(event); return }
				handleLoaded(event)
			}))
			handles.push(await client.addListener('closeEvent', event => {
				if (activeId === null) { queuedCloses.push(event); return }
				handleClose(event)
			}))
			handles.push(await client.addListener('messageFromWebview', event => {
				if (!activeId || event.id !== undefined && event.id !== activeId || !pending) return
				const detail = event.detail
				if (detail?.providerId !== 'sncf' || detail.channel !== channel || detail.requestId !== pending.id) return
				const current = pending
				pending = null
				clearTimeout(current.timer)
				if (detail.kind !== 'bahnsparer-sncf-session-response' ||
					!Number.isSafeInteger(detail.status) || typeof detail.body !== 'string') {
					current.reject(new Error('Invalid SNCF browser response'))
					return
				}
				try {
					current.resolve(validResponse({ status: detail.status as number, body: detail.body }))
				} catch (error) {
					current.reject(error instanceof Error ? error : new Error('Invalid SNCF browser response'))
				}
			}))
			const opened = await client.openWebView({
				url: SNCF_WARM_URL,
				hidden: true,
				persistWebViewData: true,
				openBlankTargetInWebView: true,
			})
			activeId = opened.id
			if (!safeText(activeId, 200)) { fail('Invalid SNCF browser id'); return }
			for (const event of queuedUrls.splice(0)) {
				if (event.id === activeId) handleUrl(event)
			}
			for (const event of queuedLoads.splice(0)) {
				if (event.id === activeId) handleLoaded(event)
			}
			for (const event of queuedCloses.splice(0)) {
				if (event.id === activeId) handleClose(event)
			}
		} catch (error) {
			fail(error instanceof Error ? error.message : 'SNCF browser warmup failed')
		}
		})()
	})

	const run = async (request: TransportRequest): Promise<TransportResponse> => {
		if (closed || !activeId || expiresAt <= now()) throw new Error('SNCF browser session expired')
		const exact = exactBffRequest(request)
		const requestId = randomToken(randomBytes)
		return new Promise<TransportResponse>((resolve, reject) => {
			const timer = setTimeout(() => {
				if (pending?.id !== requestId) return
				pending = null
				reject(new Error('SNCF browser request timed out'))
			}, timeoutMs)
			pending = { id: requestId, resolve, reject, timer }
			void client.executeScript({
				id: activeId as string,
				code: browserFetchScript(exact, channel, requestId),
			}).catch(error => {
				if (pending?.id === requestId) {
					pending = null
					clearTimeout(timer)
					reject(error instanceof Error ? error : new Error('SNCF browser request failed'))
				}
			})
		})
	}

	return {
		mode: 'same-origin-browser',
		expiresAt,
		request (request): Promise<TransportResponse> {
			const queued = requestQueue.then(() => run(request))
			requestQueue = queued.then(() => undefined, () => undefined)
			return queued
		},
		async close (): Promise<void> {
			await destroy(true)
			await requestQueue
		},
	}
}

/** Hidden same-origin fetch fallback; it never fills, clicks or opens checkout UI. */
export const createSncfSameOriginApiSessionFactory = ({
	client,
	now = Date.now,
	randomBytes = defaultRandomBytes,
	sessionTtlMs = DEFAULT_SESSION_TTL_MS,
	timeoutMs = DEFAULT_BROWSER_TIMEOUT_MS,
}: SncfSameOriginApiSessionFactoryOptions): SncfApiSessionFactory => {
	const ttlMs = boundedTtl(sessionTtlMs)
	const boundedBrowserTimeout = boundedTimeout(timeoutMs)
	let active: SncfApiSession | null = null
	let factoryQueue = Promise.resolve()
	return {
		createSession (): Promise<SncfApiSession> {
			const creating = factoryQueue.then(async () => {
				if (active) await active.close().catch(() => undefined)
				active = await createBrowserSession({
					client, now, randomBytes, ttlMs, timeoutMs: boundedBrowserTimeout,
				})
				return active
			})
			factoryQueue = creating.then(() => undefined, () => undefined)
			return creating
		},
	}
}
