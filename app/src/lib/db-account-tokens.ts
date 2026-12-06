// The DB-account tokens: the in-memory access token, the refresh token in the
// native secure store, and the session generation that keeps a request from a
// closed session from landing. Split from db-account-session.ts.

import type { DbAccountNativeAuthBridge } from './db-account.js'
import { DbAccountError, formBody, parseTokenResponse, type LoadedProfile, type TokenResponse } from './db-account-codec.js'
import type { Transport, TransportResponse } from './types.js'

/** DB's OAuth token endpoint for code exchange and refresh. */
export const DB_ACCOUNT_TOKEN_URL =
	'https://accounts.bahn.de/auth/realms/db/protocol/openid-connect/token'
/** The only DB-account value allowed in the native secure store. */
export const DB_ACCOUNT_REFRESH_TOKEN_KEY = 'db-account.refresh-token'

export const CLIENT_ID = 'kf_mobile'
const EXPIRY_SKEW_MS = 20_000

/** The loaded account profile, shared with the reads so a new session can drop it. */
export interface ProfileCache {
	profile: LoadedProfile | null
	inFlight: Promise<LoadedProfile> | null
}

export const tokenRequest = (transport: Transport, values: Record<string, string>): Promise<TransportResponse> =>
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

export interface TokenKeeperOptions {
	transport: Transport
	auth: DbAccountNativeAuthBridge
	now: () => number
	profiles: ProfileCache
}

/** Holds the session's tokens; every method checks the session it was started in. */
export class TokenKeeper {
	private accessToken: string | null = null
	private accessExpiresAt: number | null = null
	private refreshInFlight: Promise<string> | null = null
	private sessionGeneration = 0
	private sessionClosed = false
	private readonly options: TokenKeeperOptions

	constructor (options: TokenKeeperOptions) {
		this.options = options
	}

	/** The current session generation; a read started in an older one must not land. */
	generation (): number {
		return this.sessionGeneration
	}

	/** Throws once the session of `generation` has been closed or replaced. */
	assertActive (generation: number): void {
		if (this.sessionClosed || generation !== this.sessionGeneration) {
			throw new DbAccountError('DB account session is closed', 401)
		}
	}

	/** The access token in memory, if any. */
	currentAccessToken (): string | null {
		return this.accessToken
	}

	/** Opens a new session generation for a login and drops the previous access. */
	beginSession (): number {
		const generation = ++this.sessionGeneration
		this.sessionClosed = false
		this.forgetAccess()
		return generation
	}

	async storeTokens (token: TokenResponse, requireRefresh: boolean, generation: number): Promise<string> {
		if (requireRefresh && !token.refreshToken) {
			throw new DbAccountError('Token endpoint returned no refresh token')
		}
		this.assertActive(generation)
		if (token.refreshToken) {
			await this.options.auth.writeSecret(DB_ACCOUNT_REFRESH_TOKEN_KEY, token.refreshToken)
		}
		this.assertActive(generation)
		this.accessToken = token.accessToken
		this.accessExpiresAt = token.expiresInSeconds === null
			? null
			: this.options.now() + token.expiresInSeconds * 1000
		return token.accessToken
	}

	/** One refresh at a time; callers during a refresh share its result. */
	refresh (): Promise<string> {
		if (this.refreshInFlight !== null) {
			return this.refreshInFlight
		}
		this.refreshInFlight = this.doRefresh().finally(() => {
			this.refreshInFlight = null
		})
		return this.refreshInFlight
	}

	async validAccessToken (): Promise<string> {
		this.assertActive(this.sessionGeneration)
		if (this.accessToken && this.accessStillValid()) {
			return this.accessToken
		}
		return this.refresh()
	}

	async hasSession (): Promise<boolean> {
		if (this.sessionClosed) {
			return false
		}
		if (this.accessToken) {
			return true
		}
		return (await this.options.auth.readSecret(DB_ACCOUNT_REFRESH_TOKEN_KEY)) !== null
	}

	async logout (): Promise<void> {
		this.sessionClosed = true
		this.sessionGeneration++
		this.forgetAccess()
		this.options.profiles.inFlight = null
		await this.settleRefresh()
		this.forgetAccess()
		await this.options.auth.deleteSecrets([DB_ACCOUNT_REFRESH_TOKEN_KEY])
	}

	private forgetAccess (): void {
		this.accessToken = null
		this.accessExpiresAt = null
		this.options.profiles.profile = null
	}

	private accessStillValid (): boolean {
		return this.accessExpiresAt === null || this.options.now() < this.accessExpiresAt - EXPIRY_SKEW_MS
	}

	private async settleRefresh (): Promise<void> {
		const activeRefresh = this.refreshInFlight
		if (activeRefresh === null) {
			return
		}
		try {
			await activeRefresh
		} catch {
			// Logout owns the final state regardless of the refresh outcome.
		}
	}

	private async requestRefresh (refreshToken: string, generation: number): Promise<TransportResponse> {
		try {
			return await tokenRequest(this.options.transport, {
				grant_type: 'refresh_token',
				refresh_token: refreshToken,
				client_id: CLIENT_ID,
			})
		} catch {
			this.assertActive(generation)
			throw new DbAccountError('DB account login is temporarily unavailable')
		}
	}

	private async doRefresh (): Promise<string> {
		const generation = this.sessionGeneration
		this.assertActive(generation)
		const refreshToken = await this.options.auth.readSecret(DB_ACCOUNT_REFRESH_TOKEN_KEY)
		this.assertActive(generation)
		if (!refreshToken) {
			throw new DbAccountError('DB account session has expired', 401)
		}
		const response = await this.requestRefresh(refreshToken, generation)
		this.assertActive(generation)
		if (response.status === 400 || response.status === 401) {
			this.forgetAccess()
			await this.options.auth.deleteSecrets([DB_ACCOUNT_REFRESH_TOKEN_KEY])
			throw new DbAccountError('DB account session has expired', response.status)
		}
		if (response.status !== 200) {
			throw new DbAccountError('DB account login is temporarily unavailable', response.status)
		}
		return this.storeTokens(parseTokenResponse(response), false, generation)
	}
}
