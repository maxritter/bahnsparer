import type { SellerProviderFailure } from './seller-quotes.js'
import type { CdSellerStation } from './seller-cd-types.js'
import type { Transport, TransportResponse } from './types.js'
import { objectValue } from './seller-cd-values.js'

const API_BASE = 'https://ipws.cdis.cz/IP.svc/'
const APP_ID = '{A6AB5B3E-8A7E-4E84-9DC8-801561CE886F}'
const USER_DESCRIPTION = '294|34|MCP-Client|^|mcp-cd-server|en|US|440|1080|2154|1.0.0'

interface JsonSuccess {
	ok: true
	data: unknown
}

interface JsonFailure {
	ok: false
	failure: SellerProviderFailure
}

export type CdJsonResult = JsonSuccess | JsonFailure

const failure = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
	message: string,
): JsonFailure => ({ ok: false, failure: { code, retryable, message } })

const invalidResponse = (message: string): JsonFailure => failure('invalid-response', false, message)

const challengeFailure = (path: string): JsonFailure =>
	failure('challenge', false, `\u010cD ${path} verlangt eine interaktive Pr\u00fcfung.`)

const looksLikeChallenge = (body: string): boolean =>
	/captcha|turnstile|verify you are human|datadome|cloudflare/i.test(body)

const isAuthStatus = (status: number): boolean => status === 401 || status === 403

/** Classify every non-200 answer; null means the body may be decoded. */
const statusFailure = (response: TransportResponse, path: string): JsonFailure | null => {
	const { status } = response
	if (status === 429) {
		return failure('rate-limited', true, `\u010cD ${path} begrenzt die Anfragen.`)
	}
	if (isAuthStatus(status)) {
		return looksLikeChallenge(response.body)
			? challengeFailure(path)
			: failure('blocked', false, `\u010cD ${path} blockiert die Anfrage.`)
	}
	if (status === 200) {
		return null
	}
	const message = `\u010cD ${path} antwortet mit HTTP ${status}.`
	return status >= 500 ? failure('network', true, message) : invalidResponse(message)
}

const decodeEnvelope = (body: string, path: string): CdJsonResult => {
	let decoded: unknown
	try {
		decoded = JSON.parse(body) as unknown
	} catch {
		return looksLikeChallenge(body)
			? challengeFailure(path)
			: invalidResponse(`\u010cD ${path} liefert kein g\u00fcltiges JSON.`)
	}
	const envelope = objectValue(decoded)
	if (!envelope || !Object.hasOwn(envelope, 'd')) {
		return invalidResponse(`\u010cD ${path} liefert keine Nutzdaten.`)
	}
	return { ok: true, data: envelope.d }
}

/** POST one CD API call and classify transport, status and envelope failures. */
export const postCdJson = async (
	transport: Transport,
	path: string,
	body: Record<string, unknown>,
): Promise<CdJsonResult> => {
	let response: TransportResponse
	try {
		response = await transport({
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
		return failure('network', true, `\u010cD ${path} ist nicht erreichbar.`)
	}
	return statusFailure(response, path) ?? decodeEnvelope(response.body, path)
}

export const CD_PASSENGER = { oPassenger: { iPassengerId: 5 }, iCount: 1, iAge: -1 }

const baseBody = (): Record<string, unknown> => ({
	iLang: 1,
	sAppID: APP_ID,
	sUserDesc: USER_DESCRIPTION,
})

export const cdStationSearchBody = (station: CdSellerStation): Record<string, unknown> => ({
	...baseBody(),
	sMask: station.searchName,
	iMaxCount: 10,
})

export const cdSessionBody = (): Record<string, unknown> => ({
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
