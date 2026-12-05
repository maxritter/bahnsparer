import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import type { PluginListenerHandle } from '@capacitor/core'
import type { SellerCheckoutBrowserClient } from '../src/lib/seller-checkout-runtime.js'
import type { Transport, TransportRequest, TransportResponse } from '../src/lib/types.js'

const DEV_PACKAGE = 'de.bahnsparer.app.dev'
const PKP_ORIGIN = 'https://api-gateway.intercity.pl'
const PKP_PATHS = new Set([
	'/server/public/endpoint/Pociagi',
	'/server/public/endpoint/Sprzedaz',
])
const SNCF_ORIGIN = 'https://www.sncf-connect.com'
const SNCF_WARM_URL = `${SNCF_ORIGIN}/en-en`
const SNCF_BFF_ENDPOINT = `${SNCF_ORIGIN}/bff/api/v1/itineraries`
const SNCF_BINDING = '__bahnsparerSncfBenchmarkMessage'
const SAFE_BROWSER_ID = /^[A-Za-z0-9._:-]{1,200}$/
const MAX_SNCF_SCRIPT_BYTES = 256 * 1024
const MAX_SNCF_MESSAGE_BYTES = 3 * 1024 * 1024
const SAFE_SERIAL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const SAFE_COMPONENT = /^de[.]bahnsparer[.]app[.]dev\/[A-Za-z0-9._$]+$/
const MAX_ADB_OUTPUT_BYTES = 1024 * 1024
const MAX_REQUEST_BODY_BYTES = 512 * 1024
const MAX_RESPONSE_BODY_BYTES = 2 * 1024 * 1024
const MAX_CDP_MESSAGE_BYTES = 8 * 1024 * 1024
const CDP_TIMEOUT_MS = 45_000

interface CdpResponse {
	id?: number
	result?: Record<string, unknown>
	error?: unknown
}

interface CdpPending {
	resolve: (value: Record<string, unknown>) => void
	reject: (error: Error) => void
	timer: ReturnType<typeof setTimeout>
}

interface AndroidHttpClientOptions {
	serial: string
	adbPath?: string
	trace?: boolean
}

interface AndroidSncfWarmBrowserOptions {
	url: string
	hidden: boolean
	persistWebViewData: boolean
	openBlankTargetInWebView: boolean
}

/** Match the production SNCF same-origin session, including its DOM storage. */
export const validAndroidSncfWarmBrowserOptions = (
	options: AndroidSncfWarmBrowserOptions,
): boolean => options.url === SNCF_WARM_URL && options.hidden === true &&
	options.persistWebViewData === true && options.openBlankTargetInWebView === true

export interface AndroidHttpTransportBridge {
	transport: Transport
	close (): Promise<void>
}

export interface AndroidSncfBrowserBridge {
	client: SellerCheckoutBrowserClient
	close (): Promise<void>
}

const delay = (milliseconds: number): Promise<void> =>
	new Promise(resolveDelay => setTimeout(resolveDelay, milliseconds))

const sdkAdbPath = (): string => {
	const sdkRoot = process.env.ANDROID_SDK_ROOT ?? process.env.ANDROID_HOME
	if (!sdkRoot) throw new Error('Android SDK path is not configured')
	return resolve(sdkRoot, 'platform-tools', 'adb')
}

const runAdb = (
	adbPath: string,
	serial: string,
	args: readonly string[],
	timeoutMs = 15_000,
): Promise<string> => new Promise((resolveOutput, reject) => {
	execFile(adbPath, ['-s', serial, ...args], {
		encoding: 'utf8',
		maxBuffer: MAX_ADB_OUTPUT_BYTES,
		timeout: timeoutMs,
	}, (error, stdout) => {
		if (error) {
			reject(new Error(`Android device command failed: ${args[0] ?? 'unknown'}`))
			return
		}
		resolveOutput(stdout.replace(/\r/g, ''))
	})
})

const boundedJson = async (url: string): Promise<unknown> => {
	const response = await fetch(url, { signal: AbortSignal.timeout(5_000) })
	if (!response.ok) throw new Error('Android WebView debugger did not answer')
	const source = await response.text()
	if (Buffer.byteLength(source, 'utf8') > 256 * 1024) {
		throw new Error('Android WebView debugger response is too large')
	}
	try {
		return JSON.parse(source) as unknown
	} catch {
		throw new Error('Android WebView debugger returned invalid JSON')
	}
}

const plainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

const launchDevPackage = async (adbPath: string, serial: string): Promise<number> => {
	if (await runAdb(adbPath, serial, ['get-state']) !== 'device\n') {
		throw new Error(`Android device ${serial} is not ready`)
	}
	const packages = (await runAdb(adbPath, serial, [
		'shell', 'pm', 'list', 'packages', '--user', '0', DEV_PACKAGE,
	])).trim().split('\n').filter(Boolean)
	if (packages.length !== 1 || packages[0] !== `package:${DEV_PACKAGE}`) {
		throw new Error('Bahnsparer development package is not installed')
	}
	const activityLines = (await runAdb(adbPath, serial, [
		'shell', 'cmd', 'package', 'resolve-activity', '--brief',
		'-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', DEV_PACKAGE,
	])).trim().split('\n').filter(line => line.startsWith(`${DEV_PACKAGE}/`))
	if (activityLines.length !== 1 || !SAFE_COMPONENT.test(activityLines[0] as string)) {
		throw new Error('Bahnsparer development launcher activity is ambiguous')
	}
	const component = activityLines[0] as string
	const launched = await runAdb(adbPath, serial, [
		'shell', 'am', 'start', '-W', '-n', component,
	], 30_000)
	if (!/^Status: ok$/m.test(launched) || !launched.includes(`Activity: ${component}`)) {
		throw new Error('Bahnsparer development package did not launch')
	}
	for (let attempt = 0; attempt < 20; attempt += 1) {
		const values = (await runAdb(adbPath, serial, ['shell', 'pidof', DEV_PACKAGE]))
			.trim().split(/\s+/).filter(Boolean)
		if (values.length === 1 && /^[1-9]\d{0,9}$/.test(values[0] as string)) return Number(values[0])
		await delay(250)
	}
	throw new Error('Bahnsparer development process is not running')
}

const webViewSocket = async (adbPath: string, serial: string, pid: number): Promise<string> => {
	const expected = `webview_devtools_remote_${pid}`
	for (let attempt = 0; attempt < 20; attempt += 1) {
		const sockets = (await runAdb(adbPath, serial, ['shell', 'cat', '/proc/net/unix']))
			.split('\n').flatMap(line => line.includes(`@${expected}`) ? [expected] : [])
		if (sockets.length === 1) return expected
		if (sockets.length > 1) throw new Error('Bahnsparer development WebView socket is ambiguous')
		await delay(250)
	}
	throw new Error('Bahnsparer development WebView debugger is unavailable')
}

const forwardWebView = async (adbPath: string, serial: string, socket: string): Promise<number> => {
	const output = (await runAdb(adbPath, serial, [
		'forward', 'tcp:0', `localabstract:${socket}`,
	])).trim()
	if (!/^[1-9]\d{3,4}$/.test(output)) throw new Error('Android WebView forward did not return a port')
	const port = Number(output)
	if (!Number.isInteger(port) || port < 1024 || port > 65_535) {
		throw new Error('Android WebView forward returned an invalid port')
	}
	return port
}

const pageTarget = async (port: number): Promise<string> => {
	let lastError: unknown = null
	for (let attempt = 0; attempt < 20; attempt += 1) {
		try {
			const version = await boundedJson(`http://127.0.0.1:${port}/json/version`)
			if (!plainObject(version) || version['Android-Package'] !== DEV_PACKAGE) {
				throw new Error('Android WebView belongs to another package')
			}
			const targets = await boundedJson(`http://127.0.0.1:${port}/json/list`)
			if (!Array.isArray(targets)) throw new Error('Android WebView target list is invalid')
			const matching = targets.filter(value => plainObject(value) && value.type === 'page' &&
				value.url === 'https://localhost/' && value.title === 'Bahnsparer')
			if (matching.length !== 1) throw new Error('Bahnsparer development page target is ambiguous')
			const debuggerUrl = (matching[0] as Record<string, unknown>).webSocketDebuggerUrl
			if (typeof debuggerUrl !== 'string') throw new Error('Bahnsparer page debugger URL is missing')
			const parsed = new URL(debuggerUrl)
			if (parsed.protocol !== 'ws:' || parsed.hostname !== '127.0.0.1' ||
				parsed.port !== String(port) || !/^\/devtools\/page\/[A-F0-9]{32}$/.test(parsed.pathname) ||
				parsed.username || parsed.password || parsed.search || parsed.hash) {
				throw new Error('Bahnsparer page debugger URL is invalid')
			}
			return debuggerUrl
		} catch (error) {
			lastError = error
			await delay(250)
		}
	}
	throw lastError instanceof Error ? lastError : new Error('Bahnsparer page target is unavailable')
}

