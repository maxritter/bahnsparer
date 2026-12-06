import type { Transport, TransportRequest, TransportResponse } from '../src/lib/types.js'
import { CDP_TIMEOUT_MS, type CdpClient } from './provider-benchmark-android-http-client-cdp.js'
import { plainObject } from './provider-benchmark-android-http-client-device.js'
import { tracePkpResponse } from './provider-benchmark-android-http-client-pkp-trace.js'

const PKP_ORIGIN = 'https://api-gateway.intercity.pl'
const PKP_PATHS = new Set([
	'/server/public/endpoint/Pociagi',
	'/server/public/endpoint/Sprzedaz',
])
const MAX_REQUEST_BODY_BYTES = 512 * 1024
const MAX_RESPONSE_BODY_BYTES = 2 * 1024 * 1024
const MAX_NATIVE_RESULT_BYTES = 4 * 1024 * 1024
const MAX_HEADERS = 32
const MAX_HEADER_VALUE_LENGTH = 4096
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/
const NATIVE_REQUEST_FAILED = 'PKP Android native request failed'
const NATIVE_RESPONSE_INVALID = 'PKP Android native response is invalid'

interface NativeResponse {
	status: number
	url: string
	bodyBase64: string
}

const hasUrlExtras = (url: URL): boolean =>
	Boolean(url.username || url.password || url.search || url.hash)

const parseRequestUrl = (value: string): URL => {
	try {
		return new URL(value)
	} catch {
		throw new Error('Invalid PKP Android request URL')
	}
}

/** Only POSTs to the two read-only PKP search endpoints may cross the native bridge. */
const allowedPkpUrl = (url: URL): boolean =>
	url.origin === PKP_ORIGIN &&
	url.protocol === 'https:' &&
	!url.port &&
	!hasUrlExtras(url)

const validHeader = ([name, value]: [string, string]): boolean =>
	/^[-A-Za-z0-9]{1,80}$/.test(name) && value.length <= MAX_HEADER_VALUE_LENGTH && !/[\r\n]/.test(value)

const validHeaders = (headers: Record<string, string>): boolean => {
	const entries = Object.entries(headers)
	return entries.length >= 1 && entries.length <= MAX_HEADERS && entries.every(validHeader)
}

const validateRequest = (request: TransportRequest): void => {
	const url = parseRequestUrl(request.url)
	if (!allowedPkpUrl(url) || !PKP_PATHS.has(url.pathname) || request.method !== 'POST') {
		throw new Error('PKP Android request is not allowed')
	}
	if (request.body === null || Buffer.byteLength(request.body, 'utf8') > MAX_REQUEST_BODY_BYTES) {
		throw new Error('PKP Android request body is invalid')
	}
	if (!validHeaders(request.headers)) {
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

const evaluateNative = async (client: CdpClient, request: TransportRequest): Promise<string> => {
	const response = await client.command('Runtime.evaluate', {
		expression: nativeExpression(request),
		awaitPromise: true,
		returnByValue: true,
		timeout: CDP_TIMEOUT_MS,
	})
	if (response.exceptionDetails || !plainObject(response.result)) {
		throw new Error(NATIVE_REQUEST_FAILED)
	}
	const remote = response.result
	if (remote.type !== 'string' || typeof remote.value !== 'string') {
		throw new Error(NATIVE_RESPONSE_INVALID)
	}
	if (Buffer.byteLength(remote.value, 'utf8') > MAX_NATIVE_RESULT_BYTES) {
		throw new Error(NATIVE_RESPONSE_INVALID)
	}
	return remote.value
}

const successfulNative = (value: Record<string, unknown>): boolean =>
	value.ok === true && Number.isSafeInteger(value.status) && typeof value.url === 'string'

const base64Body = (value: unknown): value is string => typeof value === 'string' && BASE64.test(value)

const nativeResponse = (value: Record<string, unknown>): value is Record<string, unknown> & NativeResponse =>
	successfulNative(value) && base64Body(value.bodyBase64)

const decodeNativeResponse = (source: string): NativeResponse => {
	let decoded: unknown
	try {
		decoded = JSON.parse(source) as unknown
	} catch {
		throw new Error(NATIVE_RESPONSE_INVALID)
	}
	if (!plainObject(decoded) || !nativeResponse(decoded)) {
		throw new Error(NATIVE_REQUEST_FAILED)
	}
	return decoded
}

/** The native client must not have followed a redirect away from the requested endpoint. */
const assertResponseUrl = (responseUrlValue: string, requestUrl: string): void => {
	const responseUrl = new URL(responseUrlValue)
	if (responseUrl.origin !== PKP_ORIGIN || responseUrl.pathname !== new URL(requestUrl).pathname ||
		hasUrlExtras(responseUrl)) {
		throw new Error('PKP Android native response URL is invalid')
	}
}

/** Transport that sends validated PKP requests through CapacitorHttp in the development WebView. */
export const transportThrough = (client: CdpClient, trace: boolean): Transport => async request => {
	validateRequest(request)
	const decoded = decodeNativeResponse(await evaluateNative(client, request))
	assertResponseUrl(decoded.url, request.url)
	const body = Buffer.from(decoded.bodyBase64, 'base64')
	if (body.byteLength > MAX_RESPONSE_BODY_BYTES) {
		throw new Error('PKP Android native response is too large')
	}
	const responseBody = body.toString('utf8')
	if (trace) {
		tracePkpResponse(new URL(request.url).pathname, responseBody)
	}
	return { status: decoded.status, body: responseBody } satisfies TransportResponse
}
