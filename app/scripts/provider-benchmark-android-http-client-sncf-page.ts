import type { CdpClient } from './provider-benchmark-android-http-client-cdp.js'
import { evaluatedString } from './provider-benchmark-android-http-client-cdp.js'
import { delay, plainObject } from './provider-benchmark-android-http-client-device.js'
import { SNCF_ORIGIN, SNCF_WARM_URL, warmSncfUrl } from './provider-benchmark-android-http-client-targets.js'

const SNCF_BFF_ENDPOINT = `${SNCF_ORIGIN}/bff/api/v1/itineraries`
export const SNCF_BINDING = '__bahnsparerSncfBenchmarkMessage'
const SAFE_BROWSER_ID = /^[A-Za-z0-9._:-]{1,200}$/
const MAX_SNCF_SCRIPT_BYTES = 256 * 1024
const MAX_SNCF_MESSAGE_BYTES = 3 * 1024 * 1024
const PURCHASE_OR_INTERACTION = /(?:cart|basket|order|payment|purchase|hold|checkout|login|[.]click\s*\()/i
const WARM_PAGE_ATTEMPTS = 80
const WARM_PAGE_POLL_MS = 250
const WARM_PAGE_SETTLE_MS = 1500

interface WarmPageState {
	url: string
	hasDatadome: boolean
}

const WARM_STATE_EXPRESSION = `JSON.stringify({url:location.href,ready:document.readyState,` +
	`hasDatadome:document.cookie.split(';').some(value=>value.trim().startsWith('datadome='))})`

const readWarmState = async (target: CdpClient): Promise<Record<string, unknown> | null> => {
	const value = await evaluatedString(target, WARM_STATE_EXPRESSION)
	try {
		const state = JSON.parse(value) as unknown
		return plainObject(state) ? state : null
	} catch {
		return null
	}
}

const settledWarmState = (state: Record<string, unknown>): WarmPageState | null => {
	if (!warmSncfUrl(state.url) || state.ready !== 'complete' || typeof state.hasDatadome !== 'boolean') {
		return null
	}
	return { url: state.url, hasDatadome: state.hasDatadome }
}

export const waitForSncfWarmPage = async (target: CdpClient): Promise<WarmPageState> => {
	let lastUrl = SNCF_WARM_URL
	for (let attempt = 0; attempt < WARM_PAGE_ATTEMPTS; attempt += 1) {
		const state = await readWarmState(target).catch(() => null)
		if (typeof state?.url === 'string') {
			lastUrl = state.url
		}
		const settled = state ? settledWarmState(state) : null
		if (settled) {
			await delay(WARM_PAGE_SETTLE_MS)
			return settled
		}
		await delay(WARM_PAGE_POLL_MS)
	}
	const where = warmSncfUrl(lastUrl) ? 'the official page' : 'an allowed URL'
	throw new Error(`SNCF warm page did not settle on ${where}`)
}

export const capgoOpenExpression = (options: Record<string, unknown>): string => {
	const encoded = Buffer.from(JSON.stringify(options), 'utf8').toString('base64')
	return `(async()=>{const options=JSON.parse(new TextDecoder().decode(Uint8Array.from(` +
		`atob('${encoded}'),char=>char.charCodeAt(0))));` +
		`return JSON.stringify(await globalThis.Capacitor.Plugins.CapgoInAppBrowser.openWebView(options));})()`
}

export const capgoCloseExpression = (id: string): string =>
	`(async()=>{await globalThis.Capacitor.Plugins.CapgoInAppBrowser.close({id:${JSON.stringify(id)}});` +
	`return 'closed';})()`

export const parseOpenedId = (openedValue: string): string => {
	let opened: unknown
	try {
		opened = JSON.parse(openedValue) as unknown
	} catch {
		throw new Error('Invalid SNCF Android warm-browser response')
	}
	if (!plainObject(opened) || typeof opened.id !== 'string' || !SAFE_BROWSER_ID.test(opened.id)) {
		throw new Error('Invalid SNCF Android warm-browser identifier')
	}
	return opened.id
}

const requiredScriptMarkers = (code: string): boolean =>
	code.includes(SNCF_BFF_ENDPOINT) &&
	code.includes("credentials:'include'") &&
	code.includes("providerId:'sncf'")

/** Only the existing read-only BFF fallback script may run in the warm page. */
export const validSncfScript = (code: string): boolean =>
	Buffer.byteLength(code, 'utf8') <= MAX_SNCF_SCRIPT_BYTES &&
	requiredScriptMarkers(code) &&
	!PURCHASE_OR_INTERACTION.test(code)

export const bindingMessage = (params: Record<string, unknown>): Record<string, unknown> | null => {
	const payload = params.payload
	if (params.name !== SNCF_BINDING || typeof payload !== 'string' ||
		Buffer.byteLength(payload, 'utf8') > MAX_SNCF_MESSAGE_BYTES) {
		return null
	}
	try {
		const message = JSON.parse(payload) as unknown
		return plainObject(message) ? message : null
	} catch {
		return null
	}
}

export const traceSameOriginResponse = (detail: Record<string, unknown>): void => {
	const kind = typeof detail.kind === 'string' ? ` ${detail.kind}` : ''
	const status = Number.isSafeInteger(detail.status) ? ` ${String(detail.status)}` : ''
	const bytes = typeof detail.body === 'string' ? ` ${Buffer.byteLength(detail.body, 'utf8')} bytes` : ''
	process.stdout.write(`[sncf-android] same-origin response${kind}${status}${bytes}\n`)
}

export const topFrameUrl = (params: Record<string, unknown>): string | null => {
	const frame = plainObject(params.frame) ? params.frame : null
	if (!frame || frame.parentId !== undefined || typeof frame.url !== 'string') {
		return null
	}
	return frame.url
}

export const sameOriginScript = (code: string): string =>
	`void(()=>{const bridge=value=>globalThis[${JSON.stringify(SNCF_BINDING)}](` +
	`JSON.stringify(value));const window=new Proxy(globalThis,{get:(target,key)=>key==='mobileApp'` +
	`?{postMessage:bridge}:Reflect.get(target,key),set:(target,key,value)=>` +
	`Reflect.set(target,key,value,target)});${code}})()`
