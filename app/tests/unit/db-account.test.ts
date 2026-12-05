import { describe, expect, it, vi } from 'vitest'
import {
	DB_ACCOUNT_AUTHORIZE_URL,
	DB_ACCOUNT_REFRESH_TOKEN_KEY,
	DB_ACCOUNT_TOKEN_URL,
	createDbAccountClient,
	type DbAccountNativeAuthBridge,
} from '../../src/lib/db-account.js'
import type { Transport, TransportResponse } from '../../src/lib/types.js'

const accessToken = (accountId = 'account-1'): string => {
	const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url')
	return `${encode({ alg: 'none' })}.${encode({ kundenkontoid: accountId })}.signature`
}

const nativeBridge = (refreshToken: string | null = null): DbAccountNativeAuthBridge => ({
	storage: 'native-secure',
	authorize: vi.fn(),
	readSecret: vi.fn(async key => key === DB_ACCOUNT_REFRESH_TOKEN_KEY ? refreshToken : null),
	writeSecret: vi.fn(async (key, value) => {
		if (key === DB_ACCOUNT_REFRESH_TOKEN_KEY) refreshToken = value
	}),
	deleteSecrets: vi.fn(async keys => {
		if (keys.includes(DB_ACCOUNT_REFRESH_TOKEN_KEY)) refreshToken = null
	}),
})

const json = (body: unknown, status = 200): TransportResponse => ({
	status,
	body: JSON.stringify(body),
})

describe('DB account OAuth', () => {
	it('uses Authorization Code with PKCE, checks state, and persists only the refresh token', async () => {
		const bridge = nativeBridge()
		vi.mocked(bridge.authorize).mockImplementation(async input => {
			const url = new URL(input.url)
			expect(input.callbackScheme).toBe('dbnav')
			expect(url.origin + url.pathname).toBe(DB_ACCOUNT_AUTHORIZE_URL)
			expect(url.searchParams.get('client_id')).toBe('kf_mobile')
			expect(url.searchParams.get('response_type')).toBe('code')
			expect(url.searchParams.get('code_challenge_method')).toBe('S256')
			expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/)
			return `dbnav://dbnavigator.bahn.de/login/success?code=auth-code&state=${url.searchParams.get('state')}`
		})
		const requests: Parameters<Transport>[0][] = []
		const transport: Transport = vi.fn(async request => {
			requests.push(request)
			return json({
				access_token: accessToken(),
				refresh_token: 'refresh-1',
				expires_in: 300,
			})
		})
		const client = createDbAccountClient({
			transport,
			auth: bridge,
			randomBytes: length => new Uint8Array(length).fill(7),
		})

		await client.login()

		expect(requests).toHaveLength(1)
		expect(requests[0].url).toBe(DB_ACCOUNT_TOKEN_URL)
		expect(requests[0].body).toContain('grant_type=authorization_code')
		expect(requests[0].body).toContain('code_verifier=')
		expect(requests[0].body).not.toContain('password')
		expect(bridge.writeSecret).toHaveBeenCalledWith(DB_ACCOUNT_REFRESH_TOKEN_KEY, 'refresh-1')
	})

	it('rejects a callback whose state does not match before exchanging a code', async () => {
		const bridge = nativeBridge()
		vi.mocked(bridge.authorize).mockResolvedValue(
			'dbnav://dbnavigator.bahn.de/login/success?code=auth-code&state=attacker',
		)
		const transport: Transport = vi.fn()
		const client = createDbAccountClient({ transport, auth: bridge })

		await expect(client.login()).rejects.toThrow('state')
		expect(transport).not.toHaveBeenCalled()
	})

	it('requires the native secure bridge contract', () => {
		const insecure = {
			...nativeBridge(),
			storage: 'preferences',
		} as unknown as DbAccountNativeAuthBridge

		expect(() => createDbAccountClient({ transport: vi.fn(), auth: insecure }))
			.toThrow('native secure')
	})
})

