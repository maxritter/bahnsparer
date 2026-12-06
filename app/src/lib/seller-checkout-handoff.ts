import {
	createAutomatedSellerBookingLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import type { SellerQuoteRequest } from './seller-quotes.js'

const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_ENTRIES = 8
const MIN_TTL_MS = 1000
const MAX_TTL_MS = 15 * 60_000
const MAX_ENTRIES_LIMIT = 32
const TOKEN_BYTES = 32
const TOKEN_ATTEMPTS = 3
const TOKEN = /^[a-f0-9]{64}$/

/** A bounded one-use store for exact fare handoffs, keyed by a random token. */
export interface OneUseHandoffStore<T> {
	put (handoff: T): string | null
	take (token: string): T | null
	discard (token: string): void
}

export interface OneUseHandoffStoreOptions {
	now?: () => number
	randomBytes?: (length: number) => Uint8Array
	ttlMs?: number
	maxEntries?: number
}

interface StoredHandoff<T> {
	expiresAt: number
	handoff: T
}

/** An automatic same-origin booking link that carries a one-use handoff token. */
export interface AutomatedHandoffBookingLink {
	href: string
	precision: 'fare'
	automation: 'same-origin-webview'
}

const defaultRandomBytes = (length: number): Uint8Array => {
	const bytes = new Uint8Array(length)
	globalThis.crypto.getRandomValues(bytes)
	return bytes
}

const hexToken = (bytes: Uint8Array): string =>
	Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

const ttlIsValid = (ttlMs: number): boolean =>
	Number.isFinite(ttlMs) && ttlMs >= MIN_TTL_MS && ttlMs <= MAX_TTL_MS

const maxEntriesIsValid = (maxEntries: number): boolean =>
	Number.isInteger(maxEntries) && maxEntries >= 1 && maxEntries <= MAX_ENTRIES_LIMIT

const nextToken = (randomBytes: (length: number) => Uint8Array): string | null => {
	try {
		return hexToken(randomBytes(TOKEN_BYTES))
	} catch {
		return null
	}
}

/** Draw a fresh token; null when randomness fails or every attempt collides. */
const issueToken = (
	randomBytes: (length: number) => Uint8Array,
	isTaken: (token: string) => boolean,
): string | null => {
	for (let attempt = 0; attempt < TOKEN_ATTEMPTS; attempt += 1) {
		const token = nextToken(randomBytes)
		if (token === null) {
			return null
		}
		if (TOKEN.test(token) && !isTaken(token)) {
			return token
		}
	}
	return null
}

const purgeExpired = <T>(entries: Map<string, StoredHandoff<T>>, current: number): void => {
	for (const [token, stored] of entries) {
		if (stored.expiresAt <= current) {
			entries.delete(token)
		}
	}
}

const evictOldest = <T>(entries: Map<string, StoredHandoff<T>>, maxEntries: number): void => {
	while (entries.size >= maxEntries) {
		const oldest = entries.keys().next().value
		if (!oldest) {
			return
		}
		entries.delete(oldest)
	}
}

/** Create a bounded one-use handoff store; throws `invalidBoundsMessage` for unsafe bounds. */
export const createOneUseHandoffStore = <T>(
	{
		now = Date.now,
		randomBytes = defaultRandomBytes,
		ttlMs = DEFAULT_TTL_MS,
		maxEntries = DEFAULT_MAX_ENTRIES,
	}: OneUseHandoffStoreOptions,
	invalidBoundsMessage: string,
): OneUseHandoffStore<T> => {
	if (!ttlIsValid(ttlMs) || !maxEntriesIsValid(maxEntries)) {
		throw new Error(invalidBoundsMessage)
	}
	const entries = new Map<string, StoredHandoff<T>>()
	return {
		put (handoff) {
			purgeExpired(entries, now())
			evictOldest(entries, maxEntries)
			const token = issueToken(randomBytes, candidate => entries.has(candidate))
			if (token !== null) {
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

export interface HandoffLinkIdentity {
	sellerId: string
	request: SellerQuoteRequest
	fareId: string
	fareName: string
}

/** Store a verified handoff and build its automatic booking link, discarding it if no link fits. */
export const storeAutomatedHandoffLink = <T>(
	store: OneUseHandoffStore<T>,
	handoff: T,
	{ sellerId, request, fareId, fareName }: HandoffLinkIdentity,
): AutomatedHandoffBookingLink | null => {
	const token = store.put(handoff)
	if (!token) {
		return null
	}
	const link = createAutomatedSellerBookingLink(sellerId, request, fareId, fareName, token)
	if (!link) {
		store.discard(token)
		return null
	}
	return { ...link, precision: 'fare', automation: 'same-origin-webview' }
}

/** Build a resolver that validates a quote context, stores its handoff and links to it. */
export const createHandoffBookingResolver = <C extends { request: SellerQuoteRequest }, T>(
	store: OneUseHandoffStore<T>,
	handoffFor: (context: C) => T | null,
	identityFor: (context: C, handoff: T) => Omit<HandoffLinkIdentity, 'request'>,
) => async (context: C): Promise<AutomatedHandoffBookingLink | null> => {
	const handoff = handoffFor(context)
	if (!handoff) {
		return null
	}
	return storeAutomatedHandoffLink(store, handoff, {
		...identityFor(context, handoff),
		request: context.request,
	})
}

export interface HandoffClaims<T> {
	/** Return the handoff for a checkout state, taking it from the store once. */
	claim (state: AutomatedSellerCheckoutState): T | null
	/** Forget and discard the handoff of a finished checkout. */
	release (state: AutomatedSellerCheckoutState): void
}

/** Remember claimed handoffs per checkout so later pages of the same flow can reuse them. */
export const createHandoffClaims = <T>(
	store: OneUseHandoffStore<T>,
	accepts: (handoff: T, state: AutomatedSellerCheckoutState) => boolean = () => true,
): HandoffClaims<T> => {
	const claimed = new Map<string, T>()
	return {
		claim (state) {
			const token = state.handoffToken
			if (!token) {
				return null
			}
			const existing = claimed.get(token)
			if (existing) {
				return accepts(existing, state) ? existing : null
			}
			const handoff = store.take(token)
			if (!handoff || !accepts(handoff, state)) {
				return null
			}
			claimed.set(token, handoff)
			return handoff
		},
		release (state) {
			if (!state.handoffToken) {
				return
			}
			claimed.delete(state.handoffToken)
			store.discard(state.handoffToken)
		},
	}
}

// Zl and Zp hold exactly U+2028 and U+2029, which end a line inside inline scripts.
const SCRIPT_UNSAFE_CHARACTER = /[<>&\p{Zl}\p{Zp}]/gu

const unicodeEscape = (character: string): string =>
	String.raw`\u` + (character.codePointAt(0) ?? 0).toString(16).padStart(4, '0')

/** Serialize a value for safe embedding inside an injected inline script. */
export const scriptJson = (value: unknown): string =>
	JSON.stringify(value).replaceAll(SCRIPT_UNSAFE_CHARACTER, unicodeEscape)
