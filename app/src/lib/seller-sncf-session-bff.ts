import { SNCF_CONNECT_ITINERARIES_ENDPOINT, SNCF_CONNECT_PUBLIC_BFF_KEY } from './seller-sncf.js'
import type { TransportRequest, TransportResponse } from './types.js'

export const SNCF_ORIGIN = 'https://www.sncf-connect.com'
export const SNCF_REFERER = `${SNCF_ORIGIN}/en-en/`
export const MAX_BFF_RESPONSE_BYTES = 2_000_000

const MAX_BFF_REQUEST_BYTES = 96_000
const INVALID_BFF_BODY = 'Invalid SNCF BFF body'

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

export const byteLength = (value: string): number => new TextEncoder().encode(value).byteLength

/** Exactly the public BFF header set, each name once in any case, or null. */
const normalizedHeaders = (headers: Readonly<Record<string, string>>): Record<string, string> | null => {
	const normalized: Record<string, string> = {}
	for (const [name, value] of Object.entries(headers)) {
		const key = name.toLowerCase()
		if (normalized[key] !== undefined || BFF_HEADERS[key] !== value) {
			return null
		}
		normalized[key] = value
	}
	return Object.keys(normalized).length === Object.keys(BFF_HEADERS).length ? normalized : null
}

const isExactBffCall = (request: TransportRequest): request is TransportRequest & { body: string } =>
	request.url === SNCF_CONNECT_ITINERARIES_ENDPOINT && request.method === 'POST' &&
	request.body !== null && byteLength(request.body) <= MAX_BFF_REQUEST_BYTES

const isJsonObjectText = (body: string): boolean => {
	let parsed: unknown
	try {
		parsed = JSON.parse(body)
	} catch {
		throw new Error(INVALID_BFF_BODY)
	}
	return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
}

/** Accept only the exact itineraries POST with public headers and a bounded JSON object body. */
export const exactBffRequest = (request: TransportRequest): { body: string, headers: Record<string, string> } => {
	if (!isExactBffCall(request) || !normalizedHeaders(request.headers)) {
		throw new Error('Invalid SNCF BFF request')
	}
	if (!isJsonObjectText(request.body)) {
		throw new Error(INVALID_BFF_BODY)
	}
	return { body: request.body, headers: { ...BFF_HEADERS } }
}

const statusIsValid = (status: number): boolean =>
	Number.isSafeInteger(status) && status >= 100 && status <= 599

/** Copy a platform response after bounding its status and body size. */
export const validResponse = (response: TransportResponse): TransportResponse => {
	const bodyIsValid = typeof response.body === 'string' && byteLength(response.body) <= MAX_BFF_RESPONSE_BYTES
	if (!statusIsValid(response.status) || !bodyIsValid) {
		throw new Error('Invalid SNCF platform response')
	}
	return { status: response.status, body: response.body }
}
