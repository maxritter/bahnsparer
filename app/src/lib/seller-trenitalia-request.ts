// Trenitalia's LeFrecce BFF requests (ticket solutions plus optional live
// reservation/cart verification for indicative international fares) inside an
// isolated cookie session.

import type { SellerProviderFailure, SellerQuoteResult } from './seller-quotes.js'
import type { TrenitaliaCookieJar, TrenitaliaCookieSession, TrenitaliaStationRecord } from './seller-trenitalia.js'
import type {
	RawCartResponse, RawReservationResponse, RawSolutionEnvelope,
} from './seller-trenitalia-parse.js'
import type { Transport, TransportResponse } from './types.js'

const BFF_BASE = 'https://www.lefrecce.it/Channels.Website.BFF.WEB/website/'
const WEB_BASE = 'https://www.lefrecce.it/Channels.Website.WEB/'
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

/** A request step's value, or the result that ends the quote early. */
export type Step<T> = { ok: true, value: T } | { ok: false, result: SellerQuoteResult }

const jsonHeaders = (): Record<string, string> => ({
	Accept: 'application/json',
	'Accept-Language': 'en-US,en;q=0.9',
	'Content-Type': 'application/json',
	Origin: 'https://www.lefrecce.it',
	Referer: WEB_BASE,
	'X-Requested-With': 'Fetch',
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

export const fetchSolutions = async (
	session: TrenitaliaCookieSession,
	transport: Transport,
	route: ResolvedRoute,
): Promise<Step<RawSolutionsResponse>> => {
	const response = await session.request(transport, {
		url: SOLUTIONS_ENDPOINT,
		method: 'POST',
		headers: jsonHeaders(),
		body: searchBody(route),
	})
	if (response.status !== 200) {
		return { ok: false, result: statusFailure(response) }
	}
	const parsed = parseJson<RawSolutionsResponse>(response.body)
	return parsed ? { ok: true, value: parsed } : { ok: false, result: failure('invalid-response', false) }
}

export interface LiveCartProof {
	reservation: RawReservationResponse
	cart: RawCartResponse
}

export type CartProofResult =
	| { kind: 'verified', proof: LiveCartProof }
	| { kind: 'unavailable' }
	| { kind: 'failure', result: SellerQuoteResult }

const isAccessFailure = (response: TransportResponse): boolean =>
	response.status === 429 || response.status === 403

const deleteCart = async (
	session: TrenitaliaCookieSession,
	transport: Transport,
	cartId: string,
): Promise<void> => {
	try {
		await session.request(transport, {
			url: `${BFF_BASE}cart/${encodeURIComponent(cartId)}`,
			method: 'DELETE',
			headers: jsonHeaders(),
			body: null,
		})
	} catch {
		// Best-effort cleanup of the temporary verification cart.
	}
}

const addSolutionUrl = (cartId: string, solutionId: string, offerKey: string | null): string => {
	const base = `${BFF_BASE}cart/${encodeURIComponent(cartId)}/add?solutionId=${encodeURIComponent(solutionId)}`
	return offerKey ? `${base}&offerId=${encodeURIComponent(offerKey)}` : base
}

/**
 * Verify an indicative search price via Trenitalia's live reservation and cart
 * endpoints, always deleting the temporary cart before returning.
 */
export const verifyIndicativeInCart = async (
	session: TrenitaliaCookieSession,
	transport: Transport,
	cartId: string,
	solutionId: string,
	offerKey: string | null,
): Promise<CartProofResult> => {
	let added = false
	try {
		const addResponse = await session.request(transport, {
			url: addSolutionUrl(cartId, solutionId, offerKey),
			method: 'PUT',
			headers: jsonHeaders(),
			body: '',
		})
		if (isAccessFailure(addResponse)) {
			return { kind: 'failure', result: statusFailure(addResponse) }
		}
		if (addResponse.status !== 200 && addResponse.status !== 204) {
			return { kind: 'unavailable' }
		}
		added = true
		const reservationResponse = await session.request(transport, {
			url: `${BFF_BASE}reservation/create?cartId=${encodeURIComponent(cartId)}`,
			method: 'POST',
			headers: jsonHeaders(),
			body: '',
		})
		if (isAccessFailure(reservationResponse)) {
			return { kind: 'failure', result: statusFailure(reservationResponse) }
		}
		if (reservationResponse.status !== 200) {
			return { kind: 'unavailable' }
		}
		const reservation = parseJson<RawReservationResponse>(reservationResponse.body)
		if (!reservation) {
			return { kind: 'unavailable' }
		}
		const cartResponse = await session.request(transport, {
			url: `${BFF_BASE}cart?cartId=${encodeURIComponent(cartId)}&currentSolutionId=${encodeURIComponent(solutionId)}`,
			method: 'GET',
			headers: jsonHeaders(),
			body: null,
		})
		if (isAccessFailure(cartResponse)) {
			return { kind: 'failure', result: statusFailure(cartResponse) }
		}
		if (cartResponse.status !== 200) {
			return { kind: 'unavailable' }
		}
		const cart = parseJson<RawCartResponse>(cartResponse.body)
		return cart ? { kind: 'verified', proof: { reservation, cart } } : { kind: 'unavailable' }
	} finally {
		if (added) {
			await deleteCart(session, transport, cartId)
		}
	}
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
