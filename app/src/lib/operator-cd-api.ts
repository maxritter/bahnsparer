// The read-only CD mobile API calls: one JSON POST shape, station lookup and
// an anonymous session.

import type { CdSellerRoute, CdSellerStation } from './seller-cd-types.js'
import type { Transport, TransportResponse } from './types.js'
import { cdError, integer, objectValue, stringValue } from './operator-cd-values.js'

const API_BASE = 'https://ipws.cdis.cz/IP.svc/'
const APP_ID = '{A6AB5B3E-8A7E-4E84-9DC8-801561CE886F}'
const USER_DESCRIPTION = '294|34|MCP-Client|^|mcp-cd-server|en|US|440|1080|2154|1.0.0'
const STATION_SEARCH = 'SearchGlobalListItemInfoExt'

export interface CdListStation { iListID: number, sName: string }

/** The opened anonymous session and CD's own list entries for both ends. */
export interface CdSession {
	sessionId: string
	origin: CdListStation
	destination: CdListStation
}

const looksLikeChallenge = (body: string): boolean =>
	/captcha|turnstile|verify you are human|datadome|cloudflare/i.test(body)

const send = async (
	transport: Transport,
	path: string,
	body: Record<string, unknown>,
): Promise<TransportResponse> => {
	try {
		return await transport({
			url: `${API_BASE}${path}`,
			method: 'POST',
			headers: {
				Accept: 'application/json',
				'Content-Type': 'application/json',
				'User-Agent': 'okhttp/4.9.3',
			},
			body: JSON.stringify(body),
		})
	} catch {
		throw cdError(`network:${path}`)
	}
}

/** The failure detail a non-200 status stands for, or null for 200. */
const statusFailure = (response: TransportResponse, path: string): string | null => {
	const { status } = response
	if (status === 429) {
		return `rate-limited:${path}`
	}
	if (status === 401 || status === 403) {
		return `${looksLikeChallenge(response.body) ? 'challenge' : 'blocked'}:${path}`
	}
	if (status >= 500) {
		return `network:${path}:HTTP ${status}`
	}
	return status === 200 ? null : `invalid-response:${path}:HTTP ${status}`
}

const envelopeData = (body: string, path: string): unknown => {
	let decoded: unknown
	try {
		decoded = JSON.parse(body)
	} catch {
		throw cdError(`${looksLikeChallenge(body) ? 'challenge' : 'invalid-response'}:${path}`)
	}
	const envelope = objectValue(decoded)
	if (!envelope || !Object.hasOwn(envelope, 'd')) {
		throw cdError(`invalid-response:${path}`)
	}
	return envelope.d
}

export const jsonRequest = async (
	transport: Transport,
	path: string,
	body: Record<string, unknown>,
): Promise<unknown> => {
	const response = await send(transport, path, body)
	const failure = statusFailure(response, path)
	if (failure) {
		throw cdError(failure)
	}
	return envelopeData(response.body, path)
}

const baseBody = (): Record<string, unknown> => ({
	iLang: 1,
	sAppID: APP_ID,
	sUserDesc: USER_DESCRIPTION,
})

const stationSearchBody = (station: CdSellerStation): Record<string, unknown> => ({
	...baseBody(),
	sMask: station.searchName,
	iMaxCount: 10,
})

const sessionBody = (): Record<string, unknown> => ({
	...baseBody(),
	sUser: '',
	sPwd: '',
	iTokenType: 1,
	oRegisterNotificationsSettings: {
		iNotificationMask: 2047,
		iInitialAdvance: 30,
		iDelayLimit: 5,
		iChangeAdvance: 5,
		iGetOffAdvance: 5,
	},
})

const stationSearchResult = (value: unknown, expected: CdSellerStation): CdListStation | null => {
	if (!Array.isArray(value)) {
		return null
	}
	const found = value.some(raw => {
		const station = objectValue(objectValue(raw)?.oItem)
		return integer(station?.iListID) === expected.searchListId && station?.sName === expected.searchName
	})
	return found ? { iListID: expected.searchListId, sName: expected.searchName } : null
}

/** Look up both ends by CD's own list ids, then open an anonymous session. */
export const openCdSession = async (transport: Transport, route: CdSellerRoute): Promise<CdSession> => {
	const [rawOrigin, rawDestination] = await Promise.all([
		jsonRequest(transport, STATION_SEARCH, stationSearchBody(route.origin)),
		jsonRequest(transport, STATION_SEARCH, stationSearchBody(route.destination)),
	])
	const origin = stationSearchResult(rawOrigin, route.origin)
	const destination = stationSearchResult(rawDestination, route.destination)
	if (!origin || !destination) {
		throw cdError('unsupported-response:station')
	}
	const session = objectValue(await jsonRequest(transport, 'CreateSession', sessionBody()))
	const sessionId = stringValue(session?.sSessionID)
	if (!sessionId) {
		throw cdError('incomplete-response:CreateSession')
	}
	return { sessionId, origin, destination }
}
