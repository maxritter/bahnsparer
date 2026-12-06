import {
	DEFAULT_POLL_ATTEMPTS, DEV_PACKAGE, POLL_INTERVAL_MS, delay, plainObject,
} from './provider-benchmark-android-http-client-device.js'

export const SNCF_ORIGIN = 'https://www.sncf-connect.com'
export const SNCF_WARM_URL = `${SNCF_ORIGIN}/en-en`
const PAGE_DEBUGGER_PATH = /^\/devtools\/page\/[A-F0-9]{32}$/
const MAX_DEBUGGER_JSON_BYTES = 256 * 1024
const DEBUGGER_FETCH_TIMEOUT_MS = 5000
const SNCF_TARGET_ATTEMPTS = 80

const hasUrlExtras = (url: URL): boolean =>
	Boolean(url.username || url.password || url.search || url.hash)

const boundedJson = async (url: string): Promise<unknown> => {
	const response = await fetch(url, { signal: AbortSignal.timeout(DEBUGGER_FETCH_TIMEOUT_MS) })
	if (!response.ok) {
		throw new Error('Android WebView debugger did not answer')
	}
	const source = await response.text()
	if (Buffer.byteLength(source, 'utf8') > MAX_DEBUGGER_JSON_BYTES) {
		throw new Error('Android WebView debugger response is too large')
	}
	try {
		return JSON.parse(source) as unknown
	} catch {
		throw new Error('Android WebView debugger returned invalid JSON')
	}
}

/** Poll `attempt` until it succeeds, rethrowing the last failure once every attempt failed. */
const retrying = async <T>(attempts: number, fallbackMessage: string, attempt: () => Promise<T>): Promise<T> => {
	let lastError: unknown = null
	for (let index = 0; index < attempts; index += 1) {
		try {
			return await attempt()
		} catch (error) {
			lastError = error
			await delay(POLL_INTERVAL_MS)
		}
	}
	throw lastError instanceof Error ? lastError : new Error(fallbackMessage)
}

/** A page debugger socket must stay on the forwarded loopback port. */
const localPageDebugger = (debuggerUrl: string, port: number): boolean => {
	const parsed = new URL(debuggerUrl)
	if (parsed.protocol !== 'ws:' || parsed.hostname !== '127.0.0.1' || parsed.port !== String(port)) {
		return false
	}
	return PAGE_DEBUGGER_PATH.test(parsed.pathname) && !hasUrlExtras(parsed)
}

const pageTargets = async (port: number): Promise<unknown[]> => {
	const targets = await boundedJson(`http://127.0.0.1:${port}/json/list`)
	if (!Array.isArray(targets)) {
		throw new TypeError('Android WebView target list is invalid')
	}
	return targets
}

const singleTarget = (
	targets: readonly unknown[],
	matches: (target: Record<string, unknown>) => boolean,
	ambiguousMessage: string,
): Record<string, unknown> => {
	const matching = targets.filter(value => plainObject(value) && value.type === 'page' && matches(value))
	const target = matching.length === 1 ? matching[0] : undefined
	if (!plainObject(target)) {
		throw new Error(ambiguousMessage)
	}
	return target
}

const bahnsparerPage = (target: Record<string, unknown>): boolean =>
	target.url === 'https://localhost/' && target.title === 'Bahnsparer'

/** Debugger URL of the development app's own page, after checking the WebView's package. */
export const pageTarget = (port: number): Promise<string> =>
	retrying(DEFAULT_POLL_ATTEMPTS, 'Bahnsparer page target is unavailable', async () => {
		const version = await boundedJson(`http://127.0.0.1:${port}/json/version`)
		if (!plainObject(version) || version['Android-Package'] !== DEV_PACKAGE) {
			throw new Error('Android WebView belongs to another package')
		}
		const target = singleTarget(await pageTargets(port), bahnsparerPage,
			'Bahnsparer development page target is ambiguous')
		const debuggerUrl = target.webSocketDebuggerUrl
		if (typeof debuggerUrl !== 'string') {
			throw new TypeError('Bahnsparer page debugger URL is missing')
		}
		if (!localPageDebugger(debuggerUrl, port)) {
			throw new Error('Bahnsparer page debugger URL is invalid')
		}
		return debuggerUrl
	})

/** The official SNCF English start page, without credentials, port, query or fragment. */
export const warmSncfUrl = (value: unknown): value is string => {
	if (typeof value !== 'string') {
		return false
	}
	try {
		const url = new URL(value)
		if (url.origin !== SNCF_ORIGIN || url.port || hasUrlExtras(url)) {
			return false
		}
		return url.pathname === '/en-en' || url.pathname === '/en-en/'
	} catch {
		return false
	}
}

export const sncfPageTarget = (port: number): Promise<{ url: string, debuggerUrl: string }> =>
	retrying(SNCF_TARGET_ATTEMPTS, 'SNCF warm page target is unavailable', async () => {
		const target = singleTarget(await pageTargets(port), value => warmSncfUrl(value.url),
			'SNCF warm page target is ambiguous')
		const debuggerUrl = target.webSocketDebuggerUrl
		if (typeof debuggerUrl !== 'string' || typeof target.url !== 'string') {
			throw new TypeError('SNCF warm page debugger URL is missing')
		}
		if (!localPageDebugger(debuggerUrl, port)) {
			throw new Error('SNCF warm page debugger URL is invalid')
		}
		return { url: target.url, debuggerUrl }
	})
