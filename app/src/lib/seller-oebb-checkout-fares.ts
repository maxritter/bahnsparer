import { createAutomatedSellerBookingLink } from './seller-checkout-link.js'
import type { OebbExactFareContext, OebbExactFareEvidence, OebbExactFareResolution } from './seller-oebb.js'
import type { SellerProviderFailure } from './seller-quotes.js'
import { handoffFrom } from './seller-oebb-checkout-handoff.js'
import { rawFare, type RawFareEvidence } from './seller-oebb-checkout-raw.js'
import type { OebbCheckoutHandoffStore } from './seller-oebb-checkout-store.js'
import { INVALID_RESPONSE, OEBB_SELLER_ID, isPresent, nonFlexTerms } from './seller-oebb-values.js'

export const SAME_ORIGIN_WEBVIEW = 'same-origin-webview'

const MAX_PAGE_FARES = 8
const MAX_PAGE_PAYLOAD = 100_000

/** Failure codes the hidden page may report; anything else reads as a network failure. */
const PAGE_FAILURE_CODES: readonly SellerProviderFailure['code'][] = [
	'rate-limited', 'challenge', 'blocked', INVALID_RESPONSE, 'incomplete-response',
]

type BookedFare =
	| { kind: 'booked', token: string, evidence: OebbExactFareEvidence }
	| { kind: 'failed', token: string | null, code: SellerProviderFailure['code'] }

export const providerFailure = (value: unknown): SellerProviderFailure => {
	const code = PAGE_FAILURE_CODES.find(candidate => candidate === value) ?? 'network'
	return { code, retryable: code === 'network' || code === 'rate-limited', message: null }
}

export const failedResolution = (code: unknown): OebbExactFareResolution =>
	({ kind: 'failure', failure: providerFailure(code) })

/** At most eight fares in a bounded payload, each fully proven, or null. */
const pageFares = (value: unknown): RawFareEvidence[] | null => {
	if (!Array.isArray(value) || value.length > MAX_PAGE_FARES) {
		return null
	}
	try {
		if (JSON.stringify(value).length > MAX_PAGE_PAYLOAD) {
			return null
		}
	} catch {
		return null
	}
	const fares = value.map(rawFare)
	return fares.every(isPresent) ? fares : null
}

const bookedFare = (
	fare: RawFareEvidence,
	context: OebbExactFareContext,
	store: OebbCheckoutHandoffStore,
): BookedFare => {
	const handoff = handoffFrom(context, fare)
	if (!handoff) {
		return { kind: 'failed', token: null, code: INVALID_RESPONSE }
	}
	const token = store.put(handoff)
	if (!token) {
		return { kind: 'failed', token: null, code: 'network' }
	}
	const link = createAutomatedSellerBookingLink(
		OEBB_SELLER_ID, context.request, fare.fareId, fare.fareName, token,
	)
	if (!link) {
		return { kind: 'failed', token, code: INVALID_RESPONSE }
	}
	return {
		kind: 'booked',
		token,
		evidence: {
			...fare,
			terms: nonFlexTerms(),
			booking: { ...link, precision: 'fare', automation: SAME_ORIGIN_WEBVIEW },
		},
	}
}

/** Store one handoff per fare; any failure discards every handoff created so far. */
const bookedFares = (
	fares: readonly RawFareEvidence[],
	context: OebbExactFareContext,
	store: OebbCheckoutHandoffStore,
): OebbExactFareResolution => {
	const createdTokens: string[] = []
	const evidence: OebbExactFareEvidence[] = []
	for (const fare of fares) {
		const booked = bookedFare(fare, context, store)
		if (booked.token !== null) {
			createdTokens.push(booked.token)
		}
		if (booked.kind === 'failed') {
			for (const token of createdTokens) {
				store.discard(token)
			}
			return failedResolution(booked.code)
		}
		evidence.push(booked.evidence)
	}
	return { kind: 'success', fares: evidence }
}

export const resolutionFrom = (
	value: unknown,
	context: OebbExactFareContext,
	store: OebbCheckoutHandoffStore,
): OebbExactFareResolution => {
	const fares = pageFares(value)
	return fares ? bookedFares(fares, context, store) : failedResolution(INVALID_RESPONSE)
}
