const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_ENTRIES = 8

export interface CdReservationCheckoutHandoff {
	originId: string
	destinationId: string
	originName: string
	destinationName: string
	originSearchName?: string
	destinationSearchName?: string
	originReadyName?: string
	destinationReadyName?: string
	originSr70Ids?: string[]
	destinationSr70Ids?: string[]
	firstClass?: boolean
	isoDay: string
	departure: string
	arrival: string
	departureDate: string
	arrivalDate: string
	departureTime: string
	arrivalTime: string
	trainCategory: string
	trainNumber: string
	expectedPriceCzk: number
}

export interface CdReservationCheckoutStore {
	put (handoff: CdReservationCheckoutHandoff): string | null
	take (token: string): CdReservationCheckoutHandoff | null
	discard (token: string): void
}

export interface CdReservationCheckoutStoreOptions {
	now?: () => number
	randomBytes?: (length: number) => Uint8Array
	ttlMs?: number
	maxEntries?: number
}

interface StoredHandoff {
	expiresAt: number
	handoff: CdReservationCheckoutHandoff
}

const defaultRandomBytes = (length: number): Uint8Array => {
	const bytes = new Uint8Array(length)
	globalThis.crypto.getRandomValues(bytes)
	return bytes
}

const hexToken = (bytes: Uint8Array): string =>
	Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

const TOKEN = /^[a-f0-9]{64}$/

const isValidTtl = (ttlMs: number): boolean =>
	Number.isFinite(ttlMs) && ttlMs >= 1000 && ttlMs <= 15 * 60_000

const isValidMaxEntries = (maxEntries: number): boolean =>
	Number.isInteger(maxEntries) && maxEntries >= 1 && maxEntries <= 32

/** A failing random source yields null so the store refuses instead of using a weak token. */
const randomToken = (randomBytes: (length: number) => Uint8Array): string | null => {
	try {
		return hexToken(randomBytes(32))
	} catch {
		return null
	}
}

/** Three attempts at a well-formed token that no live entry uses; a broken random source stops at once. */
const unusedToken = (
	entries: Map<string, StoredHandoff>,
	randomBytes: (length: number) => Uint8Array,
): string | null => {
	for (let attempt = 0; attempt < 3; attempt += 1) {
		const token = randomToken(randomBytes)
		if (token === null) {
			return null
		}
		if (TOKEN.test(token) && !entries.has(token)) {
			return token
		}
	}
	return null
}

const purgeExpired = (entries: Map<string, StoredHandoff>, current: number): void => {
	for (const [token, value] of entries) {
		if (value.expiresAt <= current) {
			entries.delete(token)
		}
	}
}

const evictOldest = (entries: Map<string, StoredHandoff>, maxEntries: number): void => {
	while (entries.size >= maxEntries) {
		const oldest = entries.keys().next().value
		if (!oldest) {
			break
		}
		entries.delete(oldest)
	}
}

/** Bounded, one-use state for an exact reservation; no CSRF token or cookie is retained. */
export const createCdReservationCheckoutStore = ({
	now = Date.now,
	randomBytes = defaultRandomBytes,
	ttlMs = DEFAULT_TTL_MS,
	maxEntries = DEFAULT_MAX_ENTRIES,
}: CdReservationCheckoutStoreOptions = {}): CdReservationCheckoutStore => {
	if (!isValidTtl(ttlMs) || !isValidMaxEntries(maxEntries)) {
		throw new Error('Invalid CD reservation checkout store bounds')
	}
	const entries = new Map<string, StoredHandoff>()
	return {
		put (handoff) {
			purgeExpired(entries, now())
			evictOldest(entries, maxEntries)
			const token = unusedToken(entries, randomBytes)
			if (token !== null) {
				entries.set(token, { handoff, expiresAt: now() + ttlMs })
			}
			return token
		},
		take (token) {
			purgeExpired(entries, now())
			const value = entries.get(token)
			entries.delete(token)
			return value?.handoff ?? null
		},
		discard (token) {
			entries.delete(token)
		},
	}
}
