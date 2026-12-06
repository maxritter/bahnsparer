import {
	createAutomatedSellerBookingLink, type AutomatedSellerCheckoutLeg, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import { sellerCheckoutErrorScript, type SellerCheckoutBrowserClient, type SellerCheckoutFlow } from './seller-checkout-runtime.js'
import type {
	OebbExactBookingResolver, OebbExactFareEvidence, OebbExactFareResolver, OebbReservationBookingResolver,
} from './seller-oebb.js'
import type { SellerQuoteRequest } from './seller-quotes.js'
import { SAME_ORIGIN_WEBVIEW, failedResolution } from './seller-oebb-checkout-fares.js'
import {
	exactFareHandoff, localApiInstant, providerId, webInput,
} from './seller-oebb-checkout-handoff.js'
import { checkoutScriptFor, quotePageScript, type OebbPage } from './seller-oebb-checkout-scripts.js'
import {
	defaultRandomBytes, hexToken, type OebbCheckoutHandoff, type OebbCheckoutHandoffStore, type OebbCheckoutLeg,
} from './seller-oebb-checkout-store.js'
import { OEBB_ENTRY_URL, exactOebbPage, runQuotePage } from './seller-oebb-checkout-webview.js'
import { validReservationEvidence } from './seller-oebb-evidence.js'
import { INVALID_RESPONSE, OEBB_NAME, OEBB_SELLER_ID, sameTrain } from './seller-oebb-values.js'

export {
	createOebbCheckoutHandoffStore, type OebbCheckoutHandoff, type OebbCheckoutHandoffStore,
	type OebbCheckoutHandoffStoreOptions,
} from './seller-oebb-checkout-store.js'

const DEFAULT_QUOTE_TIMEOUT_MS = 45_000
const MIN_QUOTE_TIMEOUT_MS = 1000
const MAX_QUOTE_TIMEOUT_MS = 120_000
const REQUEST_ID = /^[a-f0-9]{32}$/
const SEAT_RESERVATION_NAME = 'Seat reservation'

/** The page on which each handoff kind is ready for the traveller. */
const READY_PAGE: Readonly<Record<OebbCheckoutHandoff['kind'], OebbPage>> = {
	ticket: 'offer',
	reservation: 'reservation',
}

export interface OebbWebViewQuoteResolverOptions {
	client: SellerCheckoutBrowserClient
	store: OebbCheckoutHandoffStore
	timeoutMs?: number
	randomBytes?: (length: number) => Uint8Array
}

type RequestIdResult = { ok: true, id: string } | { ok: false, code: 'network' | typeof INVALID_RESPONSE }

const validQuoteTimeout = (timeoutMs: number): boolean =>
	Number.isFinite(timeoutMs) && timeoutMs >= MIN_QUOTE_TIMEOUT_MS && timeoutMs <= MAX_QUOTE_TIMEOUT_MS

const quoteRequestId = (randomBytes: (length: number) => Uint8Array): RequestIdResult => {
	let id: string
	try {
		id = hexToken(randomBytes(16))
	} catch {
		return { ok: false, code: 'network' }
	}
	return REQUEST_ID.test(id) ? { ok: true, id } : { ok: false, code: INVALID_RESPONSE }
}

/**
 * Resolve final OEBB fares in an isolated hidden official page. Native direct
 * HTTP remains injectable through OebbExactFareResolver when Cloudflare allows it.
 */
export const createOebbWebViewQuoteResolver = ({
	client,
	store,
	timeoutMs = DEFAULT_QUOTE_TIMEOUT_MS,
	randomBytes = defaultRandomBytes,
}: OebbWebViewQuoteResolverOptions): OebbExactFareResolver => async context => {
	const expected = webInput(context)
	if (!expected || !validQuoteTimeout(timeoutMs)) {
		return failedResolution(INVALID_RESPONSE)
	}
	const requestId = quoteRequestId(randomBytes)
	if (!requestId.ok) {
		return failedResolution(requestId.code)
	}
	return runQuotePage({
		client, store, timeoutMs, context, requestId: requestId.id, script: quotePageScript(expected, requestId.id),
	})
}

const sameHandoffTrip = (state: AutomatedSellerCheckoutState, handoff: OebbCheckoutHandoff): boolean =>
	state.originId === handoff.originId && state.destinationId === handoff.destinationId &&
	state.isoDay === handoff.isoDay

const sameHandoffFare = (state: AutomatedSellerCheckoutState, handoff: OebbCheckoutHandoff): boolean =>
	state.travelClass === 'second' && state.fareId === handoff.fareId && state.fareName === handoff.fareName

const sameHandoffSchedule = (leg: AutomatedSellerCheckoutLeg, handoffLeg: OebbCheckoutLeg): boolean =>
	localApiInstant(leg.departure) === handoffLeg.departure &&
	localApiInstant(leg.arrival) === handoffLeg.arrival && sameTrain(leg, handoffLeg)

const handoffMatchesState = (
	handoff: OebbCheckoutHandoff,
	state: AutomatedSellerCheckoutState,
): boolean => {
	if (state.providerId !== OEBB_SELLER_ID || !state.handoffToken || !sameHandoffTrip(state, handoff) ||
		!sameHandoffFare(state, handoff)) {
		return false
	}
	const leg = state.legs.length === 1 ? state.legs[0] : undefined
	return leg?.originId === handoff.originId && leg.destinationId === handoff.destinationId &&
		sameHandoffSchedule(leg, handoff.leg)
}

/** Trusted OEBB flow that stops after the exact fare is selected and before passenger/order steps. */
export const createOebbSellerCheckoutFlow = (store: OebbCheckoutHandoffStore): SellerCheckoutFlow => {
	const claimed = new Map<string, OebbCheckoutHandoff>()
	const claim = (state: AutomatedSellerCheckoutState): OebbCheckoutHandoff | null => {
		const token = state.handoffToken
		if (!token) {
			return null
		}
		const handoff = claimed.get(token) ?? store.take(token)
		if (!handoff || !handoffMatchesState(handoff, state)) {
			return null
		}
		claimed.set(token, handoff)
		return handoff
	}
	return {
		providerId: OEBB_SELLER_ID,
		title: OEBB_NAME,
		persistWebViewData: false,
		entryUrl: () => OEBB_ENTRY_URL,
		allowsUrl: (url, state) => {
			const page = exactOebbPage(url)
			const handoff = claim(state)
			return page !== null && handoff !== null && (page !== 'reservation' || handoff.kind === 'reservation')
		},
		scriptFor: (url, state) => {
			const page = exactOebbPage(url)
			const handoff = claim(state)
			if (!page || !handoff || !state.handoffToken) {
				return sellerCheckoutErrorScript(
					OEBB_SELLER_ID,
					'Die \u00d6BB-Buchung ist abgelaufen. \u00d6ffne sie erneut.',
				)
			}
			return checkoutScriptFor(page, handoff, state.handoffToken) ?? sellerCheckoutErrorScript(
				OEBB_SELLER_ID,
				'Die \u00d6BB-Buchung konnte nicht vorbereitet werden. \u00d6ffne sie erneut.',
			)
		},
		isReadyUrl: (url, state) => {
			const handoff = claim(state)
			const page = exactOebbPage(url)
			return handoff !== null && page === READY_PAGE[handoff.kind]
		},
		finish: state => {
			if (!state.handoffToken) {
				return
			}
			claimed.delete(state.handoffToken)
			store.discard(state.handoffToken)
		},
	}
}

/** Build the internal link for tests or direct native resolvers that already proved a fare. */
export const createOebbAutomatedFareLink = (
	store: OebbCheckoutHandoffStore,
	request: SellerQuoteRequest,
	handoff: OebbCheckoutHandoff,
): OebbExactFareEvidence['booking'] | null => {
	const token = store.put(handoff)
	if (!token) {
		return null
	}
	const link = createAutomatedSellerBookingLink(
		OEBB_SELLER_ID, request, handoff.fareId, handoff.fareName, token,
	)
	if (!link) {
		store.discard(token)
		return null
	}
	return { ...link, precision: 'fare', automation: SAME_ORIGIN_WEBVIEW }
}

/** Bind a direct native quote to the same one-use exact OEBB checkout flow. */
export const createOebbExactBookingResolver = (
	store: OebbCheckoutHandoffStore,
): OebbExactBookingResolver => async (context, fare) => {
	const handoff = exactFareHandoff(context, fare)
	return handoff ? createOebbAutomatedFareLink(store, context.request, handoff) : null
}

/** Bind an exact reservation-only quote to the shared automatic OEBB flow. */
export const createOebbReservationBookingResolver = (
	store: OebbCheckoutHandoffStore,
): OebbReservationBookingResolver => async ({ fareContext, evidence }) => {
	const expected = webInput(fareContext)
	const originId = providerId(fareContext.request.origin.identifiers)
	const destinationId = providerId(fareContext.request.destination.identifiers)
	if (!expected || !validReservationEvidence(evidence) || !originId || !destinationId) {
		return null
	}
	const handoff: OebbCheckoutHandoff = {
		kind: 'reservation',
		originId,
		destinationId,
		isoDay: fareContext.request.isoDay,
		origin: { ...fareContext.origin },
		destination: { ...fareContext.destination },
		leg: {
			originEva: fareContext.origin.eva,
			destinationEva: fareContext.destination.eva,
			departure: expected.departure,
			arrival: expected.arrival,
			trainCategory: expected.trainCategory,
			trainNumber: expected.trainNumber,
		},
		fareId: evidence.offerId,
		fareName: SEAT_RESERVATION_NAME,
		flexibility: 'NON-FLEX',
		amountEur: evidence.amountEur,
		optionalSeatPriceEur: evidence.amountEur,
	}
	const link = createOebbAutomatedFareLink(store, fareContext.request, handoff)
	return link ? { url: link.href, precision: 'fare', automation: SAME_ORIGIN_WEBVIEW } : null
}
