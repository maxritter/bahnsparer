// The expiring, single-use handoff between a MAV reservation quote and the
// checkout WebView that consumes it. Kept in memory only.

import type { AutomatedSellerCheckoutState } from './seller-checkout-link.js'

const TOKEN = /^[a-f0-9]{64}$/
const TOKEN_BYTES = 32
const TOKEN_ATTEMPTS = 3
const MIN_TTL_MS = 1000
const MAX_TTL_MS = 15 * 60_000
const MAX_ENTRIES_LIMIT = 32

export interface ExpiringHandoffStore<T> {
	put (handoff: T): string | null
	take (token: string): T | null
	discard (token: string): void
}

export interface ExpiringHandoffStoreOptions {
	now: () => number
	randomBytes: (length: number) => Uint8Array
	ttlMs: number
	maxEntries: number
}

interface StoredHandoff<T> { expiresAt: number, handoff: T }

export const defaultRandomBytes = (length: number): Uint8Array => {
	const bytes = new Uint8Array(length)
	globalThis.crypto.getRandomValues(bytes)
	return bytes
}

const tokenFor = (bytes: Uint8Array): string =>
	Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

/** A fresh token, or null when no randomness is available. */
const freshToken = (randomBytes: (length: number) => Uint8Array): string | null => {
	try {
		return tokenFor(randomBytes(TOKEN_BYTES))
	} catch {
		return null
	}
}

const validTtl = (ttlMs: number): boolean =>
	Number.isFinite(ttlMs) && ttlMs >= MIN_TTL_MS && ttlMs <= MAX_TTL_MS

const validMaxEntries = (maxEntries: number): boolean =>
	Number.isInteger(maxEntries) && maxEntries >= 1 && maxEntries <= MAX_ENTRIES_LIMIT

/** Drop the oldest handoffs until one more fits. */
const evictOldest = (entries: Map<string, unknown>, maxEntries: number): void => {
	for (const token of entries.keys()) {
		if (entries.size < maxEntries) {
			return
		}
		entries.delete(token)
	}
}

const purgeExpired = (entries: Map<string, { expiresAt: number }>, now: () => number): void => {
	for (const [token, value] of entries) {
		if (value.expiresAt <= now()) {
			entries.delete(token)
		}
	}
}

/** An unused well-formed token within a few attempts, or null. */
const unusedToken = (entries: Map<string, unknown>, randomBytes: (length: number) => Uint8Array): string | null => {
	for (let attempt = 0; attempt < TOKEN_ATTEMPTS; attempt += 1) {
		const token = freshToken(randomBytes)
		if (token === null) {
			return null
		}
		if (TOKEN.test(token) && !entries.has(token)) {
			return token
		}
	}
	return null
}

export const createExpiringHandoffStore = <T>({
	now, randomBytes, ttlMs, maxEntries,
}: ExpiringHandoffStoreOptions): ExpiringHandoffStore<T> => {
	if (!validTtl(ttlMs) || !validMaxEntries(maxEntries)) {
		throw new Error('Invalid MAV reservation checkout bounds')
	}
	const entries = new Map<string, StoredHandoff<T>>()
	return {
		put (handoff) {
			purgeExpired(entries, now)
			evictOldest(entries, maxEntries)
			const token = unusedToken(entries, randomBytes)
			if (token !== null) {
				entries.set(token, { expiresAt: now() + ttlMs, handoff })
			}
			return token
		},
		take (token) {
			purgeExpired(entries, now)
			const value = entries.get(token)
			entries.delete(token)
			return value?.handoff ?? null
		},
		discard (token) {
			entries.delete(token)
		},
	}
}

export interface HandoffClaims<T> {
	/** The handoff a checkout state may use, taken from the store on first use. */
	claim (state: AutomatedSellerCheckoutState): T | null
	release (token: string): void
}

/** Claims keep a taken handoff for the rest of its checkout, as long as the state still matches it. */
export const createHandoffClaims = <T>(
	store: ExpiringHandoffStore<T>,
	matches: (handoff: T, state: AutomatedSellerCheckoutState) => boolean,
): HandoffClaims<T> => {
	const claimed = new Map<string, T>()
	return {
		claim (state) {
			const token = state.handoffToken
			if (!token) {
				return null
			}
			const handoff = claimed.get(token) ?? store.take(token)
			if (!handoff || !matches(handoff, state)) {
				return null
			}
			claimed.set(token, handoff)
			return handoff
		},
		release (token) {
			claimed.delete(token)
		},
	}
}
