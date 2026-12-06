// The direct SNCF Connect JSON source: one bounded, reusable platform session
// and a single fresh session after a challenge. Re-exported from seller-sncf.ts.

import type {
	SncfApiSession, SncfApiSessionFactory, SncfConnectBffSourceOptions, SncfConnectItineraryRequest,
	SncfOfferSource, SncfSearchResult,
} from './seller-sncf.js'
import { bffRequest, connectRequest } from './seller-sncf-bff-request.js'
import { failure } from './seller-sncf-json.js'
import { parseBffResponse } from './seller-sncf-proposal.js'
import type { TransportResponse } from './types.js'

const SESSION_TTL_MS = 10 * 60_000
const MIN_SESSION_TTL_MS = 1000
const MAX_SESSION_TTL_MS = 30 * 60_000
const SEARCH_ATTEMPTS = 2

interface SessionPool {
	sessions: SncfApiSessionFactory
	now: () => number
	ttlMs: number
	active: { session: SncfApiSession, createdAt: number } | null
	creating: Promise<SncfApiSession> | null
}

const defaultRandomUuid = (): string => globalThis.crypto.randomUUID()

const looksLikeChallenge = (body: string): boolean =>
	/datadome|captcha|verify you are human|access denied|geo\.captcha-delivery/i.test(body)

const isAuthStatus = (status: number): boolean => status === 401 || status === 403

const isChallenge = (response: TransportResponse): boolean =>
	isAuthStatus(response.status) && looksLikeChallenge(response.body)

const responseFailure = (response: TransportResponse): SncfSearchResult => {
	if (response.status === 429) {
		return failure('rate-limited', true)
	}
	if (isAuthStatus(response.status)) {
		return looksLikeChallenge(response.body) ? failure('challenge', true) : failure('blocked', false)
	}
	if (response.status >= 500) {
		return failure('network', true)
	}
	return failure('invalid-response', false)
}

const sessionLifetimeValid = (ttlMs: number): boolean =>
	Number.isFinite(ttlMs) && ttlMs >= MIN_SESSION_TTL_MS && ttlMs <= MAX_SESSION_TTL_MS

const sessionUsable = (pool: SessionPool, current: NonNullable<SessionPool['active']>): boolean => {
	if (pool.now() - current.createdAt >= pool.ttlMs) {
		return false
	}
	return current.session.expiresAt === undefined || current.session.expiresAt > pool.now()
}

const discardSession = async (pool: SessionPool): Promise<void> => {
	const previous = pool.active
	pool.active = null
	if (previous) {
		await previous.session.close().catch(() => undefined)
	}
}

const startSession = (pool: SessionPool): Promise<SncfApiSession> =>
	pool.sessions.createSession()
		.then(session => {
			if (session.mode !== 'fingerprinted-direct' && session.mode !== 'same-origin-browser') {
				throw new Error('Invalid SNCF session mode')
			}
			pool.active = { session, createdAt: pool.now() }
			return session
		})
		.finally(() => {
			pool.creating = null
		})

const acquireSession = async (pool: SessionPool): Promise<SncfApiSession> => {
	const current = pool.active
	if (current && sessionUsable(pool, current)) {
		return current.session
	}
	await discardSession(pool)
	pool.creating ??= startSession(pool)
	return pool.creating
}

/** One request in a usable session, or the network failure that ends the search. */
const requestOnce = async (
	pool: SessionPool,
	body: SncfConnectItineraryRequest,
): Promise<{ response: TransportResponse } | { result: SncfSearchResult }> => {
	try {
		const session = await acquireSession(pool)
		return { response: await session.request(bffRequest(body)) }
	} catch {
		return { result: failure('network', true) }
	}
}

const searchWithRetry = async (pool: SessionPool, body: SncfConnectItineraryRequest): Promise<SncfSearchResult> => {
	for (let attempt = 0; attempt < SEARCH_ATTEMPTS; attempt += 1) {
		const outcome = await requestOnce(pool, body)
		if ('result' in outcome) {
			return outcome.result
		}
		const { response } = outcome
		if (response.status === 200) {
			return parseBffResponse(response.body, body)
		}
		if (attempt > 0 || !isChallenge(response)) {
			return responseFailure(response)
		}
		await discardSession(pool)
	}
	return failure('challenge', true)
}

/** Direct SNCF Connect JSON source with bounded session reuse and one challenge rebootstrap. */
export const createSncfConnectBffSource = ({
	sessions,
	randomUuid = defaultRandomUuid,
	now = Date.now,
	sessionTtlMs = SESSION_TTL_MS,
}: SncfConnectBffSourceOptions): SncfOfferSource => {
	if (!sessionLifetimeValid(sessionTtlMs)) {
		throw new Error('Invalid SNCF session lifetime')
	}
	const pool: SessionPool = { sessions, now, ttlMs: sessionTtlMs, active: null, creating: null }
	return {
		kind: 'connect-bff',
		async search (input): Promise<SncfSearchResult> {
			const body = connectRequest(input, randomUuid)
			if (!body) {
				return failure('unsupported-response', false)
			}
			return searchWithRetry(pool, body)
		},
	}
}
