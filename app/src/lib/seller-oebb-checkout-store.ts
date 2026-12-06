import type { OebbStationRecord } from './seller-oebb.js'

const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_ENTRIES = 8
const MIN_TTL_MS = 1000
const MAX_TTL_MS = 15 * 60_000
const MAX_ENTRIES_LIMIT = 32
const TOKEN_ATTEMPTS = 3
const HANDOFF_TOKEN = /^[a-f0-9]{64}$/

export interface OebbCheckoutLeg {
	originEva: number
	destinationEva: number
	departure: string
	arrival: string
	trainCategory: string
	trainNumber: string
}

/** Proof retained briefly after the automatic comparison and rechecked on booking. */
export interface OebbCheckoutHandoff {
	kind: 'ticket' | 'reservation'
	originId: string
	destinationId: string
	isoDay: string
	origin: OebbStationRecord
	destination: OebbStationRecord
	leg: OebbCheckoutLeg
	fareId: string
	fareName: string
	flexibility: 'NON-FLEX' | 'FLEX'
	amountEur: number
	optionalSeatPriceEur: number
}

/** The exact page input the hidden OEBB quote and checkout scripts run against. */
export interface OebbWebInput {
	origin: OebbStationRecord
	destination: OebbStationRecord
	isoDay: string
	departure: string
	arrival: string
	trainCategory: string
	trainNumber: string
}

export interface OebbCheckoutHandoffStore {
	put (handoff: OebbCheckoutHandoff): string | null
	take (token: string): OebbCheckoutHandoff | null
	discard (token: string): void
}

export interface OebbCheckoutHandoffStoreOptions {
	now?: () => number
	randomBytes?: (length: number) => Uint8Array
	ttlMs?: number
	maxEntries?: number
}

interface StoredHandoff {
	expiresAt: number
	handoff: OebbCheckoutHandoff
}

export const defaultRandomBytes = (length: number): Uint8Array => {
	const bytes = new Uint8Array(length)
	globalThis.crypto.getRandomValues(bytes)
	return bytes
}

export const hexToken = (bytes: Uint8Array): string =>
	Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

const validTtl = (ttlMs: number): boolean =>
	Number.isFinite(ttlMs) && ttlMs >= MIN_TTL_MS && ttlMs <= MAX_TTL_MS

const validMaxEntries = (maxEntries: number): boolean =>
	Number.isInteger(maxEntries) && maxEntries >= 1 && maxEntries <= MAX_ENTRIES_LIMIT

/** Make room for one more handoff by dropping the oldest ones. */
const dropOldest = (entries: Map<string, StoredHandoff>, maxEntries: number): void => {
	for (const token of entries.keys()) {
		if (entries.size < maxEntries) {
			return
		}
		entries.delete(token)
	}
}

/** A well-formed unused token, or null when randomness fails or keeps colliding. */
const unusedToken = (
	entries: ReadonlyMap<string, StoredHandoff>,
	randomBytes: (length: number) => Uint8Array,
): string | null => {
	for (let attempt = 0; attempt < TOKEN_ATTEMPTS; attempt += 1) {
		let token: string
		try {
			token = hexToken(randomBytes(32))
		} catch {
			return null
		}
		if (HANDOFF_TOKEN.test(token) && !entries.has(token)) {
			return token
		}
	}
	return null
}

/** Bounded one-use memory. No OEBB access token, cookie or raw response is retained. */
export const createOebbCheckoutHandoffStore = ({
	now = Date.now,
	randomBytes = defaultRandomBytes,
	ttlMs = DEFAULT_TTL_MS,
	maxEntries = DEFAULT_MAX_ENTRIES,
}: OebbCheckoutHandoffStoreOptions = {}): OebbCheckoutHandoffStore => {
	if (!validTtl(ttlMs) || !validMaxEntries(maxEntries)) {
		throw new Error('Invalid OEBB checkout store bounds')
	}
	const entries = new Map<string, StoredHandoff>()
	const purge = (): void => {
		const current = now()
		for (const [token, value] of entries) {
			if (value.expiresAt <= current) {
				entries.delete(token)
			}
		}
	}
	return {
		put (handoff) {
			purge()
			dropOldest(entries, maxEntries)
			const token = unusedToken(entries, randomBytes)
			if (token !== null) {
				entries.set(token, { handoff, expiresAt: now() + ttlMs })
			}
			return token
		},
		take (token) {
			purge()
			const value = entries.get(token)
			entries.delete(token)
			return value?.handoff ?? null
		},
		discard (token) {
			entries.delete(token)
		},
	}
}
