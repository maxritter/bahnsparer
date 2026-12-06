import {
	createAutomatedSellerBookingLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import {
	sellerCheckoutErrorScript, type SellerCheckoutFlow,
} from './seller-checkout-runtime.js'
import { CD_SELLER_ID, CD_SELLER_NAME } from './seller-cd-values.js'
import type { CdExactBookingResolver } from './seller-cd-types.js'
import { CD_EMPTY_CART_COUNTERS, CD_ENTRY_URL } from './seller-cd-checkout-input.js'
import {
	cdHandoffFrom, cdStateMatchesHandoff, type CdSellerCheckoutHandoff, type CdSellerCheckoutStore,
} from './seller-cd-checkout-handoff.js'
import { cdPageScript, exactCdPage, type CdPage } from './seller-cd-checkout-script.js'

export {
	createCdSellerCheckoutStore,
	type CdSellerCheckoutHandoff,
	type CdSellerCheckoutStore,
	type CdSellerCheckoutStoreOptions,
} from './seller-cd-checkout-handoff.js'
export {
	createCdWebFareEvidenceResolver,
	type CdFareEvidenceDiagnostic,
	type CdWebFareEvidenceResolverOptions,
} from './seller-cd-checkout-resolver.js'

/** Turn an exact web-proven CD fare into a short-lived automatic checkout. */
export const createCdAutomatedBookingResolver = (
	store: CdSellerCheckoutStore,
): CdExactBookingResolver => async context => {
	const handoff = cdHandoffFrom(context)
	const token = handoff ? store.put(handoff) : null
	if (!handoff || !token) {
		return null
	}
	const link = createAutomatedSellerBookingLink(
		CD_SELLER_ID, context.request, handoff.fare.fareId, handoff.fare.fareName, token,
	)
	if (!link) {
		store.discard(token)
		return null
	}
	return { ...link, precision: 'fare', automation: 'same-origin-webview' }
}

/** Whether a CD cart counter names exactly zero items and zero CZK after whitespace normalization only. */
export const cdCartCounterIsEmpty = (value: string): boolean => {
	const compact = value.toLowerCase().replaceAll(/[\s\u00a0\u202f]+/g, '')
	return (CD_EMPTY_CART_COUNTERS as readonly string[]).includes(compact)
}

interface HandoffClaims {
	claim (state: AutomatedSellerCheckoutState): CdSellerCheckoutHandoff | null
	release (token: string): void
}

/** Claimed handoffs stay with their checkout until it finishes; each must keep matching its link. */
const createHandoffClaims = (store: CdSellerCheckoutStore): HandoffClaims => {
	const claimed = new Map<string, CdSellerCheckoutHandoff>()
	const claimNew = (token: string, state: AutomatedSellerCheckoutState): CdSellerCheckoutHandoff | null => {
		const handoff = store.take(token)
		if (!handoff || !cdStateMatchesHandoff(handoff, state)) {
			return null
		}
		claimed.set(token, handoff)
		return handoff
	}
	return {
		claim (state) {
			const token = state.handoffToken
			if (!token) {
				return null
			}
			const existing = claimed.get(token)
			if (!existing) {
				return claimNew(token, state)
			}
			return cdStateMatchesHandoff(existing, state) ? existing : null
		},
		release (token) {
			claimed.delete(token)
			store.discard(token)
		},
	}
}

const checkoutScript = (page: CdPage | null, handoff: CdSellerCheckoutHandoff | null): string | null => {
	if (!page || !handoff) {
		return sellerCheckoutErrorScript(CD_SELLER_ID, 'CD-Buchungsdaten sind abgelaufen')
	}
	return page === 'transition' ? null : cdPageScript(handoff, page, 'checkout', null, handoff.fare)
}

/** Trusted CD flow that selects the exact route and fare, then stops before the cart. */
export const createCdSellerCheckoutFlow = (store: CdSellerCheckoutStore): SellerCheckoutFlow => {
	const claims = createHandoffClaims(store)
	return {
		providerId: CD_SELLER_ID,
		title: CD_SELLER_NAME,
		persistWebViewData: true,
		entryUrl: () => CD_ENTRY_URL,
		allowsUrl: url => exactCdPage(url) !== null,
		scriptFor: (url, state) => {
			const page = exactCdPage(url)
			const handoff = claims.claim(state)
			return checkoutScript(page, handoff)
		},
		isReadyUrl: url => exactCdPage(url) === 'journey',
		finish: state => {
			if (state.handoffToken) {
				claims.release(state.handoffToken)
			}
		},
	}
}