describe('DB account session refresh', () => {
	it('coalesces concurrent refreshes so a rotating refresh token is used once', async () => {
		const bridge = nativeBridge('refresh-0')
		let releaseRefresh: (() => void) | undefined
		const waitForRelease = new Promise<void>(resolve => { releaseRefresh = resolve })
		let refreshCalls = 0
		const transport: Transport = vi.fn(async request => {
			if (request.url === DB_ACCOUNT_TOKEN_URL) {
				refreshCalls++
				await waitForRelease
				return json({ access_token: accessToken(), refresh_token: 'refresh-1', expires_in: 300 })
			}
			if (request.url.endsWith('/kundenkonten/account-1')) {
				return json({
					kundenprofile: [{
						id: 'profile-1',
						kontaktmailadresse: { email: 'max@example.test' },
					}],
				})
			}
			return json({ auftragsIndizes: [], reiseIndizes: [] })
		})
		const client = createDbAccountClient({ transport, auth: bridge })

		const first = client.loadJourneyOverview()
		const second = client.loadJourneyOverview()
		await vi.waitFor(() => expect(refreshCalls).toBe(1))
		releaseRefresh?.()
		await Promise.all([first, second])

		expect(refreshCalls).toBe(1)
		expect(bridge.writeSecret).toHaveBeenCalledWith(DB_ACCOUNT_REFRESH_TOKEN_KEY, 'refresh-1')
	})

	it('clears a refresh token only when the token endpoint rejects it', async () => {
		const bridge = nativeBridge('expired')
		const transport: Transport = vi.fn(async () => json({ error: 'invalid_grant' }, 400))
		const client = createDbAccountClient({ transport, auth: bridge })

		await expect(client.loadJourneyOverview()).rejects.toThrow('expired')
		expect(bridge.deleteSecrets).toHaveBeenCalledWith([DB_ACCOUNT_REFRESH_TOKEN_KEY])
	})

	it('keeps a refresh token after a transient token-endpoint failure', async () => {
		const bridge = nativeBridge('still-valid')
		const transport: Transport = vi.fn(async () => json({ error: 'unavailable' }, 503))
		const client = createDbAccountClient({ transport, auth: bridge })

		await expect(client.loadJourneyOverview()).rejects.toThrow('temporarily')
		expect(bridge.deleteSecrets).not.toHaveBeenCalled()
	})

	it('does not reuse a rotated refresh token when concurrent calls receive 401', async () => {
		const bridge = nativeBridge('refresh-0')
		let tokenCalls = 0
		let rejectNextDataCalls = 0
		const transport: Transport = vi.fn(async request => {
			if (request.url === DB_ACCOUNT_TOKEN_URL) {
				tokenCalls++
				return json({
					access_token: accessToken(),
					refresh_token: `refresh-${tokenCalls}`,
					expires_in: 300,
				})
			}
			if (request.url.endsWith('/kundenkonten/account-1')) {
				return json({
					kundenprofile: [{
						id: 'profile-1',
						kontaktmailadresse: { email: 'max@example.test' },
					}],
				})
			}
			if (rejectNextDataCalls > 0) {
				rejectNextDataCalls--
				return json({}, 401)
			}
			return json({ auftragsIndizes: [], reiseIndizes: [] })
		})
		const client = createDbAccountClient({ transport, auth: bridge })
		await client.loadJourneyOverview()
		rejectNextDataCalls = 2

		await Promise.all([client.loadJourneyOverview(), client.loadJourneyOverview()])

		expect(tokenCalls).toBe(2)
		expect(bridge.writeSecret).toHaveBeenLastCalledWith(DB_ACCOUNT_REFRESH_TOKEN_KEY, 'refresh-2')
	})

	it('lets logout win when a rotating refresh token is already being written', async () => {
		let refreshToken: string | null = 'refresh-0'
		let releaseWrite: (() => void) | undefined
		let markWriteStarted: (() => void) | undefined
		const writeStarted = new Promise<void>(resolve => { markWriteStarted = resolve })
		const writeGate = new Promise<void>(resolve => { releaseWrite = resolve })
		const calls: string[] = []
		const bridge: DbAccountNativeAuthBridge = {
			storage: 'native-secure',
			authorize: vi.fn(),
			readSecret: vi.fn(async () => refreshToken),
			writeSecret: vi.fn(async (_key, value) => {
				calls.push('write-started')
				markWriteStarted?.()
				await writeGate
				refreshToken = value
				calls.push('write-finished')
			}),
			deleteSecrets: vi.fn(async () => {
				refreshToken = null
				calls.push('delete')
			}),
		}
		const transport: Transport = vi.fn(async request => request.url === DB_ACCOUNT_TOKEN_URL
			? json({ access_token: accessToken(), refresh_token: 'refresh-1', expires_in: 300 })
			: json({ kundenprofile: [{ id: 'profile-1' }] }))
		const client = createDbAccountClient({ transport, auth: bridge })

		const loading = client.loadJourneyOverview()
		await writeStarted
		const loggingOut = client.logout()
		await Promise.resolve()
		expect(bridge.deleteSecrets).not.toHaveBeenCalled()
		releaseWrite?.()

		await expect(loading).rejects.toThrow('closed')
		await loggingOut
		expect(refreshToken).toBeNull()
		expect(calls.at(-1)).toBe('delete')
		expect(await client.hasSession()).toBe(false)
	})
})

