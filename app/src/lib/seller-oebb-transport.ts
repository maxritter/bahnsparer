import type { SellerProviderFailure } from './seller-quotes.js'
import type { OebbStationRecord } from './seller-oebb.js'
import type { Transport, TransportRequest, TransportResponse } from './types.js'
import { INVALID_RESPONSE, failureValue } from './seller-oebb-values.js'

const OEBB_API_ORIGIN = 'https://shop.oebbtickets.at'
export const TOKEN_ENDPOINT = `${OEBB_API_ORIGIN}/api/domain/v1/anonymousToken`
export const INIT_ENDPOINT = `${OEBB_API_ORIGIN}/api/domain/v1/initUserData`
export const TRAVEL_ACTIONS_ENDPOINT = `${OEBB_API_ORIGIN}/api/offer/v2/travelActions`
export const TIMETABLE_ENDPOINT = `${OEBB_API_ORIGIN}/api/hafas/v4/timetable`
export const PRICES_ENDPOINT = `${OEBB_API_ORIGIN}/api/offer/v1/prices`
export const OFFERS_ENDPOINT = `${OEBB_API_ORIGIN}/api/offer/v6/offers`

interface DirectSuccess {
	ok: true
	data: unknown
}

export interface DirectFailure {
	ok: false
	failure: SellerProviderFailure
}

type DirectResult = DirectSuccess | DirectFailure

const responseFailure = (response: TransportResponse): SellerProviderFailure | null => {
	if (response.status === 429) {
		return failureValue('rate-limited', true)
	}
	if (response.status === 401 || response.status === 403) {
		return /captcha|challenge|just a moment|temporarily restricted/i.test(response.body)
			? failureValue('challenge', false)
			: failureValue('blocked', false)
	}
	if (response.status === 408 || response.status >= 500) {
		return failureValue('network', true)
	}
	return response.status >= 200 && response.status < 300
		? null
		: failureValue(INVALID_RESPONSE, false)
}

export const requestRaw = async (
	transport: Transport,
	request: TransportRequest,
): Promise<{ ok: true, response: TransportResponse } | DirectFailure> => {
	let response: TransportResponse
	try {
		response = await transport(request)
	} catch {
		return { ok: false, failure: failureValue('network', true) }
	}
	const requestFailure = responseFailure(response)
	return requestFailure
		? { ok: false, failure: requestFailure }
		: { ok: true, response }
}

export const requestJson = async (
	transport: Transport,
	request: TransportRequest,
): Promise<DirectResult> => {
	const result = await requestRaw(transport, request)
	if (!result.ok) {
		return result
	}
	try {
		const data: unknown = JSON.parse(result.response.body)
		return { ok: true, data }
	} catch {
		return { ok: false, failure: failureValue(INVALID_RESPONSE, false) }
	}
}

const baseHeaders = (accessToken?: string): Record<string, string> => ({
	Accept: 'application/json, text/plain, */*',
	Channel: 'inet',
	...(accessToken ? { AccessToken: accessToken } : {}),
	...(accessToken ? { 'Content-Type': 'application/json' } : {}),
})

export const getRequest = (url: string, accessToken?: string): TransportRequest => ({
	url,
	method: 'GET',
	headers: baseHeaders(accessToken),
	body: null,
})

export const postRequest = (
	url: string,
	body: Record<string, unknown>,
	accessToken: string,
): TransportRequest => ({
	url,
	method: 'POST',
	headers: baseHeaders(accessToken),
	body: JSON.stringify(body),
})

export const stationPayload = (station: OebbStationRecord): Record<string, unknown> => ({
	number: station.searchNumber,
	longitude: station.longitude,
	latitude: station.latitude,
	name: station.name,
	meta: station.meta,
})

export const directPassenger = (id: number): Record<string, unknown> => ({
	me: false,
	remembered: false,
	markedForDeath: false,
	challengedFlags: {
		hasHandicappedPass: false,
		hasAssistanceDog: false,
		hasWheelchair: false,
		hasAttendant: false,
	},
	cards: [],
	relations: [],
	id,
	type: 'ADULT',
	birthdateChangeable: true,
	birthdateDeletable: true,
	nameChangeable: true,
	passengerDeletable: true,
})

export const debugFilter = (): Record<string, boolean> => ({
	noAggregationFilter: false,
	noEqclassFilter: false,
	noNrtpathFilter: false,
	noPaymentFilter: false,
	useTripartFilter: false,
	noVbxFilter: false,
	noCategoriesFilter: false,
})
