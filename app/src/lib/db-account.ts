import type { Transport, TransportResponse } from './types.js'
import { parseBahnBonus, type BahnBonus } from './bahnbonus.js'

/** DB's OAuth authorization endpoint for its public Navigator client. */
export const DB_ACCOUNT_AUTHORIZE_URL =
	'https://accounts.bahn.de/auth/realms/db/protocol/openid-connect/auth'
/** DB's OAuth token endpoint for code exchange and refresh. */
export const DB_ACCOUNT_TOKEN_URL =
	'https://accounts.bahn.de/auth/realms/db/protocol/openid-connect/token'
/** The only DB-account value allowed in the native secure store. */
export const DB_ACCOUNT_REFRESH_TOKEN_KEY = 'db-account.refresh-token'

const CLIENT_ID = 'kf_mobile'
const REDIRECT_URL = 'dbnav://dbnavigator.bahn.de/login/success'
const CANCEL_URL = 'dbnav://dbnavigator.bahn.de/login/back'
const CALLBACK_SCHEME = 'dbnav'
const MOB_BASE = 'https://app.services-bahn.de/mob'
const APP_VERSION = '26.9.0'
const EXPIRY_SKEW_MS = 20_000

const MEDIA = {
	profile: 'application/x.db.vendo.mob.kundenkonto.v7+json',
	overview: 'application/x.db.vendo.mob.reisenuebersicht.v7+json',
	order: 'application/x.db.vendo.mob.auftraege.v11+json',
	saved: 'application/x.db.vendo.mob.freiereisen.v5+json',
	bahnBonus: 'application/x.db.vendo.mob.bahnbonus.v1+json',
} as const

/** Input passed to the native system-authentication bridge. */
export interface DbAccountAuthorizationRequest {
	url: string
	callbackScheme: string
}

/**
 * Native-only account bridge.
 *
 * The implementation must use Keychain/Keystore for secrets. Preferences,
 * synced storage, and iCloud are not valid implementations of this contract.
 */
export interface DbAccountNativeAuthBridge {
	readonly storage: 'native-secure'
	authorize(request: DbAccountAuthorizationRequest): Promise<string>
	readSecret(key: string): Promise<string | null>
	writeSecret(key: string, value: string): Promise<void>
	deleteSecrets(keys: string[]): Promise<void>
}

/** One paid order and the journey documents attached to it. */
export interface DbAccountOrderReference {
	orderNumber: string
	customerRequestIds: string[]
}

/** One trip saved in the signed-in account without a paid order. */
export interface DbAccountSavedJourneyReference {
	rkUuid: string
}

/** Current and historical journey references returned by the account. */
export interface DbAccountJourneyOverview {
	orders: DbAccountOrderReference[]
	saved: DbAccountSavedJourneyReference[]
}

/** Authenticated DB-account reads used by the import layer. */
export interface DbAccountClient {
	login(): Promise<void>
	hasSession(): Promise<boolean>
	logout(): Promise<void>
	loadIdentity(): Promise<string | null>
	loadBahnBonus(): Promise<BahnBonus>
	loadJourneyOverview(): Promise<DbAccountJourneyOverview>
	loadOrderJourney(orderNumber: string, customerRequestId: string): Promise<unknown | null>
	loadSavedJourney(rkUuid: string): Promise<unknown | null>
}

/** Account error with an HTTP status when DB supplied one. */
export class DbAccountError extends Error {
	readonly status: number | null

	constructor(message: string, status: number | null = null) {
		super(message)
		this.name = 'DbAccountError'
		this.status = status
	}
}

/** Injected dependencies for the pure account client. */
export interface CreateDbAccountClientOptions {
	transport: Transport
	auth: DbAccountNativeAuthBridge
	now?: () => number
	randomBytes?: (length: number) => Uint8Array
	sha256?: (value: string) => Promise<Uint8Array>
}

interface TokenResponse {
	accessToken: string
	refreshToken: string | null
	expiresInSeconds: number | null
}