const warmSncfUrl = (value: unknown): value is string => {
	if (typeof value !== 'string') return false
	try {
		const url = new URL(value)
		return url.origin === SNCF_ORIGIN && !url.username && !url.password && !url.port &&
			!url.search && !url.hash && (url.pathname === '/en-en' || url.pathname === '/en-en/')
	} catch {
		return false
	}
}

const sncfPageTarget = async (port: number): Promise<{ url: string, debuggerUrl: string }> => {
	let lastError: unknown = null
	for (let attempt = 0; attempt < 80; attempt += 1) {
		try {
			const targets = await boundedJson(`http://127.0.0.1:${port}/json/list`)
			if (!Array.isArray(targets)) throw new Error('Android WebView target list is invalid')
			const matching = targets.filter(value => plainObject(value) && value.type === 'page' && warmSncfUrl(value.url))
			if (matching.length !== 1) throw new Error('SNCF warm page target is ambiguous')
			const target = matching[0] as Record<string, unknown>
			const debuggerUrl = target.webSocketDebuggerUrl
			if (typeof debuggerUrl !== 'string' || typeof target.url !== 'string') {
				throw new Error('SNCF warm page debugger URL is missing')
			}
			const parsed = new URL(debuggerUrl)
			if (parsed.protocol !== 'ws:' || parsed.hostname !== '127.0.0.1' || parsed.port !== String(port) ||
				!/^\/devtools\/page\/[A-F0-9]{32}$/.test(parsed.pathname) || parsed.username || parsed.password ||
				parsed.search || parsed.hash) throw new Error('SNCF warm page debugger URL is invalid')
			return { url: target.url, debuggerUrl }
		} catch (error) {
			lastError = error
			await delay(250)
		}
	}
	throw lastError instanceof Error ? lastError : new Error('SNCF warm page target is unavailable')
}

class CdpClient {
	readonly #socket: WebSocket
	readonly #pending = new Map<number, CdpPending>()
	readonly #eventListeners = new Set<(method: string, params: Record<string, unknown>) => void>()
	readonly #closeListeners = new Set<() => void>()
	#nextId = 1
	#closed = false

