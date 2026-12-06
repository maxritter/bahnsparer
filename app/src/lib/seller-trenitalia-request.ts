// Trenitalia's two LeFrecce requests (whitelist token, ticket solutions) and
// the isolated cookie session they run in.

import type { SellerProviderFailure, SellerQuoteResult } from './seller-quotes.js'
import type { TrenitaliaCookieJar, TrenitaliaCookieSession, TrenitaliaStationRecord } from './seller-trenitalia.js'
import type { RawSolutionEnvelope } from './seller-trenitalia-parse.js'
import { nonEmpty } from './seller-trenitalia-parse.js'
import type { Transport, TransportResponse } from './types.js'

const BFF_BASE = 'https://www.lefrecce.it/Channels.Website.BFF.WEB/website/'
const WEB_BASE = 'https://www.lefrecce.it/Channels.Website.WEB/website/'
const WHITELIST_ENDPOINT = `${BFF_BASE}whitelist/enabled`
const SOLUTIONS_ENDPOINT = `${BFF_BASE}ticket/solutions`

export interface ResolvedRoute {
	origin: TrenitaliaStationRecord
	destination: TrenitaliaStationRecord
	departureTime: string
}

export interface RawSolutionsResponse {
	cartId?: string
	solutions?: RawSolutionEnvelope[]
}

interface RawWhitelistResponse {
	token?: string
}

/** A request step's value, or the result that ends the quote early. */
export type Step<T> = { ok: true, value: T } | { ok: false, result: SellerQuoteResult }

const jsonHeaders = (token?: string): Record<string, string> => ({
	Accept: 'application/json',
	'Accept-Language': 'de-DE,de;q=0.9',
	'Content-Type': 'application/json',
	Origin: 'https://www.lefrecce.it',
	Referer: WEB_BASE,
	...(token ? { 'x-csrf-token': token } : {}),
})

const parseJson = <T>(body: string): T | null => {
	try {
		return JSON.parse(body) as T
	} catch {
		return null
	}
}

export const failure = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
	message: string | null = null,
): SellerQuoteResult => ({ kind: 'failure', failure: { code, retryable, message } })

const statusFailure = (response: TransportResponse): SellerQuoteResult => {
	if (response.status === 429) {
		return failure('rate-limited', true)
	}
	if (response.status === 403) {
		return /captcha|challenge|verify you are human|just a moment/i.test(response.body)
			? failure('challenge', false)
			: failure('blocked', false)
	}
	return failure('network', response.status >= 500 || response.status === 408)
}

const searchBody = (route: ResolvedRoute): string => JSON.stringify({
	departureLocationId: route.origin.id,
	arrivalLocationId: route.destination.id,
	departureTime: route.departureTime,
	adults: 1,
	children: 0,
	criteria: {
		frecceOnly: false, regionalOnly: false, noChanges: false,
		order: 'DEPARTURE_DATE', limit: 10, offset: 0,
	},
	advancedSearchRequest: { bestFare: false },
})

export const fetchToken = async (
	session: TrenitaliaCookieSession,
	transport: Transport,
): Promise<Step<string>> => {
	const response = await session.request(transport, {
		url: WHITELIST_ENDPOINT,
		method: 'POST', headers: jsonHeaders(), body: '{}',
	})
	if (response.status !== 200) {
		return { ok: false, result: statusFailure(response) }
	}
	const token = nonEmpty(parseJson<RawWhitelistResponse>(response.body)?.token)
	return token ? { ok: true, value: token } : { ok: false, result: failure('invalid-response', false) }
}

export const fetchSolutions = async (
	session: TrenitaliaCookieSession,
	transport: Transport,
	token: string,
	route: ResolvedRoute,
): Promise<Step<RawSolutionsResponse>> => {
	const response = await session.request(transport, {
		url: SOLUTIONS_ENDPOINT,
		method: 'POST', headers: jsonHeaders(token),
		body: searchBody(route),
	})
	if (response.status !== 200) {
		return { ok: false, result: statusFailure(response) }
	}
	const parsed = parseJson<RawSolutionsResponse>(response.body)
	return parsed ? { ok: true, value: parsed } : { ok: false, result: failure('invalid-response', false) }
}

/** Runs one quote in its own cookie session and always closes the session. */
export const withSession = async (
	cookieJar: TrenitaliaCookieJar,
	quote: (session: TrenitaliaCookieSession) => Promise<SellerQuoteResult>,
): Promise<SellerQuoteResult> => {
	let session: TrenitaliaCookieSession | null = null
	let result: SellerQuoteResult
	let closeFailed = false
	try {
		session = await cookieJar.createSession()
		result = await quote(session)
	} catch {
		result = failure('network', true)
	} finally {
		if (session) {
			try {
				await session.close()
			} catch {
				closeFailed = true
			}
		}
	}
	return closeFailed ? failure('network', true, 'Trenitalia konnte die Sitzung nicht schlie\u00dfen.') : result
}
