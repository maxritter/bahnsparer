import {
	createAutomatedSellerBookingLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import {
	sellerCheckoutErrorScript, type SellerCheckoutFlow,
} from './seller-checkout-runtime.js'
import {
	TRENITALIA_SELLER_ID, type TrenitaliaCookieJar, type TrenitaliaExactBookingContext,
	type TrenitaliaExactBookingLink, type TrenitaliaExactBookingResolver,
} from './seller-trenitalia.js'
import { checkoutHandoff } from './seller-trenitalia-checkout-handoff.js'
import { handoffMatchesState } from './seller-trenitalia-checkout-state.js'
import {
	exactTrenitaliaPage, pageScript, TRENITALIA_BFF_PATH, TRENITALIA_BOOTSTRAP_BODY, TRENITALIA_ORIGIN,
	TRENITALIA_TRAVELLERS_BODY, TRENITALIA_WEB_PATH,
} from './seller-trenitalia-checkout-page.js'
import type { SellerTravelClass } from './seller-quotes.js'
import type { TransportRequest } from './types.js'

export { createTrenitaliaCheckoutHandoffStore } from './seller-trenitalia-checkout-store.js'

const TRENITALIA_ENTRY_URL = `${TRENITALIA_ORIGIN}${TRENITALIA_WEB_PATH}?cid=app&lang=en`
const SESSION_METHODS: ReadonlySet<string> = new Set(['GET', 'POST', 'PUT', 'DELETE'])

export interface TrenitaliaCheckoutLegProof {
	originId: string
	destinationId: string
	originName: string
	destinationName: string
	departure: string
	arrival: string
	trainCategory: string
	trainNumber: string
}

export interface TrenitaliaCheckoutSelectedOffer {
	serviceId: number
	offerId: number
	serviceName: string
	offerName: string
	amountEur: number
	seatReservationIncluded: boolean
	defaultSelected: boolean
}

/** Sanitized proof retained only until an exact Trenitalia checkout is opened. */
export interface TrenitaliaCheckoutHandoff {
	originId: string
	destinationId: string
	originName: string
	destinationName: string
	isoDay: string
	departureTime: string
	travelClass: SellerTravelClass
	fareId: string
	linkFareName: string
	fareName: string
	serviceName: string
	totalEur: number
	seatReservationIncluded: boolean
	legs: readonly TrenitaliaCheckoutLegProof[]
	selectedOffers: readonly TrenitaliaCheckoutSelectedOffer[]
}

export interface TrenitaliaCheckoutHandoffStore {
	put (handoff: TrenitaliaCheckoutHandoff): string | null
	take (token: string): TrenitaliaCheckoutHandoff | null
	discard (token: string): void
}

export interface TrenitaliaCheckoutHandoffStoreOptions {
	now?: () => number
	randomBytes?: (length: number) => Uint8Array
	ttlMs?: number
	maxEntries?: number
}

const sessionRequestAllowed = (request: TransportRequest): boolean => {
	let url: URL
	try {
		url = new URL(request.url)
	} catch {
		throw new Error('Invalid Trenitalia request URL')
	}
	return url.origin === TRENITALIA_ORIGIN && url.pathname.startsWith(TRENITALIA_BFF_PATH) &&
		SESSION_METHODS.has(request.method)
}

/** Serialize Trenitalia quote sessions when the platform transport owns one shared cookie jar. */
export const createSerializedTrenitaliaCookieJar = (): TrenitaliaCookieJar => {
	let tail: Promise<void> = Promise.resolve()
	return {
		async createSession () {
			let releaseLock = (): void => undefined
			const released = new Promise<void>(resolve => {
				releaseLock = resolve
			})
			const previous = tail
			tail = previous.then(() => released)
			await previous
			let closed = false
			return {
				async request (transport, request) {
					if (closed) {
						throw new Error('Trenitalia cookie session is closed')
					}
					if (!sessionRequestAllowed(request)) {
						throw new Error('Request outside the Trenitalia cookie session')
					}
					return transport(request)
				},
				async close () {
					if (closed) {
						return
					}
					closed = true
					releaseLock()
				},
			}
		},
	}
}

/** Stores the handoff and links to it; a link that cannot be built drops the handoff again. */
const storedBookingLink = (
	store: TrenitaliaCheckoutHandoffStore,
	context: TrenitaliaExactBookingContext,
	handoff: TrenitaliaCheckoutHandoff,
): TrenitaliaExactBookingLink | null => {
	const token = store.put(handoff)
	const link = token
		? createAutomatedSellerBookingLink(TRENITALIA_SELLER_ID, context.request, handoff.fareId, handoff.linkFareName, token)
		: null
	if (token && !link) {
		store.discard(token)
	}
	return link ? { ...link, precision: 'fare', automation: 'same-origin-webview' } : null
}

/** Convert one verified final quote into an expiring, one-click Trenitalia checkout. */
export const createTrenitaliaAutomatedBookingResolver = (
	store: TrenitaliaCheckoutHandoffStore,
): TrenitaliaExactBookingResolver => async (context): Promise<TrenitaliaExactBookingLink | null> => {
	const handoff = checkoutHandoff(context)
	return handoff ? storedBookingLink(store, context, handoff) : null
}

/** The handoff a checkout state may use: claimed once from the store, then reused while it matches. */
const claimHandoff = (
	claimed: Map<string, TrenitaliaCheckoutHandoff>,
	store: TrenitaliaCheckoutHandoffStore,
	state: AutomatedSellerCheckoutState,
): TrenitaliaCheckoutHandoff | null => {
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

const pageBody = (page: 'entry' | 'travellers'): string =>
	page === 'entry' ? TRENITALIA_BOOTSTRAP_BODY : TRENITALIA_TRAVELLERS_BODY

/** Trusted local flow that reveals Trenitalia only after a fresh exact final-cart proof. */
export const createTrenitaliaSellerCheckoutFlow = (
	store: TrenitaliaCheckoutHandoffStore,
): SellerCheckoutFlow => {
	const claimed = new Map<string, TrenitaliaCheckoutHandoff>()
	return {
		providerId: TRENITALIA_SELLER_ID,
		title: 'Trenitalia',
		entryUrl: () => TRENITALIA_ENTRY_URL,
		allowsUrl: url => exactTrenitaliaPage(url) !== null,
		scriptFor: (url, state) => {
			const page = exactTrenitaliaPage(url)
			const handoff = claimHandoff(claimed, store, state)
			if (!page || !handoff || !state.handoffToken) {
				return sellerCheckoutErrorScript(
					TRENITALIA_SELLER_ID, 'Trenitalia-Buchungsdaten sind abgelaufen',
				)
			}
			return pageScript(handoff, state.handoffToken, pageBody(page))
		},
		isReadyUrl: url => exactTrenitaliaPage(url) === 'travellers',
		finish: state => {
			if (!state.handoffToken) {
				return
			}
			claimed.delete(state.handoffToken)
			store.discard(state.handoffToken)
		},
	}
}
