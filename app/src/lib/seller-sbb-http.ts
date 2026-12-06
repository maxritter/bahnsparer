import type { SellerProviderFailure, SellerQuoteRequest, SellerQuoteResult } from './seller-quotes.js'
import type { Transport, TransportRequest, TransportResponse } from './types.js'
import type { SbbRequestSigner } from './seller-sbb.js'
import { SBB_WEB_USER_AGENT, type MatchingTrip } from './seller-sbb-trips.js'

const KEY_ENDPOINT = 'https://shop.sbb.ch/offers/assets/keys/api-keys.json'
const OFFERS_ENDPOINT = 'https://shop.sbb.ch/zvs/offers/ir/api/anonymous/ip/trip-offers'
const SHOP_ORIGIN = 'https://shop.sbb.ch'
const SHOP_REFERER = `${SHOP_ORIGIN}/offers/`
const API_KEY_LENGTH = 32
const DEFAULT_ADULT_AGE = 30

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

const responseFailure = (status: number): SellerQuoteResult => {
	if (status === 429) {
		return failure('rate-limited', true)
	}
	if (status === 401 || status === 403) {
		return failure('blocked', false)
	}
	if (status >= 500) {
		return failure('network', true)
	}
	return failure('invalid-response', false)
}

export const noQuotes = (): SellerQuoteResult => ({ kind: 'success', quotes: [] })

const representativeBirthDate = (request: SellerQuoteRequest): string => {
	const year = Number(request.isoDay.slice(0, 4))
	const age = request.travellers[0]?.age ?? DEFAULT_ADULT_AGE
	return `${year - age}-01-01T00:00:00.000Z`
}

const signedHeaders = async (
	apiKey: string,
	signer: SbbRequestSigner,
	ids: { processId: string, correlationId: string },
): Promise<Record<string, string>> => {
	const requestId = signer.randomId()
	return {
		Accept: 'application/json',
		'Channel-ID': '41',
		'Content-Language': 'en',
		'Kommlog-Sender-App': 'WebshopOffersWeb',
		'Process-ID': ids.processId,
		'Request-ID': requestId,
		'Correlation-ID': ids.correlationId,
		'X-API-Key': apiKey,
		'X-Dynamic-Key': await signer.dynamicKey(requestId),
		Origin: SHOP_ORIGIN,
		Referer: SHOP_REFERER,
		'User-Agent': SBB_WEB_USER_AGENT,
		'Content-Type': 'application/json',
	}
}

/** Loads SBB's public webshop API key once; a failed load is retried on the next quote. */
export const createApiKeyLoader = (transport: Transport): (() => Promise<string | null>) => {
	let cachedApiKey: string | null = null
	return async () => {
		if (cachedApiKey !== null) {
			return cachedApiKey
		}
		const response = await transport({
			url: KEY_ENDPOINT,
			method: 'GET',
			headers: { Accept: 'application/json', Referer: SHOP_REFERER, 'User-Agent': SBB_WEB_USER_AGENT },
			body: null,
		})
		if (response.status !== 200) {
			return null
		}
		const apiKey = parseJson<{ webshopOffersApiKey?: string }>(response.body)?.webshopOffersApiKey
		if (apiKey?.length !== API_KEY_LENGTH) {
			return null
		}
		cachedApiKey = apiKey
		return cachedApiKey
	}
}

export type Step<T> = { ok: true, value: T } | { ok: false, result: SellerQuoteResult }

export const stop = <T>(result: SellerQuoteResult): Step<T> => ({ ok: false, result })

/** Parse a 200 JSON answer, or classify why there is none. */
export const parsedResponse = <T>(response: TransportResponse): Step<T> => {
	if (response.status !== 200) {
		return stop(responseFailure(response.status))
	}
	const parsed = parseJson<T>(response.body)
	return parsed ? { ok: true, value: parsed } : stop(failure('invalid-response', false))
}

export const offersRequest = async (
	apiKey: string,
	trip: MatchingTrip,
	request: SellerQuoteRequest,
	signer: SbbRequestSigner,
): Promise<TransportRequest> => {
	const processId = signer.randomId()
	const correlationId = signer.randomId()
	const travelerId = signer.randomId()
	return {
		url: OFFERS_ENDPOINT,
		method: 'POST',
		headers: await signedHeaders(apiKey, signer, { processId, correlationId }),
		body: JSON.stringify({
			travelers: [{
				id: travelerId,
				dateOfBirth: representativeBirthDate(request),
				reduction: { reductionCardCodes: [] },
			}],
			trips: [{ tripDirection: 'OUTWARD', tripId: trip.tripId }],
			includeAlternativeTrips: true,
		}),
	}
}
