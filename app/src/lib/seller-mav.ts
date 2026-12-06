import type { SellerStationIdentity } from './seller-match.js'
import type {
	SellerFareQuote, SellerProviderBlocker, SellerProviderFailure,
	SellerQuoteProvider, SellerQuoteRequest, SellerQuoteResult,
} from './seller-quotes.js'
import type { Transport } from './types.js'
import { exactInternalBooking } from './seller-mav-booking.js'
import {
	MAV_SELLER_ID, MAV_SELLER_NAME, parseRoute, type ParseResult, type QuoteDraft,
} from './seller-mav-offer.js'
import { prepareRequest, type PreparedRequest } from './seller-mav-request.js'
import { postOffer, requestBody } from './seller-mav-transport.js'
import { objectValue } from './seller-mav-values.js'

export { MAV_SELLER_ID } from './seller-mav-offer.js'
export { MAV_OFFER_ENDPOINT } from './seller-mav-transport.js'

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const UNSUPPORTED_RESPONSE = 'unsupported-response'

/** One exact MAV station code resolved from a stable station identity. */
export interface MavStationRecord {
	code: string
	name: string
}

/** A resolver result proving that a controlled MAV WebView restored this fare. */
export interface MavExactBookingLink {
	href: string
	precision: 'fare'
	automation: 'same-origin-webview'
}

/** Evidence handed to the controlled same-origin MAV checkout resolver. */
export interface MavExactBookingContext {
	sessionId: string
	request: SellerQuoteRequest
	offerIdentity: string
	serializedOfferData: string
	fareId: string
	checkoutHuf: number
	nativeEur: number
	rawRoute: Readonly<Record<string, unknown>>
}

/** Restore one exact MAV fare inside the controlled same-origin WebView session. */
export type MavExactBookingResolver = (
	context: MavExactBookingContext,
) => Promise<MavExactBookingLink | null>

/** Dependencies for MAV's anonymous international full-ticket quote flow. */
export interface MavSellerProviderOptions {
	transport: Transport
	resolveStation (station: SellerStationIdentity): MavStationRecord | null
	resolveExactBooking: MavExactBookingResolver
	randomUuid?: () => string
}

/** The two official price fields retained without substituting ECB conversion. */
export interface MavCheckoutEvidence {
	checkout: { amount: number, currency: 'HUF', field: 'amountInDefaultCurrency' }
	native: { amount: number, currency: 'EUR', field: 'amount' }
}

/** A MAV quote carrying its original checkout-currency evidence. */
export interface MavSellerFareQuote extends SellerFareQuote {
	mavCheckoutEvidence: MavCheckoutEvidence
}

type FailureResult = Extract<SellerQuoteResult, { kind: 'failure' }>
type ValidParse = Extract<ParseResult, { kind: 'valid' }>
type OfferDrafts = { kind: 'drafts', drafts: QuoteDraft[] } | SellerQuoteResult
type BookedQuote = { kind: 'quote', quote: MavSellerFareQuote } | FailureResult

const failure = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
): FailureResult => ({ kind: 'failure', failure: { code, retryable, message: null } })

const defaultRandomUuid = (): string => {
	try {
		return globalThis.crypto.randomUUID()
	} catch {
		return ''
	}
}

const sessionIdFrom = (randomUuid: () => string): string | null => {
	try {
		const sessionId = randomUuid()
		return UUID_V4.test(sessionId) ? sessionId : null
	} catch {
		return null
	}
}

/** The first draft for every quote id, in response order. */
const uniqueDrafts = (valid: readonly ValidParse[]): QuoteDraft[] => {
	const seen = new Set<string>()
	return valid.map(result => result.draft).filter(draft => {
		if (seen.has(draft.quote.id)) {
			return false
		}
		seen.add(draft.quote.id)
		return true
	})
}

const draftsFromRoutes = (
	routes: readonly unknown[],
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
	sessionId: string,
): OfferDrafts => {
	const parsed = routes.map(route => parseRoute(route, request, prepared, sessionId))
	const valid = parsed.filter((result): result is ValidParse => result.kind === 'valid')
	if (valid.length === 0 && parsed.some(result => result.kind === 'invalid')) {
		return failure('incomplete-response', false)
	}
	return { kind: 'drafts', drafts: uniqueDrafts(valid) }
}

const offerDrafts = async (
	options: MavSellerProviderOptions,
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
): Promise<OfferDrafts> => {
	const sessionId = sessionIdFrom(options.randomUuid ?? defaultRandomUuid)
	const body = sessionId ? requestBody(prepared) : null
	if (!sessionId || !body) {
		return failure(UNSUPPORTED_RESPONSE, false)
	}
	const response = await postOffer(options.transport, sessionId, body)
	if (!response.ok) {
		return { kind: 'failure', failure: response.failure }
	}
	const root = objectValue(response.data)
	if (!root || !Array.isArray(root.route) || !Array.isArray(root.warningMessages)) {
		return failure('invalid-response', false)
	}
	return root.warningMessages.length > 0
		? failure('incomplete-response', false)
		: draftsFromRoutes(root.route, request, prepared, sessionId)
}

const bookedQuote = async (
	resolveExactBooking: MavExactBookingResolver,
	draft: QuoteDraft,
): Promise<BookedQuote> => {
	let booking: MavExactBookingLink | null
	try {
		booking = await resolveExactBooking(draft.context)
	} catch {
		return failure('network', true)
	}
	if (!exactInternalBooking(booking, draft.context)) {
		return failure(UNSUPPORTED_RESPONSE, false)
	}
	return {
		kind: 'quote',
		quote: { ...draft.quote, booking: { href: booking.href.trim(), precision: booking.precision } },
	}
}

const bookedQuotes = async (
	resolveExactBooking: MavExactBookingResolver,
	drafts: readonly QuoteDraft[],
): Promise<SellerQuoteResult> => {
	const quotes: MavSellerFareQuote[] = []
	for (const draft of drafts) {
		const booked = await bookedQuote(resolveExactBooking, draft)
		if (booked.kind === 'failure') {
			return booked
		}
		quotes.push(booked.quote)
	}
	return { kind: 'success', quotes }
}

/** MAV's fail-closed exact international full-ticket seller. */
export const createMavSellerProvider = (options: MavSellerProviderOptions): SellerQuoteProvider => {
	const blocks = (request: SellerQuoteRequest): SellerProviderBlocker | null =>
		prepareRequest(request, options.resolveStation).blocker

	return {
		id: MAV_SELLER_ID,
		name: MAV_SELLER_NAME,
		blocks,

		async quotes (request): Promise<SellerQuoteResult> {
			const checked = prepareRequest(request, options.resolveStation)
			if (checked.blocker) {
				return { kind: 'success', quotes: [] }
			}
			const offer = await offerDrafts(options, request, checked.prepared)
			return offer.kind === 'drafts' ? bookedQuotes(options.resolveExactBooking, offer.drafts) : offer
		},
	}
}
