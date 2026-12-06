import type { SellerProviderFailure } from './seller-quotes.js'
import type { Transport, TransportResponse } from './types.js'
import type { PreparedRequest } from './seller-mav-request.js'
import { shiftedInstant } from './seller-mav-values.js'

export const MAV_OFFER_ENDPOINT =
	'https://jegy-a.mav.hu/IK_API_PROD/api/OfferRequestApi/GetOfferRequest'

const MAV_ORIGIN = 'https://jegy.mav.hu'
const MAV_REFERER = `${MAV_ORIGIN}/`
const BROWSER_USER_AGENT =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
	'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const INVALID_RESPONSE = 'invalid-response'

interface JsonSuccess {
	ok: true
	data: unknown
}

interface JsonFailure {
	ok: false
	failure: SellerProviderFailure
}

export type JsonResult = JsonSuccess | JsonFailure

export const requestBody = (prepared: PreparedRequest): Record<string, unknown> | null => {
	const travelReturnDate = shiftedInstant(prepared.departure, 30)
	if (!travelReturnDate) {
		return null
	}
	return {
		offerkind: '4',
		startStationCode: prepared.origin.code,
		innerStationsCodes: prepared.legs.slice(0, -1).map(leg => leg.destination.code),
		endStationCode: prepared.destination.code,
		modalities: [100],
		passangers: [{
			passengerCount: 1,
			passengerId: 0,
			customerTypeKey: '44',
			customerDiscountsKeys: [],
		}],
		isOneWayTicket: true,
		isTravelEndTime: false,
		isSupplementaryTicketsOnly: false,
		hasHungaryPass: false,
		travelStartDate: prepared.departure,
		travelReturnDate,
		selectedServices: [50],
		selectedSearchServices: ['BUDAPESTI_HELYI_KOZLEKEDESSEL'],
		eszkozSzamok: [],
		isOfDetailedSearch: false,
		isFromTimeTable: false,
	}
}

const looksLikeAccessBlock = (body: string): boolean =>
	/access (?:was )?denied|access policy|session could not be established|hozz\u00e1f\u00e9r\u00e9si szab\u00e1lyzat/i.test(body)

const looksLikeChallenge = (body: string): boolean =>
	/captcha|recaptcha|verify you are human|cloudflare|akamai/i.test(body)

const failed = (code: SellerProviderFailure['code'], retryable: boolean): JsonFailure =>
	({ ok: false, failure: { code, retryable, message: null } })

interface ResponseRule {
	matches: (response: TransportResponse) => boolean
	code: SellerProviderFailure['code']
	retryable: boolean
}

/** Response classifications in priority order; the first match wins. */
const RESPONSE_RULES: readonly ResponseRule[] = [
	{ matches: response => response.status === 429, code: 'rate-limited', retryable: true },
	{ matches: response => looksLikeAccessBlock(response.body), code: 'blocked', retryable: false },
	{ matches: response => looksLikeChallenge(response.body), code: 'challenge', retryable: false },
	{ matches: response => response.status === 401 || response.status === 403, code: 'blocked', retryable: false },
	{ matches: response => response.status >= 500, code: 'network', retryable: true },
	{ matches: response => response.status !== 200, code: INVALID_RESPONSE, retryable: false },
]

const sendOffer = async (
	transport: Transport,
	sessionId: string,
	body: Record<string, unknown>,
): Promise<TransportResponse | null> => {
	try {
		return await transport({
			url: MAV_OFFER_ENDPOINT,
			method: 'POST',
			headers: {
				Accept: 'application/json, text/plain, */*',
				'Content-Type': 'application/json; charset=UTF-8',
				Language: 'en',
				Origin: MAV_ORIGIN,
				Referer: MAV_REFERER,
				'User-Agent': BROWSER_USER_AGENT,
				UserSessionId: JSON.stringify(sessionId),
			},
			body: JSON.stringify(body),
		})
	} catch {
		return null
	}
}

const parsedJson = (body: string): JsonResult => {
	try {
		const data: unknown = JSON.parse(body)
		return { ok: true, data }
	} catch {
		return failed(INVALID_RESPONSE, false)
	}
}

export const postOffer = async (
	transport: Transport,
	sessionId: string,
	body: Record<string, unknown>,
): Promise<JsonResult> => {
	const response = await sendOffer(transport, sessionId, body)
	if (!response) {
		return failed('network', true)
	}
	const rule = RESPONSE_RULES.find(candidate => candidate.matches(response))
	return rule ? failed(rule.code, rule.retryable) : parsedJson(response.body)
}
