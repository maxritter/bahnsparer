import type { AutomatedSellerCheckoutState } from './seller-checkout-link.js'
import {
	createOneUseHandoffStore, type OneUseHandoffStore, type OneUseHandoffStoreOptions,
} from './seller-checkout-handoff.js'

interface CappedHandoff<T> {
	expiresAt: number
	handoff: T
}

/** Drop handoffs past their own bound so they free their slot before eviction. */
const purgeExpired = (capped: Map<string, number>, current: number, discard: (token: string) => void): void => {
	for (const [token, expiresAt] of capped) {
		if (expiresAt <= current) {
			discard(token)
		}
	}
}

/** Evict the oldest entries until one more fits, so token, expiry and handoff leave together. */
const evictOldest = (capped: Map<string, number>, maxEntries: number, discard: (token: string) => void): void => {
	while (capped.size >= maxEntries) {
		const oldest = capped.keys().next().value
		if (oldest === undefined) {
			return
		}
		discard(oldest)
	}
}

/**
 * A one-use store whose entries also expire at a bound the seller sets per handoff,
 * such as an anonymous proposal that ends before the store's own TTL.
 */
export const createExpiryCappedHandoffStore = <T>(
	{ now = Date.now, ttlMs, maxEntries, ...options }: OneUseHandoffStoreOptions & { ttlMs: number, maxEntries: number },
	invalidBoundsMessage: string,
	expiresBy: (handoff: T) => number,
): OneUseHandoffStore<T> => {
	const inner = createOneUseHandoffStore<CappedHandoff<T>>(
		{ now, ttlMs, maxEntries, ...options }, invalidBoundsMessage,
	)
	const capped = new Map<string, number>()
	const discard = (token: string): void => {
		capped.delete(token)
		inner.discard(token)
	}
	return {
		put (handoff) {
			purgeExpired(capped, now(), discard)
			const expiresAt = Math.min(now() + ttlMs, expiresBy(handoff))
			if (!Number.isFinite(expiresAt) || expiresAt <= now()) {
				return null
			}
			// The inner store then never evicts on its own.
			evictOldest(capped, maxEntries, discard)
			const token = inner.put({ expiresAt, handoff })
			if (token) {
				capped.set(token, expiresAt)
			}
			return token
		},
		take (token) {
			// Purge every expired handoff first so a later clock rollback cannot revive one.
			purgeExpired(capped, now(), discard)
			capped.delete(token)
			return inner.take(token)?.handoff ?? null
		},
		discard,
	}
}

/** Whether the WebView state names this seller, a token and the exact linked fare. */
export const checkoutStateMatches = (
	state: AutomatedSellerCheckoutState,
	providerId: string,
	fare: { fareId: string, linkFareName: string },
): boolean =>
	state.providerId === providerId &&
	state.handoffToken !== undefined &&
	state.fareId === fare.fareId &&
	state.fareName === fare.linkFareName

const SAFE_LINK_TEXT = /^[A-Za-z0-9._:@+ -]{1,180}$/

/** ASCII-only fare name for the booking link, or the seller's fallback label. */
export const safeLinkFareName = (value: string, fallback: string): string => {
	const clean = value.normalize('NFKD').replaceAll(/[^\x20-\x7E]/g, '').replaceAll(/\s+/g, ' ').trim()
	return SAFE_LINK_TEXT.test(clean) ? clean : fallback
}