	private constructor (socket: WebSocket) {
		this.#socket = socket
		socket.addEventListener('message', event => { this.#message(event) })
		socket.addEventListener('error', () => { this.#fail('Android WebView debugger failed') })
		socket.addEventListener('close', () => { this.#fail('Android WebView debugger closed') })
	}

	static async connect (url: string): Promise<CdpClient> {
		const socket = new WebSocket(url)
		await new Promise<void>((resolveOpen, reject) => {
			let settled = false
			const fail = (message: string): void => {
				if (settled) return
				settled = true
				clearTimeout(timer)
				socket.close()
				reject(new Error(message))
			}
			const timer = setTimeout(() => fail('Android WebView debugger connection timed out'), 5_000)
			socket.addEventListener('open', () => {
				if (settled) return
				settled = true
				clearTimeout(timer)
				resolveOpen()
			}, { once: true })
			socket.addEventListener('error', () => { fail('Android WebView debugger connection failed') }, {
				once: true,
			})
		})
		return new CdpClient(socket)
	}

	#fail (message: string): void {
		if (this.#closed) return
		this.#closed = true
		for (const pending of this.#pending.values()) {
			clearTimeout(pending.timer)
			pending.reject(new Error(message))
		}
		this.#pending.clear()
		for (const listener of this.#closeListeners) listener()
		this.#closeListeners.clear()
		this.#eventListeners.clear()
	}

	#message (event: MessageEvent): void {
		if (typeof event.data !== 'string' || Buffer.byteLength(event.data, 'utf8') > MAX_CDP_MESSAGE_BYTES) {
			this.#fail('Android WebView debugger response is invalid')
			return
		}
		let value: unknown
		try { value = JSON.parse(event.data) as unknown } catch {
			this.#fail('Android WebView debugger response is invalid')
			return
		}
		if (!plainObject(value)) return
		if (!Number.isSafeInteger(value.id)) {
			if (typeof value.method === 'string' && plainObject(value.params)) {
				for (const listener of this.#eventListeners) listener(value.method, value.params)
			}
			return
		}
		const id = value.id as number
		const pending = this.#pending.get(id)
		if (!pending) return
		this.#pending.delete(id)
		clearTimeout(pending.timer)
		const response = value as CdpResponse
		if (response.error || !plainObject(response.result)) {
			pending.reject(new Error('Android WebView debugger command failed'))
			return
		}
		pending.resolve(response.result)
	}

	onEvent (listener: (method: string, params: Record<string, unknown>) => void): () => void {
		if (this.#closed) return () => undefined
		this.#eventListeners.add(listener)
		return () => { this.#eventListeners.delete(listener) }
	}

	onClose (listener: () => void): () => void {
		if (this.#closed) {
			listener()
			return () => undefined
		}
		this.#closeListeners.add(listener)
		return () => { this.#closeListeners.delete(listener) }
	}

	command (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
		if (this.#closed || this.#socket.readyState !== WebSocket.OPEN) {
			return Promise.reject(new Error('Android WebView debugger is closed'))
		}
		const id = this.#nextId
		this.#nextId += 1
		return new Promise((resolveCommand, reject) => {
			const timer = setTimeout(() => {
				this.#pending.delete(id)
				reject(new Error('Android WebView debugger command timed out'))
			}, CDP_TIMEOUT_MS)
			this.#pending.set(id, { resolve: resolveCommand, reject, timer })
			try {
				this.#socket.send(JSON.stringify({ id, method, params }))
			} catch {
				clearTimeout(timer)
				this.#pending.delete(id)
				reject(new Error('Android WebView debugger command could not be sent'))
			}
		})
	}

	async close (): Promise<void> {
		if (this.#closed) return
		const closed = new Promise<void>(resolveClosed => {
			this.#socket.addEventListener('close', () => resolveClosed(), { once: true })
		})
		this.#socket.close(1000, 'benchmark complete')
		await Promise.race([closed, delay(3_000)])
		this.#fail('Android WebView debugger closed')
	}
}

const validateRequest = (request: TransportRequest): void => {
	let url: URL
	try { url = new URL(request.url) } catch { throw new Error('Invalid PKP Android request URL') }
	if (url.origin !== PKP_ORIGIN || url.protocol !== 'https:' || url.username || url.password ||
		url.port || url.search || url.hash || !PKP_PATHS.has(url.pathname) || request.method !== 'POST') {
		throw new Error('PKP Android request is not allowed')
	}
	if (request.body === null || Buffer.byteLength(request.body, 'utf8') > MAX_REQUEST_BODY_BYTES) {
		throw new Error('PKP Android request body is invalid')
	}
	const headers = Object.entries(request.headers)
	if (headers.length < 1 || headers.length > 32 || headers.some(([name, value]) =>
		!/^[-A-Za-z0-9]{1,80}$/.test(name) || value.length > 4_096 || /[\r\n]/.test(value))) {
		throw new Error('PKP Android request headers are invalid')
	}
}

const nativeExpression = (request: TransportRequest): string => {
	const requestBase64 = Buffer.from(JSON.stringify({
		url: request.url,
		method: request.method,
		headers: request.headers,
		data: request.body,
	}), 'utf8').toString('base64')
	return `(async()=>{try{const input=JSON.parse(new TextDecoder().decode(Uint8Array.from(` +
		`atob('${requestBase64}'),char=>char.charCodeAt(0))));` +
		`const http=globalThis.Capacitor?.Plugins?.CapacitorHttp;` +
		`if(!http||typeof http.request!=='function')return JSON.stringify({ok:false,error:'plugin-unavailable'});` +
		`const response=await http.request({...input,connectTimeout:20000,readTimeout:30000,` +
		`disableRedirects:true,responseType:'text'});` +
		`const body=typeof response.data==='string'?response.data:JSON.stringify(response.data??null);` +
		`const bytes=new TextEncoder().encode(body);` +
		`if(bytes.byteLength>${MAX_RESPONSE_BODY_BYTES})return JSON.stringify({ok:false,error:'response-too-large'});` +
		`let binary='';for(let offset=0;offset<bytes.length;offset+=32768){` +
		`binary+=String.fromCharCode(...bytes.subarray(offset,offset+32768));}` +
		`return JSON.stringify({ok:true,status:response.status,url:response.url,bodyBase64:btoa(binary)});` +
		`}catch(_){return JSON.stringify({ok:false,error:'native-request-failed'});}})()`
}

const tracePkpResponse = (path: string, body: string): void => {
	let decoded: unknown
	try { decoded = JSON.parse(body) as unknown } catch {
		process.stdout.write(`[pkp-android] ${path} non-json\n`)
		return
	}
	const root = plainObject(decoded) ? decoded : null
	if (path.endsWith('/Pociagi')) {
		process.stdout.write(`[pkp-android] Pociagi ${JSON.stringify({
			connections: Array.isArray(root?.polaczenia) ? root.polaczenia.length : null,
			errors: Array.isArray(root?.bledy) ? root.bledy.length : null,
			trains: Array.isArray(root?.polaczenia) ? root.polaczenia.map(connectionValue => {
				const connection = plainObject(connectionValue) ? connectionValue : null
				return Array.isArray(connection?.pociagi) ? connection.pociagi.map(trainValue => {
					const train = plainObject(trainValue) ? trainValue : null
					return {
						number: train?.nrPociagu,
						category: train?.kategoriaPociagu,
						from: train?.stacjaWyjazdu,
						to: train?.stacjaPrzyjazdu,
						departure: train?.dataWyjazdu,
						arrival: train?.dataPrzyjazdu,
						remarks: train?.uwagi,
					}
				}) : null
			}) : null,
		})}\n`)
		return
	}
	const offers = Array.isArray(root?.ceny) ? root.ceny.map(value => {
		const offer = plainObject(value) ? value : null
		const passengers = Array.isArray(offer?.podrozni) ? offer.podrozni.map(passengerValue => {
			const passenger = plainObject(passengerValue) ? passengerValue : null
			return {
				discount: passenger?.kodZakupowyZnizki,
				ticket: passenger?.cenaBilet,
				reservation: passenger?.cenaRezerwacja,
			}
		}) : null
		const descriptions = Array.isArray(offer?.opisyOfert) ? offer.opisyOfert.map(descriptionValue => {
			const description = plainObject(descriptionValue) ? descriptionValue : null
			return { code: description?.kodOferty, name: description?.nazwaOferty }
		}) : null
		const expiry = typeof offer?.dataWaznosciPropozycji === 'string'
			? Date.parse(offer.dataWaznosciPropozycji.replace(' ', 'T') + '+02:00') - Date.now() : null
		return {
			class: offer?.klasa,
			placeType: offer?.rodzajMiejscaKod,
			amount: offer?.cena,
			error: offer?.blad,
			messageCode: offer?.komunikatKod,
			returnable: offer?.czyPropozycjaZwrotna,
			exchangeable: offer?.czyPropozycjaWymienialna,
			offer: offer?.oferta,
			flexibility: offer?.elastycznosc,
			codes: offer?.kodyOfert,
			descriptions,
			passengers,
			expiresInSeconds: expiry === null || !Number.isFinite(expiry) ? null : Math.round(expiry / 1_000),
			noRefund: typeof offer?.zwrotInfo === 'string' && /niemożliw/i.test(offer.zwrotInfo),
		}
	}) : null
	process.stdout.write(`[pkp-android] Sprzedaz ${JSON.stringify({
		cache: root?.cache,
		errors: Array.isArray(root?.bledy) ? root.bledy.length : null,
		offers,
	})}\n`)
}

const transportThrough = (client: CdpClient, trace: boolean): Transport => async request => {
	validateRequest(request)
	const response = await client.command('Runtime.evaluate', {
		expression: nativeExpression(request),
		awaitPromise: true,
		returnByValue: true,
		timeout: CDP_TIMEOUT_MS,
	})
	if (response.exceptionDetails || !plainObject(response.result)) {
		throw new Error('PKP Android native request failed')
	}
	const remote = response.result
	if (remote.type !== 'string' || typeof remote.value !== 'string' ||
		Buffer.byteLength(remote.value, 'utf8') > 4 * 1024 * 1024) {
		throw new Error('PKP Android native response is invalid')
	}
	let decoded: unknown
	try { decoded = JSON.parse(remote.value) as unknown } catch {
		throw new Error('PKP Android native response is invalid')
	}
	if (!plainObject(decoded) || decoded.ok !== true || !Number.isSafeInteger(decoded.status) ||
		typeof decoded.url !== 'string' || typeof decoded.bodyBase64 !== 'string' ||
		!/^[A-Za-z0-9+/]*={0,2}$/.test(decoded.bodyBase64)) {
		throw new Error('PKP Android native request failed')
	}
	const responseUrl = new URL(decoded.url)
	if (responseUrl.origin !== PKP_ORIGIN || responseUrl.pathname !== new URL(request.url).pathname ||
		responseUrl.search || responseUrl.hash || responseUrl.username || responseUrl.password) {
		throw new Error('PKP Android native response URL is invalid')
	}
	const body = Buffer.from(decoded.bodyBase64, 'base64')
	if (body.byteLength > MAX_RESPONSE_BODY_BYTES) throw new Error('PKP Android native response is too large')
	const responseBody = body.toString('utf8')
	if (trace) tracePkpResponse(new URL(request.url).pathname, responseBody)
	return { status: decoded.status as number, body: responseBody } satisfies TransportResponse
}

/** Run exact PKP provider requests through CapacitorHttp in one selected development WebView. */
export const createAndroidCapacitorHttpTransport = async ({
	serial,
	adbPath = sdkAdbPath(),
	trace = false,
}: AndroidHttpClientOptions): Promise<AndroidHttpTransportBridge> => {
	if (!SAFE_SERIAL.test(serial)) throw new Error('Invalid Android device serial')
	let port: number | null = null
	let client: CdpClient | null = null
	try {
		const pid = await launchDevPackage(adbPath, serial)
		const socket = await webViewSocket(adbPath, serial, pid)
		port = await forwardWebView(adbPath, serial, socket)
		client = await CdpClient.connect(await pageTarget(port))
		const platform = await client.command('Runtime.evaluate', {
			expression: `JSON.stringify({package:'${DEV_PACKAGE}',platform:globalThis.Capacitor?.getPlatform?.(),` +
				`http:typeof globalThis.Capacitor?.Plugins?.CapacitorHttp?.request})`,
			returnByValue: true,
		})
		const remote = plainObject(platform.result) ? platform.result : null
		if (!remote || remote.type !== 'string' ||
			remote.value !== JSON.stringify({ package: DEV_PACKAGE, platform: 'android', http: 'function' })) {
			throw new Error('Bahnsparer development CapacitorHttp bridge is unavailable')
		}
		const activeClient = client
		const activePort = port
		let closed = false
		return {
			transport: transportThrough(activeClient, trace),
			close: async () => {
				if (closed) return
				closed = true
				await activeClient.close().catch(() => undefined)
				await runAdb(adbPath, serial, ['forward', '--remove', `tcp:${activePort}`]).catch(() => undefined)
			},
		}
	} catch (error) {
		await client?.close().catch(() => undefined)
		if (port !== null) {
			await runAdb(adbPath, serial, ['forward', '--remove', `tcp:${port}`]).catch(() => undefined)
		}
		throw error
	}
}

type SncfBrowserEventName = 'urlChangeEvent' | 'browserPageLoaded' | 'closeEvent' | 'messageFromWebview'
type SncfBrowserEvent = { id?: string, url?: string, detail?: Record<string, unknown> }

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

const evaluatedString = async (client: CdpClient, expression: string): Promise<string> => {
	const response = await client.command('Runtime.evaluate', {
		expression,
		awaitPromise: true,
		returnByValue: true,
		timeout: CDP_TIMEOUT_MS,
	})
	if (response.exceptionDetails || !plainObject(response.result) || response.result.type !== 'string' ||
		typeof response.result.value !== 'string') throw new Error('Android WebView evaluation failed')
	return response.result.value
}

const waitForSncfWarmPage = async (target: CdpClient): Promise<{ url: string, hasDatadome: boolean }> => {
	let lastUrl = SNCF_WARM_URL
	for (let attempt = 0; attempt < 80; attempt += 1) {
		let value: string
		try {
			value = await evaluatedString(target,
				`JSON.stringify({url:location.href,ready:document.readyState,` +
				`hasDatadome:document.cookie.split(';').some(value=>value.trim().startsWith('datadome='))})`)
		} catch {
			await delay(250)
			continue
		}
		let state: unknown
		try { state = JSON.parse(value) as unknown } catch { state = null }
		if (plainObject(state) && typeof state.url === 'string') lastUrl = state.url
		if (plainObject(state) && warmSncfUrl(state.url) && state.ready === 'complete' &&
			typeof state.hasDatadome === 'boolean') {
			await delay(1_500)
			return { url: state.url, hasDatadome: state.hasDatadome }
		}
		await delay(250)
	}
	throw new Error(`SNCF warm page did not settle on ${warmSncfUrl(lastUrl) ? 'the official page' : 'an allowed URL'}`)
}

const capgoOpenExpression = (options: Record<string, unknown>): string => {
	const encoded = Buffer.from(JSON.stringify(options), 'utf8').toString('base64')
	return `(async()=>{const options=JSON.parse(new TextDecoder().decode(Uint8Array.from(` +
		`atob('${encoded}'),char=>char.charCodeAt(0))));` +
		`return JSON.stringify(await globalThis.Capacitor.Plugins.CapgoInAppBrowser.openWebView(options));})()`
}

const capgoCloseExpression = (id: string): string =>
	`(async()=>{await globalThis.Capacitor.Plugins.CapgoInAppBrowser.close({id:${JSON.stringify(id)}});` +
	`return 'closed';})()`

class AndroidSncfBrowserClient implements SellerCheckoutBrowserClient {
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
		for (const listener of this.#listeners.get(eventName) ?? []) listener(event)
	}

	async #closeActive (active: ActiveSncfBrowser, emitClose: boolean): Promise<void> {
		if (active.closing) return
		active.closing = true
		if (this.#active === active) this.#active = null
		active.removeEvent()
		active.removeClose()
		await evaluatedString(this.#main, capgoCloseExpression(active.id)).catch(() => undefined)
		await active.target.close().catch(() => undefined)
		if (emitClose && !active.closeEmitted) {
			active.closeEmitted = true
			this.#emit('closeEvent', { id: active.id, url: active.url })
		}
	}

	async openWebView (options: AndroidSncfWarmBrowserOptions): Promise<{ id: string }> {
		if (this.#active || !validAndroidSncfWarmBrowserOptions(options)) {
			throw new Error('Invalid SNCF Android warm-browser options')
		}
		const openedValue = await evaluatedString(this.#main, capgoOpenExpression({ ...options }))
		let opened: unknown
		try { opened = JSON.parse(openedValue) as unknown } catch {
			throw new Error('Invalid SNCF Android warm-browser response')
		}
		if (!plainObject(opened) || typeof opened.id !== 'string' || !SAFE_BROWSER_ID.test(opened.id)) {
			throw new Error('Invalid SNCF Android warm-browser identifier')
		}
		const id = opened.id
		let target: CdpClient | null = null
		try {
			const found = await sncfPageTarget(this.#port)
			target = await CdpClient.connect(found.debuggerUrl)
			const active: ActiveSncfBrowser = {
				id,
				target,
				url: found.url,
				closing: false,
				closeEmitted: false,
				ready: false,
				removeEvent: () => undefined,
				removeClose: () => undefined,
			}
			this.#active = active
			active.removeEvent = target.onEvent((method, params) => {
				if (method === 'Runtime.bindingCalled' && params.name === SNCF_BINDING &&
					typeof params.payload === 'string' &&
					Buffer.byteLength(params.payload, 'utf8') <= MAX_SNCF_MESSAGE_BYTES) {
					let message: unknown
					try { message = JSON.parse(params.payload) as unknown } catch { return }
					if (plainObject(message) && plainObject(message.detail)) {
						if (this.#trace) {
							const kind = typeof message.detail.kind === 'string' ? ` ${message.detail.kind}` : ''
							const status = Number.isSafeInteger(message.detail.status) ? ` ${message.detail.status}` : ''
							const bytes = typeof message.detail.body === 'string'
								? ` ${Buffer.byteLength(message.detail.body, 'utf8')} bytes` : ''
							process.stdout.write(`[sncf-android] same-origin response${kind}${status}${bytes}\n`)
						}
						this.#emit('messageFromWebview', { id, detail: message.detail })
					}
					return
				}
				if (method === 'Page.frameNavigated') {
					const frame = plainObject(params.frame) ? params.frame : null
					if (frame && frame.parentId === undefined && typeof frame.url === 'string') {
						active.url = frame.url
						this.#emit('urlChangeEvent', { id, url: frame.url })
					}
					return
				}
				if (method === 'Page.loadEventFired') {
					if (active.ready) this.#emit('browserPageLoaded', { id, url: active.url })
				}
			})
			active.removeClose = target.onClose(() => {
				if (!active.closeEmitted) {
					active.closeEmitted = true
					this.#emit('closeEvent', { id, url: active.url })
				}
				if (!active.closing) void this.#closeActive(active, false)
			})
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
			return { id }
		} catch (error) {
			await target?.close().catch(() => undefined)
			await evaluatedString(this.#main, capgoCloseExpression(id)).catch(() => undefined)
			throw error
		}
	}

	async executeScript (options: { id: string, code: string }): Promise<void> {
		const active = this.#active
		if (!active || active.id !== options.id || active.closing ||
			Buffer.byteLength(options.code, 'utf8') > MAX_SNCF_SCRIPT_BYTES ||
			!options.code.includes(SNCF_BFF_ENDPOINT) || !options.code.includes("credentials:'include'") ||
			!options.code.includes("providerId:'sncf'") ||
			/(?:cart|basket|order|payment|purchase|hold|checkout|login|[.]click\s*\()/i.test(options.code)) {
			throw new Error('Invalid SNCF Android same-origin script')
		}
		const wrapper = `void(()=>{const bridge=value=>globalThis[${JSON.stringify(SNCF_BINDING)}](` +
			`JSON.stringify(value));const window=new Proxy(globalThis,{get:(target,key)=>key==='mobileApp'` +
			`?{postMessage:bridge}:Reflect.get(target,key),set:(target,key,value)=>` +
			`Reflect.set(target,key,value,target)});${options.code}})()`
		const result = await active.target.command('Runtime.evaluate', {
			expression: wrapper,
			returnByValue: true,
		})
		if (result.exceptionDetails) throw new Error('SNCF Android same-origin script failed')
	}

	async show (): Promise<void> {
		throw new Error('SNCF benchmark warm browser cannot be shown')
	}

	async close (options: { id: string }): Promise<unknown> {
		const active = this.#active
		if (active?.id === options.id) await this.#closeActive(active, false)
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
			remove: async () => { listeners.delete(listener as (event: SncfBrowserEvent) => void) },
		})
	}

	async shutdown (): Promise<void> {
		const active = this.#active
		if (active) await this.#closeActive(active, false)
		this.#listeners.clear()
	}
}

/** Hidden official-site browser used only by SNCF's existing same-origin BFF fallback. */
export const createAndroidSncfSameOriginBrowserBridge = async ({
	serial,
	adbPath = sdkAdbPath(),
	trace = false,
}: AndroidHttpClientOptions): Promise<AndroidSncfBrowserBridge> => {
	if (!SAFE_SERIAL.test(serial)) throw new Error('Invalid Android device serial')
	let port: number | null = null
	let main: CdpClient | null = null
	let browser: AndroidSncfBrowserClient | null = null
	try {
		const pid = await launchDevPackage(adbPath, serial)
		const socket = await webViewSocket(adbPath, serial, pid)
		port = await forwardWebView(adbPath, serial, socket)
		main = await CdpClient.connect(await pageTarget(port))
		const capabilities = await evaluatedString(main,
			`JSON.stringify({platform:globalThis.Capacitor?.getPlatform?.(),` +
			`open:typeof globalThis.Capacitor?.Plugins?.CapgoInAppBrowser?.openWebView,` +
			`execute:typeof globalThis.Capacitor?.Plugins?.CapgoInAppBrowser?.executeScript,` +
			`close:typeof globalThis.Capacitor?.Plugins?.CapgoInAppBrowser?.close})`)
		if (capabilities !== JSON.stringify({
			platform: 'android', open: 'function', execute: 'function', close: 'function',
		})) throw new Error('Bahnsparer development SNCF browser bridge is unavailable')
		browser = new AndroidSncfBrowserClient(main, port, trace)
		const activeMain = main
		const activePort = port
		const activeBrowser = browser
		let closed = false
		return {
			client: activeBrowser,
			close: async () => {
				if (closed) return
				closed = true
				await activeBrowser.shutdown().catch(() => undefined)
				await activeMain.close().catch(() => undefined)
				await runAdb(adbPath, serial, ['forward', '--remove', `tcp:${activePort}`]).catch(() => undefined)
			},
		}
	} catch (error) {
		await browser?.shutdown().catch(() => undefined)
		await main?.close().catch(() => undefined)
		if (port !== null) {
			await runAdb(adbPath, serial, ['forward', '--remove', `tcp:${port}`]).catch(() => undefined)
		}
		throw error
	}
}
