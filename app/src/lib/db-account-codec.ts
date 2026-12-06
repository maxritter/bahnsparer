// Encoding, decoding and parsing for the DB-account client: JSON bodies,
// base64url, the access token's payload and DB's account answers. Split from
// db-account.ts, which re-exports `DbAccountError`.

import type {
	DbAccountJourneyOverview,
	DbAccountOrderReference,
	DbAccountSavedJourneyReference,
} from './db-account.js'
import type { TransportResponse } from './types.js'

/** Account error with an HTTP status when DB supplied one. */
export class DbAccountError extends Error {
	readonly status: number | null

	constructor(message: string, status: number | null = null) {
		super(message)
		this.name = 'DbAccountError'
		this.status = status
	}
}

export interface TokenResponse {
	accessToken: string
	refreshToken: string | null
	expiresInSeconds: number | null
}

export interface LoadedProfile {
	id: string
	identity: string | null
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

export const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.length > 0 ? value : null

export const jsonObject = (response: TransportResponse, label: string): Record<string, unknown> => {
	let parsed: unknown
	try {
		parsed = JSON.parse(response.body)
	} catch {
		throw new DbAccountError(`${label} returned invalid JSON`, response.status)
	}
	if (!isObject(parsed)) {
		throw new DbAccountError(`${label} returned an invalid body`, response.status)
	}
	return parsed
}

export const formBody = (values: Record<string, string>): string =>
	Object.entries(values)
		.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
		.join('&')

export const defaultRandomBytes = (length: number): Uint8Array => {
	const bytes = new Uint8Array(length)
	if (!globalThis.crypto?.getRandomValues) {
		throw new DbAccountError('Secure randomness is unavailable')
	}
	globalThis.crypto.getRandomValues(bytes)
	return bytes
}

export const defaultSha256 = async (value: string): Promise<Uint8Array> => {
	if (!globalThis.crypto?.subtle) {
		throw new DbAccountError('Secure hashing is unavailable')
	}
	const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
	return new Uint8Array(digest)
}

const base64Encode = (bytes: Uint8Array): string =>
	globalThis.btoa(Array.from(bytes, byte => String.fromCodePoint(byte)).join(''))

export const base64UrlEncode = (bytes: Uint8Array): string =>
	// '=' only ever appears as the trailing padding.
	base64Encode(bytes).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')

const decodeJwtPayload = (token: string): Record<string, unknown> | null => {
	const payload = token.split('.')[1]
	if (!payload) {
		return null
	}
	try {
		const normalized = payload.replaceAll('-', '+').replaceAll('_', '/')
		const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
		const binary = globalThis.atob(padded)
		const bytes = Uint8Array.from(binary, char => char.codePointAt(0) ?? 0)
		const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
		return isObject(parsed) ? parsed : null
	} catch {
		return null
	}
}

export const accountIdFromToken = (token: string): string | null => {
	const payload = decodeJwtPayload(token)
	return stringValue(payload?.kundenkontoid) ?? stringValue(payload?.kundenkontoId)
}

export const parseTokenResponse = (response: TransportResponse): TokenResponse => {
	const body = jsonObject(response, 'Token endpoint')
	const accessToken = stringValue(body.access_token)
	if (!accessToken) {
		throw new DbAccountError('Token endpoint returned no access token', response.status)
	}
	return {
		accessToken,
		refreshToken: stringValue(body.refresh_token),
		expiresInSeconds: typeof body.expires_in === 'number' ? body.expires_in : null,
	}
}

const arrayValue = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

const orderReferenceOf = (value: unknown): DbAccountOrderReference | null => {
	if (!isObject(value)) {
		return null
	}
	const orderNumber = stringValue(value.auftragsnummer)
	if (!orderNumber) {
		return null
	}
	const customerRequestIds = arrayValue(value.kundenwunschIds)
		.map(stringValue)
		.filter((id): id is string => id !== null)
	return customerRequestIds.length > 0 ? { orderNumber, customerRequestIds } : null
}

const savedReferenceOf = (value: unknown): DbAccountSavedJourneyReference | null => {
	const rkUuid = isObject(value) ? stringValue(value.rkUuid) : null
	return rkUuid ? { rkUuid } : null
}

export const parseOverview = (body: Record<string, unknown>): DbAccountJourneyOverview => ({
	orders: arrayValue(body.auftragsIndizes)
		.map(orderReferenceOf)
		.filter((order): order is DbAccountOrderReference => order !== null),
	saved: arrayValue(body.reiseIndizes)
		.map(savedReferenceOf)
		.filter((saved): saved is DbAccountSavedJourneyReference => saved !== null),
})

/** The profile id and the name the Profil card shows, from DB's account answer. */
export const parseProfile = (profile: Record<string, unknown>): LoadedProfile => {
	const first = arrayValue(profile.kundenprofile).find(isObject)
	const id = first ? stringValue(first.id) : null
	if (!id) {
		throw new DbAccountError('DB account profile id is missing')
	}
	const contactValue = first?.kontaktmailadresse
	const contact = isObject(contactValue) ? contactValue : null
	const email = stringValue(contact?.email)
	const name = [stringValue(profile.vorname), stringValue(profile.nachname)]
		.filter((part): part is string => part !== null)
		.join(' ')
	return { id, identity: email ?? (name || null) }
}

/** Random PKCE strings and request ids, from the injected byte source. */
export const createRandomIds = (randomBytes: (length: number) => Uint8Array): {
	randomString: (length: number) => string
	uuid: () => string
} => ({
	randomString: (length: number): string => {
		const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~'
		return Array.from(randomBytes(length), byte => alphabet[byte % alphabet.length]).join('')
	},
	uuid: (): string => {
		const bytes = randomBytes(16)
		bytes[6] = (bytes[6] & 0x0f) | 0x40
		bytes[8] = (bytes[8] & 0x3f) | 0x80
		const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
		return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
	},
})
