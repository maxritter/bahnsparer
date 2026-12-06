// The signed-in DB-account session: OAuth login and the authenticated request
// every account read goes through. Split from db-account.ts, which composes it
// with the account reads; the tokens themselves live in db-account-tokens.ts.

import type { DbAccountNativeAuthBridge } from './db-account.js'
import { base64UrlEncode, createRandomIds, DbAccountError, parseTokenResponse } from './db-account-codec.js'
import { CLIENT_ID, TokenKeeper, tokenRequest, type ProfileCache } from './db-account-tokens.js'
import type { Transport, TransportResponse } from './types.js'

export { DB_ACCOUNT_REFRESH_TOKEN_KEY, DB_ACCOUNT_TOKEN_URL, type ProfileCache } from './db-account-tokens.js'

/** DB's OAuth authorization endpoint for its public Navigator client. */
export const DB_ACCOUNT_AUTHORIZE_URL =
	'https://accounts.bahn.de/auth/realms/db/protocol/openid-connect/auth'

const REDIRECT_URL = 'dbnav://dbnavigator.bahn.de/login/success'
const CANCEL_URL = 'dbnav://dbnavigator.bahn.de/login/back'
const CALLBACK_SCHEME = 'dbnav'
const APP_VERSION = '26.9.0'

export interface DbAccountSession {
	/** The current session generation; a read started in an older one must not land. */
	generation (): number
	/** Throws once the session of `generation` has been closed or replaced. */
	assertActive (generation: number): void
	validAccessToken (): Promise<string>
	authenticatedResponse (method: string, url: string, media: string, body?: string | null): Promise<TransportResponse>
	login (): Promise<void>
	hasSession (): Promise<boolean>
	logout (): Promise<void>
}

export interface DbAccountSessionOptions {
	transport: Transport
	auth: DbAccountNativeAuthBridge
	now: () => number
	randomBytes: (length: number) => Uint8Array
	sha256: (value: string) => Promise<Uint8Array>
	profiles: ProfileCache
}

interface AccountRequest {
	method: string
	url: string
	media: string
	body: string | null
}

const authorizationUrl = (challenge: string, state: string, nonce: string): string => {
	const url = new URL(DB_ACCOUNT_AUTHORIZE_URL)
	url.searchParams.set('response_type', 'code')
	url.searchParams.set('client_id', CLIENT_ID)
	url.searchParams.set('state', state)
	url.searchParams.set('nonce', nonce)
	url.searchParams.set('code_challenge', challenge)
	url.searchParams.set('code_challenge_method', 'S256')
	url.searchParams.set('prompt', 'login')
	url.searchParams.set('scope', 'offline_access')
	url.searchParams.set('redirect_uri', REDIRECT_URL)
	url.searchParams.set('cancel_uri', CANCEL_URL)
	return url.toString()
}

/** The authorization code DB returned, after checking it answers this login. */
const authorizationCode = (callback: string, state: string): string => {
	const returned = new URL(callback)
	if (returned.searchParams.get('state') !== state) {
		throw new DbAccountError('OAuth state did not match')
	}
	const code = returned.searchParams.get('code')
	if (!code) {
		throw new DbAccountError(returned.searchParams.get('error') ?? 'OAuth authorization was cancelled')
	}
	return code
}

const isAuthRejection = (status: number): boolean => status === 401 || status === 403

/** Create the session. Secrets other than the refresh token stay in memory. */
export const createDbAccountSession = ({
	transport,
	auth,
	now,
	randomBytes,
	sha256,
	profiles,
}: DbAccountSessionOptions): DbAccountSession => {
	const { randomString, uuid } = createRandomIds(randomBytes)
	const correlationId = uuid()
	const tokens = new TokenKeeper({ transport, auth, now, profiles })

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

	const send = async (generation: number, token: string, request: AccountRequest): Promise<TransportResponse> => {
		const response = await transport({
			url: request.url,
			method: request.method,
			headers: headers(request.media, token, request.body !== null),
			body: request.body,
		})
		tokens.assertActive(generation)
		return response
	}

	/** A token other than the one just rejected: one a parallel refresh stored, or a fresh one. */
	const retryToken = async (usedToken: string): Promise<string> => {
		const current = tokens.currentAccessToken()
		return current && current !== usedToken ? current : await tokens.refresh()
	}

	const authenticatedResponse = async (
		method: string,
		url: string,
		media: string,
		body: string | null = null,
	): Promise<TransportResponse> => {
		const request: AccountRequest = { method, url, media, body }
		const generation = tokens.generation()
		tokens.assertActive(generation)
		const usedToken = await tokens.validAccessToken()
		tokens.assertActive(generation)
		const response = await send(generation, usedToken, request)
		if (!isAuthRejection(response.status)) {
			return response
		}
		const token = await retryToken(usedToken)
		tokens.assertActive(generation)
		return send(generation, token, request)
	}

	const login = async (): Promise<void> => {
		const generation = tokens.beginSession()
		const verifier = randomString(64)
		const challenge = base64UrlEncode(await sha256(verifier))
		const state = `dbnav-${randomString(24)}`
		const callback = await auth.authorize({
			url: authorizationUrl(challenge, state, randomString(32)),
			callbackScheme: CALLBACK_SCHEME,
		})
		const response = await tokenRequest(transport, {
			grant_type: 'authorization_code',
			client_id: CLIENT_ID,
			redirect_uri: REDIRECT_URL,
			code_verifier: verifier,
			code: authorizationCode(callback, state),
		})
		if (response.status !== 200) {
			throw new DbAccountError('DB account authorization failed', response.status)
		}
		await tokens.storeTokens(parseTokenResponse(response), true, generation)
		profiles.profile = null
	}

	return {
		generation: () => tokens.generation(),
		assertActive: generation => tokens.assertActive(generation),
		validAccessToken: () => tokens.validAccessToken(),
		authenticatedResponse,
		login,
		hasSession: () => tokens.hasSession(),
		logout: () => tokens.logout(),
	}
}
