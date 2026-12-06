import type { SellerProviderFailure } from './seller-quotes.js'
import type { SnalltagetSearchRequest } from './seller-snalltaget.js'
import {
	INVALID_RESPONSE, finiteNumber, objectValue, providerFailure, stringValue,
} from './seller-snalltaget-values.js'
import type { Transport, TransportRequest } from './types.js'

export const SNALLTAGET_TOKEN_ENDPOINT = 'https://boka.snalltaget.se/token/v2'
export const SNALLTAGET_SEARCH_ENDPOINT =
	'https://apiv2.snalltaget.se/orientation/searchjourney'

const SITE_ORIGIN = 'https://www.snalltaget.se'
const BROWSER_USER_AGENT =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
	'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const TOKEN = /^[A-Za-z0-9._~-]{20,8192}$/
const JSON_CONTENT_TYPE = 'application/json'
const ACCEPT_LANGUAGE = 'en-GB,en;q=0.9'
const CHALLENGE_BODY = /captcha|access denied|verify you are human|request is blocked/i
const MIN_TOKEN_LIFETIME_S = 60
const MAX_TOKEN_LIFETIME_S = 3600

export type JsonResult =
	| { ok: true, data: unknown }
	| { ok: false, failure: SellerProviderFailure }

const responseFailure = (status: number, body: string): SellerProviderFailure => {
	if (status === 429) {
		return providerFailure('rate-limited', true)
	}
	if (status === 401 || status === 403) {
		return providerFailure(CHALLENGE_BODY.test(body) ? 'challenge' : 'blocked', false)
	}
	if (status >= 500) {
		return providerFailure('network', true)
	}
	return providerFailure(INVALID_RESPONSE, false)
}

const jsonRequest = async (transport: Transport, request: TransportRequest): Promise<JsonResult> => {
	let response
	try {
		response = await transport(request)
	} catch {
		return { ok: false, failure: providerFailure('network', true) }
	}
	if (response.status !== 200) {
		return { ok: false, failure: responseFailure(response.status, response.body) }
	}
	try {
		return { ok: true, data: JSON.parse(response.body) as unknown }
	} catch {
		return { ok: false, failure: providerFailure(INVALID_RESPONSE, false) }
	}
}

const tokenRequest = (transport: Transport): Promise<JsonResult> => jsonRequest(transport, {
	url: SNALLTAGET_TOKEN_ENDPOINT,
	method: 'GET',
	headers: {
		Accept: JSON_CONTENT_TYPE,
		'Accept-Language': ACCEPT_LANGUAGE,
		'Content-Type': JSON_CONTENT_TYPE,
		Referer: `${SITE_ORIGIN}/`,
		'User-Agent': BROWSER_USER_AGENT,
	},
	body: null,
})

const searchRequest = (
	transport: Transport,
	body: SnalltagetSearchRequest,
	accessToken: string,
): Promise<JsonResult> => jsonRequest(transport, {
	url: SNALLTAGET_SEARCH_ENDPOINT,
	method: 'POST',
	headers: {
		Accept: JSON_CONTENT_TYPE,
		'Accept-Language': ACCEPT_LANGUAGE,
		Authorization: `Bearer ${accessToken}`,
		'Content-Type': JSON_CONTENT_TYPE,
		Origin: SITE_ORIGIN,
		Referer: `${SITE_ORIGIN}/`,
		'User-Agent': BROWSER_USER_AGENT,
	},
	body: JSON.stringify(body),
})

const tokenLifetimeIsValid = (expiresIn: number | null): boolean =>
	expiresIn !== null && Number.isInteger(expiresIn) &&
	expiresIn >= MIN_TOKEN_LIFETIME_S && expiresIn <= MAX_TOKEN_LIFETIME_S

const validAccessToken = (data: unknown): string | null => {
	const tokenData = objectValue(data)
	const accessToken = tokenData && stringValue(tokenData.access_token)
	const expiresIn = tokenData && finiteNumber(tokenData.expires_in)
	return accessToken && TOKEN.test(accessToken) && tokenLifetimeIsValid(expiresIn) ? accessToken : null
}

/** Request an anonymous access token, then the exact public journey search. */
export const searchOffer = async (
	transport: Transport,
	body: SnalltagetSearchRequest,
): Promise<JsonResult> => {
	const token = await tokenRequest(transport)
	if (!token.ok) {
		return token
	}
	const accessToken = validAccessToken(token.data)
	if (!accessToken) {
		return { ok: false, failure: providerFailure(INVALID_RESPONSE, false) }
	}
	return searchRequest(transport, body, accessToken)
}
