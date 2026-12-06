// Bounded one-use memory for Trenitalia checkout handoffs. Re-exported from
// seller-trenitalia-checkout.ts.

import type {
	TrenitaliaCheckoutHandoff, TrenitaliaCheckoutHandoffStore, TrenitaliaCheckoutHandoffStoreOptions,
} from './seller-trenitalia-checkout.js'

const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_ENTRIES = 8
const MIN_TTL_MS = 1000
const MAX_TTL_MS = 15 * 60_000
const MAX_STORE_ENTRIES = 32
const TOKEN_ATTEMPTS = 3
const HANDOFF_TOKEN = /^[a-f0-9]{64}$/

interface StoredHandoff {
	expiresAt: number
	handoff: TrenitaliaCheckoutHandoff
}

type Entries = Map<string, StoredHandoff>

const defaultRandomBytes = (length: number): Uint8Array => {
	const bytes = new Uint8Array(length)
	globalThis.crypto.getRandomValues(bytes)
	return bytes
}

const hexToken = (bytes: Uint8Array): string =>
	Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

const ttlInBounds = (ttlMs: number): boolean =>
	Number.isFinite(ttlMs) && ttlMs >= MIN_TTL_MS && ttlMs <= MAX_TTL_MS

const entryLimitInBounds = (maxEntries: number): boolean =>
	Number.isInteger(maxEntries) && maxEntries >= 1 && maxEntries <= MAX_STORE_ENTRIES

const purgeExpired = (entries: Entries, current: number): void => {
	for (const [token, stored] of entries) {
		if (stored.expiresAt <= current) {
			entries.delete(token)
		}
	}
}

/** Drops the oldest entries until one more fits. */
const makeRoom = (entries: Entries, maxEntries: number): void => {
	while (entries.size >= maxEntries) {
		const oldest = entries.keys().next().value
		if (!oldest) {
			break
		}
		entries.delete(oldest)
	}
}

/** A fresh token; a failing random source throws, an unusable or colliding value is retried. */
const unusedToken = (entries: Entries, randomBytes: (length: number) => Uint8Array): string | null => {
	for (let attempt = 0; attempt < TOKEN_ATTEMPTS; attempt += 1) {
		const token = hexToken(randomBytes(32))
		if (HANDOFF_TOKEN.test(token) && !entries.has(token)) {
			return token
		}
	}
	return null
}

/** Bounded one-use memory; no cookie, CSRF value or Trenitalia cart id enters a link. */
export const createTrenitaliaCheckoutHandoffStore = ({
	now = Date.now,
	randomBytes = defaultRandomBytes,
	ttlMs = DEFAULT_TTL_MS,
	maxEntries = DEFAULT_MAX_ENTRIES,
}: TrenitaliaCheckoutHandoffStoreOptions = {}): TrenitaliaCheckoutHandoffStore => {
	if (!ttlInBounds(ttlMs) || !entryLimitInBounds(maxEntries)) {
		throw new Error('Invalid Trenitalia checkout store bounds')
	}
	const entries: Entries = new Map()
	return {
		put (handoff) {
			purgeExpired(entries, now())
			makeRoom(entries, maxEntries)
			let token: string | null
			try {
				token = unusedToken(entries, randomBytes)
			} catch {
				return null
			}
			if (token) {
				entries.set(token, { expiresAt: now() + ttlMs, handoff })
			}
			return token
		},
		take (token) {
			purgeExpired(entries, now())
			const stored = entries.get(token)
			entries.delete(token)
			return stored?.handoff ?? null
		},
		discard (token) {
			entries.delete(token)
		},
	}
}
