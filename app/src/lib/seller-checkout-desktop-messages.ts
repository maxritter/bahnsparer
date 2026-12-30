import type { DesktopCheckoutProviderId } from './seller-checkout-desktop-pages.js'
import {
	byteLength, CHECKOUT_CAPABILITY, CHECKOUT_ID, CONTROL_CHARACTER, exactKeys, record,
} from './seller-checkout-desktop-shared.js'

export const MAX_DESKTOP_CHECKOUT_MESSAGE_BYTES = 256 * 1024

export type DesktopCheckoutMessageProviderId =
	DesktopCheckoutProviderId | 'cd-reservation' | 'mav-reservation'

export interface DesktopCheckoutMessageDetail {
	kind: string
	providerId: DesktopCheckoutMessageProviderId
	message?: string
	[key: string]: unknown
}

const SELLER_READY = 'bahnsparer-seller-ready'
const SELLER_ERROR = 'bahnsparer-seller-error'

const MESSAGE_PROVIDER_ALIASES: Readonly<Partial<Record<DesktopCheckoutProviderId, DesktopCheckoutMessageProviderId>>> = {
	cd: 'cd-reservation',
	mav: 'mav-reservation',
}

export const desktopCheckoutMessageMatchesProvider = (
	providerId: DesktopCheckoutProviderId,
	messageProviderId: DesktopCheckoutMessageProviderId,
): boolean => messageProviderId === providerId || MESSAGE_PROVIDER_ALIASES[providerId] === messageProviderId

const MESSAGE_PROVIDERS: ReadonlySet<unknown> = new Set<DesktopCheckoutMessageProviderId>([
	'mav', 'mav-reservation', 'cd', 'cd-reservation', 'oebb', 'european-sleeper', 'snalltaget', 'pkp', 'trenitalia',
])

const messageProvider = (value: unknown): value is DesktopCheckoutMessageProviderId => MESSAGE_PROVIDERS.has(value)

const forbiddenProofKey = (value: unknown, depth = 0): boolean => {
	if (depth > 12) {
		return true
	}
	if (Array.isArray(value)) {
		return value.some(item => forbiddenProofKey(item, depth + 1))
	}
	if (!record(value)) {
		return false
	}
	return Object.entries(value).some(([key, child]) =>
		/(?:cookie|csrf|access.?token|refresh.?token|authorization|password|payment)/i.test(key) ||
		forbiddenProofKey(child, depth + 1))
}

const QUOTE_MESSAGE_KEYS: Readonly<Partial<Record<string, readonly string[]>>> = {
	'bahnsparer-cd-quote-error': ['kind', 'message', 'providerId', 'requestId'],
	'bahnsparer-cd-fare-proof': ['kind', 'proof', 'providerId', 'requestId'],
	'bahnsparer-cd-selection-ready': ['kind', 'proof', 'providerId', 'requestId'],
	'bahnsparer-oebb-quote-ready': ['fares', 'kind', 'providerId', 'requestId'],
	'bahnsparer-oebb-quote-error': ['code', 'kind', 'providerId', 'requestId'],
}

type MessageCandidate = Record<string, unknown> & {
	kind: string
	providerId: DesktopCheckoutMessageProviderId
}

const validSellerErrorMessage = (message: unknown): message is string =>
	typeof message === 'string' && message.length > 0 && message.length <= 240 && !CONTROL_CHARACTER.test(message)

const sellerStatusDetail = (value: MessageCandidate): DesktopCheckoutMessageDetail | null => {
	if (value.kind === SELLER_READY) {
		return exactKeys(value, ['kind', 'providerId']) ? { kind: value.kind, providerId: value.providerId } : null
	}
	if (!exactKeys(value, ['kind', 'message', 'providerId']) || !validSellerErrorMessage(value.message)) {
		return null
	}
	return { kind: value.kind, providerId: value.providerId, message: value.message }
}

const quoteProviderMatches = (value: MessageCandidate): boolean => {
	if (value.kind.startsWith('bahnsparer-cd-')) {
		return value.providerId === 'cd'
	}
	return !value.kind.startsWith('bahnsparer-oebb-') || value.providerId === 'oebb'
}

const boundedOptionalString = (value: MessageCandidate, key: string, maxLength: number): boolean =>
	!(key in value) || (typeof value[key] === 'string' && value[key].length <= maxLength)

const validRequestId = (requestId: unknown): boolean =>
	typeof requestId === 'string' && CHECKOUT_ID.test(requestId)

const quoteEnvelopeValid = (value: MessageCandidate): boolean => {
	const expectedKeys = QUOTE_MESSAGE_KEYS[value.kind]
	return expectedKeys !== undefined && exactKeys(value, expectedKeys) &&
		validRequestId(value.requestId) && !forbiddenProofKey(value)
}

const quoteDetail = (value: MessageCandidate): DesktopCheckoutMessageDetail | null => {
	if (!quoteEnvelopeValid(value) || !quoteProviderMatches(value)) {
		return null
	}
	if (!boundedOptionalString(value, 'message', 240) || !boundedOptionalString(value, 'code', 80)) {
		return null
	}
	return { ...value }
}

const messageCandidate = (value: unknown): value is MessageCandidate =>
	record(value) && messageProvider(value.providerId) && typeof value.kind === 'string'

/** Sanitize one seller-status or quote message, or reject it. */
export const desktopCheckoutMessageDetail = (value: unknown): DesktopCheckoutMessageDetail | null => {
	if (!messageCandidate(value)) {
		return null
	}
	if (value.kind === SELLER_READY || value.kind === SELLER_ERROR) {
		return sellerStatusDetail(value)
	}
	return quoteDetail(value)
}

type ChildEnvelope = { capability: string, message: Record<string, unknown> }

const knownCapability = (capability: unknown, expectedCapabilities: ReadonlySet<string>): boolean =>
	typeof capability === 'string' && CHECKOUT_CAPABILITY.test(capability) && expectedCapabilities.has(capability)

const authenticatedEnvelope = (
	value: unknown,
	expectedCapabilities: ReadonlySet<string>,
): value is ChildEnvelope => {
	if (!record(value) || !exactKeys(value, ['capability', 'message'])) {
		return false
	}
	return knownCapability(value.capability, expectedCapabilities) &&
		record(value.message) && exactKeys(value.message, ['detail'])
}

const withinMessageLimit = (message: Record<string, unknown>): boolean => {
	let serialized: string
	try {
		serialized = JSON.stringify(message)
	} catch {
		return false
	}
	return byteLength(serialized) <= MAX_DESKTOP_CHECKOUT_MESSAGE_BYTES
}

/** Authenticate and sanitize a one-use message from a sandboxed provider page. */
export const validateDesktopCheckoutChildMessage = (
	value: unknown,
	expectedCapabilities: ReadonlySet<string>,
): { capability: string, detail: DesktopCheckoutMessageDetail } | null => {
	if (!authenticatedEnvelope(value, expectedCapabilities) || !withinMessageLimit(value.message)) {
		return null
	}
	const detail = desktopCheckoutMessageDetail(value.message.detail)
	return detail ? { capability: value.capability, detail } : null
}
