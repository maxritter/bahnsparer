import type { AutomatedSellerCheckoutLeg, AutomatedSellerCheckoutState } from './seller-checkout-link.js'
import type { CdExactBookingContext, CdFareEvidence } from './seller-cd-types.js'
import { normalizedTrain, type CdWebInput, type CdWebLeg } from './seller-cd-checkout-input.js'
import { cdWebInput } from './seller-cd-checkout-web-input.js'
import { FARE_ID, knownCdFareTerms } from './seller-cd-checkout-proof.js'
import { CD_SELLER_ID } from './seller-cd-values.js'

const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_ENTRIES = 8
const HANDOFF_TOKEN = /^[a-f0-9]{64}$/
const HANDOFF_OPERATOR_IDS: ReadonlySet<string> = new Set(['cd', 'db-fernverkehr', 'oebb'])

/** Sanitized quote proof retained only until the traveller opens checkout. */
export interface CdSellerCheckoutHandoff extends CdWebInput {
	fare: CdFareEvidence
}

export interface CdSellerCheckoutStore {
	put (handoff: CdSellerCheckoutHandoff): string | null
	take (token: string): CdSellerCheckoutHandoff | null
	discard (token: string): void
}

export interface CdSellerCheckoutStoreOptions {
	now?: () => number
	randomBytes?: (length: number) => Uint8Array
	ttlMs?: number
	maxEntries?: number
}

interface StoredHandoff {
	expiresAt: number
	handoff: CdSellerCheckoutHandoff
}

export const defaultRandomBytes = (length: number): Uint8Array => {
	const bytes = new Uint8Array(length)
	globalThis.crypto.getRandomValues(bytes)
	return bytes
}

export const hexToken = (bytes: Uint8Array): string =>
	Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

const validTtl = (ttlMs: number): boolean => Number.isFinite(ttlMs) && ttlMs >= 1000 && ttlMs <= 15 * 60_000

const validMaxEntries = (maxEntries: number): boolean =>
	Number.isInteger(maxEntries) && maxEntries >= 1 && maxEntries <= 32

const evictOldest = (entries: Map<string, StoredHandoff>, maxEntries: number): void => {
	while (entries.size >= maxEntries) {
		const oldest = entries.keys().next().value
		if (!oldest) {
			break
		}
		entries.delete(oldest)
	}
}

/** A fresh token not in use; null when randomness fails or three attempts collide. */
const unusedToken = (
	randomBytes: (length: number) => Uint8Array,
	entries: ReadonlyMap<string, StoredHandoff>,
): string | null => {
	for (let attempt = 0; attempt < 3; attempt += 1) {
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

/** Bounded one-use state; cookies, CSRF values and CD session GUIDs are never retained. */
export const createCdSellerCheckoutStore = ({
	now = Date.now,
	randomBytes = defaultRandomBytes,
	ttlMs = DEFAULT_TTL_MS,
	maxEntries = DEFAULT_MAX_ENTRIES,
}: CdSellerCheckoutStoreOptions = {}): CdSellerCheckoutStore => {
	if (!validTtl(ttlMs) || !validMaxEntries(maxEntries)) {
		throw new Error('Invalid CD seller checkout store bounds')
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
			evictOldest(entries, maxEntries)
			const token = unusedToken(randomBytes, entries)
			if (token) {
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

const validityValid = (validity: CdFareEvidence['terms']['validity']): boolean =>
	validity.kind === 'period' && validity.days >= 1 && validity.days <= 7

const inclusionsValid = (fare: CdFareEvidence): boolean => {
	const { seatReservation, localTransit } = fare.terms
	const seatKnown = seatReservation === 'included' || seatReservation === 'not-included'
	return seatKnown && localTransit === 'not-included' && fare.requiredFees === 'none' && fare.requiredAddOns === 'none'
}

const operatorsValid = (operators: CdFareEvidence['operators']): boolean =>
	operators.length >= 1 && operators.length <= 8 &&
	new Set(operators.map(value => value.id)).size === operators.length &&
	operators.every(value => HANDOFF_OPERATOR_IDS.has(value.id))

const fareIdentityValid = (fare: CdFareEvidence): boolean =>
	FARE_ID.test(fare.fareId) && knownCdFareTerms(fare.fareName, fare.terms) !== null

const handoffFareValid = (fare: CdFareEvidence): boolean =>
	fareIdentityValid(fare) && validityValid(fare.terms.validity) && inclusionsValid(fare) && operatorsValid(fare.operators)

/** The checkout handoff for an exact web-proven fare, or null when any term is outside the supported set. */
export const cdHandoffFrom = (context: CdExactBookingContext): CdSellerCheckoutHandoff | null => {
	const input = cdWebInput(context)
	const { fare } = context
	return input && handoffFareValid(fare) ? { ...input, fare } : null
}

const handoffTripMatches = (handoff: CdSellerCheckoutHandoff, state: AutomatedSellerCheckoutState): boolean =>
	state.originId === handoff.originId && state.destinationId === handoff.destinationId &&
	state.isoDay === handoff.isoDay && state.travelClass === 'second'

const handoffFareMatches = (handoff: CdSellerCheckoutHandoff, state: AutomatedSellerCheckoutState): boolean =>
	state.fareId === handoff.fare.fareId && state.fareName === handoff.fare.fareName &&
	state.legs.length === handoff.legs.length

/** Fields that must be identical between the checkout link leg and the stored leg. */
const STATE_LEG_FIELDS = ['originId', 'destinationId', 'departure', 'arrival', 'trainNumber'] as const

const stateLegMatches = (leg: AutomatedSellerCheckoutLeg, expected: CdWebLeg | undefined): boolean =>
	expected !== undefined && STATE_LEG_FIELDS.every(field => leg[field] === expected[field]) &&
	normalizedTrain(leg.trainCategory) === normalizedTrain(expected.trainCategory)

/** Whether a checkout link state names exactly the stored handoff. */
export const cdStateMatchesHandoff = (
	handoff: CdSellerCheckoutHandoff,
	state: AutomatedSellerCheckoutState,
): boolean => {
	if (state.providerId !== CD_SELLER_ID || !state.handoffToken) {
		return false
	}
	if (!handoffTripMatches(handoff, state) || !handoffFareMatches(handoff, state)) {
		return false
	}
	return state.legs.every((leg, index) => stateLegMatches(leg, handoff.legs[index]))
}