interface LoadedProfile {
	id: string
	identity: string | null
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.length > 0 ? value : null

const jsonObject = (response: TransportResponse, label: string): Record<string, unknown> => {
	let parsed: unknown
	try {
		parsed = JSON.parse(response.body)
	} catch {
		throw new DbAccountError(`${label} returned invalid JSON`, response.status)
	}
	if (!isObject(parsed)) throw new DbAccountError(`${label} returned an invalid body`, response.status)
	return parsed
}

const formBody = (values: Record<string, string>): string =>
	Object.entries(values)
		.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
		.join('&')

const defaultRandomBytes = (length: number): Uint8Array => {
	const bytes = new Uint8Array(length)
	if (!globalThis.crypto?.getRandomValues) throw new DbAccountError('Secure randomness is unavailable')
	globalThis.crypto.getRandomValues(bytes)
	return bytes
}

const defaultSha256 = async (value: string): Promise<Uint8Array> => {
	if (!globalThis.crypto?.subtle) throw new DbAccountError('Secure hashing is unavailable')
	const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
	return new Uint8Array(digest)
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

const base64Encode = (bytes: Uint8Array): string => {
	let result = ''
	for (let index = 0; index < bytes.length; index += 3) {
		const first = bytes[index]
		const second = bytes[index + 1]
		const third = bytes[index + 2]
		const chunk = (first << 16) | ((second ?? 0) << 8) | (third ?? 0)
		result += BASE64[(chunk >> 18) & 63]
		result += BASE64[(chunk >> 12) & 63]
		result += second === undefined ? '=' : BASE64[(chunk >> 6) & 63]
		result += third === undefined ? '=' : BASE64[chunk & 63]
	}
	return result
}

const base64UrlEncode = (bytes: Uint8Array): string =>
	base64Encode(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const decodeJwtPayload = (token: string): Record<string, unknown> | null => {
	const payload = token.split('.')[1]
	if (!payload) return null
	try {
		const normalized = payload.replace(/-/g, '+').replace(/_/g, '/')
		const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
		const binary = globalThis.atob(padded)
		const bytes = Uint8Array.from(binary, char => char.charCodeAt(0))
		const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
		return isObject(parsed) ? parsed : null
	} catch {
		return null
	}
}

const accountIdFromToken = (token: string): string | null => {
	const payload = decodeJwtPayload(token)
	return stringValue(payload?.kundenkontoid) ?? stringValue(payload?.kundenkontoId)
}

const parseTokenResponse = (response: TransportResponse): TokenResponse => {
	const body = jsonObject(response, 'Token endpoint')
	const accessToken = stringValue(body.access_token)
	if (!accessToken) throw new DbAccountError('Token endpoint returned no access token', response.status)
	return {
		accessToken,
		refreshToken: stringValue(body.refresh_token),
		expiresInSeconds: typeof body.expires_in === 'number' ? body.expires_in : null,
	}
}

const parseOverview = (body: Record<string, unknown>): DbAccountJourneyOverview => {
	const orders: DbAccountOrderReference[] = []
	for (const value of Array.isArray(body.auftragsIndizes) ? body.auftragsIndizes : []) {
		if (!isObject(value)) continue
		const orderNumber = stringValue(value.auftragsnummer)
		if (!orderNumber) continue
		const customerRequestIds = (Array.isArray(value.kundenwunschIds) ? value.kundenwunschIds : [])
			.map(stringValue)
			.filter((id): id is string => id !== null)
		if (customerRequestIds.length > 0) orders.push({ orderNumber, customerRequestIds })
	}
	const saved: DbAccountSavedJourneyReference[] = []
	for (const value of Array.isArray(body.reiseIndizes) ? body.reiseIndizes : []) {
		if (!isObject(value)) continue
		const rkUuid = stringValue(value.rkUuid)
		if (rkUuid) saved.push({ rkUuid })
	}
	return { orders, saved }
}

/** Create the transport- and native-auth-injected DB-account client. */
export const createDbAccountClient = ({
	transport,
	auth,
	now = Date.now,
	randomBytes = defaultRandomBytes,
	sha256 = defaultSha256,
}: CreateDbAccountClientOptions): DbAccountClient => {
	if (auth.storage !== 'native-secure') {
		throw new DbAccountError('DB account tokens require a native secure bridge')
	}

	const randomString = (length: number): string => {
		const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~'
		return Array.from(randomBytes(length), byte => alphabet[byte % alphabet.length]).join('')
	}
	const uuid = (): string => {
		const bytes = randomBytes(16)
		bytes[6] = (bytes[6] & 0x0f) | 0x40
		bytes[8] = (bytes[8] & 0x3f) | 0x80
		const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
		return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
	}
	const correlationId = uuid()

	let accessToken: string | null = null
	let accessExpiresAt: number | null = null
	let refreshInFlight: Promise<string> | null = null
	let loadedProfile: LoadedProfile | null = null
	let profileInFlight: Promise<LoadedProfile> | null = null
	let sessionGeneration = 0
	let sessionClosed = false

	const assertActiveSession = (generation: number): void => {
		if (sessionClosed || generation !== sessionGeneration) {
			throw new DbAccountError('DB account session is closed', 401)
		}
	}

	const storeTokens = async (
		token: TokenResponse,
		requireRefresh: boolean,
		generation: number,
	): Promise<string> => {
		if (requireRefresh && !token.refreshToken) {
			throw new DbAccountError('Token endpoint returned no refresh token')
		}
		assertActiveSession(generation)
		if (token.refreshToken) {
			await auth.writeSecret(DB_ACCOUNT_REFRESH_TOKEN_KEY, token.refreshToken)
		}
		assertActiveSession(generation)
		accessToken = token.accessToken
		accessExpiresAt = token.expiresInSeconds === null
			? null
			: now() + token.expiresInSeconds * 1000
		return token.accessToken
	}

	const tokenRequest = async (values: Record<string, string>): Promise<TransportResponse> =>
		transport({
			url: DB_ACCOUNT_TOKEN_URL,
			method: 'POST',
			headers: {
				Accept: 'application/json',
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: formBody(values),
			// An authorization code works once and a refresh may rotate the token:
			// a repeat after a lost answer could only fail or sign the traveller out.
			retryable: false,
		})

	const doRefresh = async (): Promise<string> => {
		const generation = sessionGeneration
		assertActiveSession(generation)
		const refreshToken = await auth.readSecret(DB_ACCOUNT_REFRESH_TOKEN_KEY)
		assertActiveSession(generation)
		if (!refreshToken) throw new DbAccountError('DB account session has expired', 401)
		let response: TransportResponse
		try {
			response = await tokenRequest({
				grant_type: 'refresh_token',
				refresh_token: refreshToken,
				client_id: CLIENT_ID,
			})
		} catch {
			assertActiveSession(generation)
			throw new DbAccountError('DB account login is temporarily unavailable')
		}
		assertActiveSession(generation)
		if (response.status === 400 || response.status === 401) {
			accessToken = null
			accessExpiresAt = null
			loadedProfile = null
			await auth.deleteSecrets([DB_ACCOUNT_REFRESH_TOKEN_KEY])
			throw new DbAccountError('DB account session has expired', response.status)
		}
		if (response.status !== 200) {
			throw new DbAccountError('DB account login is temporarily unavailable', response.status)
		}
		return storeTokens(parseTokenResponse(response), false, generation)
	}

	const refresh = (): Promise<string> => {
		if (refreshInFlight !== null) return refreshInFlight
		refreshInFlight = doRefresh().finally(() => { refreshInFlight = null })
		return refreshInFlight
	}

	const validAccessToken = async (): Promise<string> => {
		assertActiveSession(sessionGeneration)
		if (accessToken && (accessExpiresAt === null || now() < accessExpiresAt - EXPIRY_SKEW_MS)) {
			return accessToken
		}
		return refresh()
	}

	const headers = (media: string, token: string, hasBody: boolean): Record<string, string> => ({
		Authorization: `Bearer ${token}`,
		Accept: media,
		'Accept-Language': 'de',
		// This account host rejects requests without Navigator's mobile header
		// shape. The path is opt-in and disclosed before login. No device id is
		// persisted; the Instana value below is new for every request.
		'User-Agent': `DBNavigator/Android/${APP_VERSION}`,
		'X-App-Version': APP_VERSION,
		'X-Correlation-ID': correlationId,
		'X-Device-OS-Name': 'Android',
		'X-Device-OS-Version': '33',
		'X-Device-Model': 'samsung SM-A705FN',
		'X-Instana-Android': uuid(),
		...(hasBody ? { 'Content-Type': media } : {}),
	})

	const authenticatedResponse = async (
		method: string,
		url: string,
		media: string,
		body: string | null = null,
	): Promise<TransportResponse> => {
		const generation = sessionGeneration
		assertActiveSession(generation)
		const usedToken = await validAccessToken()
		assertActiveSession(generation)
		let response = await transport({
			url,
			method,
			headers: headers(media, usedToken, body !== null),
			body,
		})
		assertActiveSession(generation)
		if (response.status !== 401 && response.status !== 403) return response

		const retryToken = accessToken && accessToken !== usedToken
			? accessToken
			: await refresh()
		assertActiveSession(generation)
		response = await transport({
			url,
			method,
			headers: headers(media, retryToken, body !== null),
			body,
		})
		assertActiveSession(generation)
		return response
	}

	const requestObject = async (
		method: string,
		url: string,
		media: string,
		body: string | null = null,
	): Promise<Record<string, unknown>> => {
		const response = await authenticatedResponse(method, url, media, body)
		if (response.status < 200 || response.status >= 300) {
			throw new DbAccountError(`DB account request failed with HTTP ${response.status}`, response.status)
		}
		return jsonObject(response, 'DB account endpoint')
	}

	const loadProfile = (): Promise<LoadedProfile> => {
		if (loadedProfile) return Promise.resolve(loadedProfile)
		if (profileInFlight !== null) return profileInFlight
		profileInFlight = (async () => {
			const generation = sessionGeneration
			assertActiveSession(generation)
			const token = await validAccessToken()
			const accountId = accountIdFromToken(token)
			if (!accountId) throw new DbAccountError('DB account id is missing from the access token')
			const profile = await requestObject(
				'POST',
				`${MOB_BASE}/kundenkonten/${encodeURIComponent(accountId)}`,
				MEDIA.profile,
				'',
			)
			const profiles = Array.isArray(profile.kundenprofile) ? profile.kundenprofile : []
			const first = profiles.find(isObject)
			const id = first ? stringValue(first.id) : null
			if (!id) throw new DbAccountError('DB account profile id is missing')
			const contactValue = first?.kontaktmailadresse
			const contact = isObject(contactValue) ? contactValue : null
			const email = stringValue(contact?.email)
			const name = [stringValue(profile.vorname), stringValue(profile.nachname)]
				.filter((part): part is string => part !== null)
				.join(' ')
			assertActiveSession(generation)
			loadedProfile = { id, identity: email ?? (name || null) }
			return loadedProfile
		})().finally(() => { profileInFlight = null })
		return profileInFlight
	}

	return {
		async login(): Promise<void> {
			const generation = ++sessionGeneration
			sessionClosed = false
			accessToken = null
			accessExpiresAt = null
			loadedProfile = null
			const verifier = randomString(64)
			const challenge = base64UrlEncode(await sha256(verifier))
			const state = `dbnav-${randomString(24)}`
			const authorizationUrl = new URL(DB_ACCOUNT_AUTHORIZE_URL)
			authorizationUrl.searchParams.set('response_type', 'code')
			authorizationUrl.searchParams.set('client_id', CLIENT_ID)
			authorizationUrl.searchParams.set('state', state)
			authorizationUrl.searchParams.set('nonce', randomString(32))
			authorizationUrl.searchParams.set('code_challenge', challenge)
			authorizationUrl.searchParams.set('code_challenge_method', 'S256')
			authorizationUrl.searchParams.set('prompt', 'login')
			authorizationUrl.searchParams.set('scope', 'offline_access')
			authorizationUrl.searchParams.set('redirect_uri', REDIRECT_URL)
			authorizationUrl.searchParams.set('cancel_uri', CANCEL_URL)

			const callback = await auth.authorize({
				url: authorizationUrl.toString(),
				callbackScheme: CALLBACK_SCHEME,
			})
			const returned = new URL(callback)
			if (returned.searchParams.get('state') !== state) {
				throw new DbAccountError('OAuth state did not match')
			}
			const code = returned.searchParams.get('code')
			if (!code) {
				throw new DbAccountError(returned.searchParams.get('error') ?? 'OAuth authorization was cancelled')
			}
			const response = await tokenRequest({
				grant_type: 'authorization_code',
				client_id: CLIENT_ID,
				redirect_uri: REDIRECT_URL,
				code_verifier: verifier,
				code,
			})
			if (response.status !== 200) {
				throw new DbAccountError('DB account authorization failed', response.status)
			}
			await storeTokens(parseTokenResponse(response), true, generation)
			loadedProfile = null
		},

		async hasSession(): Promise<boolean> {
			if (sessionClosed) return false
			if (accessToken) return true
			return (await auth.readSecret(DB_ACCOUNT_REFRESH_TOKEN_KEY)) !== null
		},

		async logout(): Promise<void> {
			sessionClosed = true
			sessionGeneration++
			accessToken = null
			accessExpiresAt = null
			loadedProfile = null
			profileInFlight = null
			const activeRefresh = refreshInFlight
			if (activeRefresh !== null) {
				try {
					await activeRefresh
				} catch {
					// Logout owns the final state regardless of the refresh outcome.
				}
			}
			accessToken = null
			accessExpiresAt = null
			loadedProfile = null
			await auth.deleteSecrets([DB_ACCOUNT_REFRESH_TOKEN_KEY])
		},

		async loadIdentity(): Promise<string | null> {
			return (await loadProfile()).identity
		},

		async loadBahnBonus(): Promise<BahnBonus> {
			const generation = sessionGeneration
			const token = await validAccessToken()
			assertActiveSession(generation)
			const accountId = accountIdFromToken(token)
			if (!accountId) throw new DbAccountError('DB account id is missing from the access token')
			const body = await requestObject(
				'GET',
				`${MOB_BASE}/kundenkonten/${encodeURIComponent(accountId)}/bbStatus`,
				MEDIA.bahnBonus,
			)
			assertActiveSession(generation)
			return parseBahnBonus(body)
		},

		async loadJourneyOverview(): Promise<DbAccountJourneyOverview> {
			const customerProfileId = (await loadProfile()).id
			const query = formBody({
				kundenprofilId: customerProfileId,
				nurAktuelleAuftraege: 'false',
			})
			const body = await requestObject(
				'GET',
				`${MOB_BASE}/reisenuebersicht?${query}`,
				MEDIA.overview,
			)
			return parseOverview(body)
		},

		async loadOrderJourney(orderNumber, customerRequestId): Promise<unknown | null> {
			const response = await authenticatedResponse(
				'GET',
				`${MOB_BASE}/auftrag/${encodeURIComponent(orderNumber)}`
					+ `/kundenwunsch/${encodeURIComponent(customerRequestId)}`,
				MEDIA.order,
			)
			if (response.status === 404) return null
			if (response.status < 200 || response.status >= 300) {
				throw new DbAccountError(`DB order request failed with HTTP ${response.status}`, response.status)
			}
			return jsonObject(response, 'DB order')
		},

		async loadSavedJourney(rkUuid): Promise<unknown | null> {
			const response = await authenticatedResponse(
				'GET',
				`${MOB_BASE}/reisen/${encodeURIComponent(rkUuid)}?alternativeHalteBerechnung=true`,
				MEDIA.saved,
			)
			if (response.status === 404) return null
			if (response.status < 200 || response.status >= 300) {
				throw new DbAccountError(`DB saved journey request failed with HTTP ${response.status}`, response.status)
			}
			return jsonObject(response, 'DB saved journey')
		},
	}
}