describe('DB account journey endpoints', () => {
	it('loads current and historical orders plus saved journeys', async () => {
		const bridge = nativeBridge('refresh-0')
		const requests: Parameters<Transport>[0][] = []
		const transport: Transport = vi.fn(async request => {
			requests.push(request)
			if (request.url === DB_ACCOUNT_TOKEN_URL) {
				return json({ access_token: accessToken(), refresh_token: 'refresh-1', expires_in: 300 })
			}
			if (request.url.endsWith('/kundenkonten/account-1')) {
				return json({
					kundenprofile: [{
						id: 'profile-1',
						kontaktmailadresse: { email: 'max@example.test' },
					}],
				})
			}
			return json({
				auftragsIndizes: [{ auftragsnummer: 'A-1', kundenwunschIds: ['K-1'] }],
				reiseIndizes: [{ rkUuid: 'saved-1' }],
			})
		})
		const client = createDbAccountClient({ transport, auth: bridge })

		const overview = await client.loadJourneyOverview()
		const identity = await client.loadIdentity()

		expect(overview.orders).toEqual([{ orderNumber: 'A-1', customerRequestIds: ['K-1'] }])
		expect(overview.saved).toEqual([{ rkUuid: 'saved-1' }])
		expect(identity).toBe('max@example.test')
		expect(requests.at(-1)?.url).toContain('kundenprofilId=profile-1')
		expect(requests.at(-1)?.url).toContain('nurAktuelleAuftraege=false')
		expect(requests.at(-1)?.headers).toMatchObject({
			'User-Agent': 'DBNavigator/Android/26.9.0',
			'X-App-Version': '26.9.0',
			'X-Device-OS-Name': 'Android',
			'X-Device-OS-Version': '33',
			'X-Device-Model': 'samsung SM-A705FN',
		})
		expect(requests.at(-1)?.headers['X-Instana-Android']).toMatch(/^[0-9a-f-]{36}$/)
	})

	it('returns null instead of exposing an internal profile id as identity', async () => {
		const bridge = nativeBridge('refresh-0')
		const transport: Transport = vi.fn(async request => {
			if (request.url === DB_ACCOUNT_TOKEN_URL) {
				return json({ access_token: accessToken(), refresh_token: 'refresh-1', expires_in: 300 })
			}
			return json({ kundenprofile: [{ id: 'profile-secret' }] })
		})
		const client = createDbAccountClient({ transport, auth: bridge })

		expect(await client.loadIdentity()).toBeNull()
	})
})

describe('measured native BahnBonus read', () => {
	it('uses the existing mobile session and observed media type without loading the profile', async () => {
		const bridge = nativeBridge('refresh-0')
		const requests: Parameters<Transport>[0][] = []
		const transport: Transport = vi.fn(async request => {
			requests.push(request)
			if (request.url === DB_ACCOUNT_TOKEN_URL) {
				return json({ access_token: accessToken(), refresh_token: 'refresh-1', expires_in: 300 })
			}
			return json({ activeBonusPoints: 0, activeStatusPoints: 0, bbSubscription: true, bbLock: false, statusLevel: '0' })
		})
		const client = createDbAccountClient({ transport, auth: bridge })

		expect(await client.loadBahnBonus()).toEqual({
			subscribed: true, locked: false, bonusPoints: 0, statusPoints: 0, hasNoStatusLevel: true,
		})
		expect(requests).toHaveLength(2)
		expect(requests[1]).toMatchObject({
			url: 'https://app.services-bahn.de/mob/kundenkonten/account-1/bbStatus', method: 'GET', body: null,
			headers: { Accept: 'application/x.db.vendo.mob.bahnbonus.v1+json' },
		})
		expect(requests.some(request => request.url.includes('www.bahn.de'))).toBe(false)
	})

	it('does not return data that arrives after logout', async () => {
		const bridge = nativeBridge('refresh-0')
		let finish: ((response: TransportResponse) => void) | undefined
		const transport: Transport = vi.fn(async request => {
			if (request.url === DB_ACCOUNT_TOKEN_URL) return json({ access_token: accessToken(), expires_in: 300 })
			return new Promise<TransportResponse>(resolve => { finish = resolve })
		})
		const client = createDbAccountClient({ transport, auth: bridge })
		const loading = client.loadBahnBonus()
		await vi.waitFor(() => expect(finish).toBeDefined())
		await client.logout()
		finish?.(json({ activeBonusPoints: 0, activeStatusPoints: 0, bbSubscription: true, bbLock: false, statusLevel: '0' }))
		await expect(loading).rejects.toThrow('closed')
	})
})
