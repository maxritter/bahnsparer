import type { SellerCheckoutBrowserClient } from './seller-checkout-runtime.js'
import {
	SNCF_CONNECT_ITINERARIES_ENDPOINT, type SncfApiSession, type SncfApiSessionFactory,
} from './seller-sncf.js'
import { SNCF_REFERER, exactBffRequest, validResponse } from './seller-sncf-session-bff.js'
import { createBrowserSession, defaultRandomBytes } from './seller-sncf-session-browser.js'
import { datadomeCookie, datadomeRequest } from './seller-sncf-session-datadome.js'
import { createRequestQueue, replacingSessionFactory } from './seller-sncf-session-queue.js'
import { SncfDirectUnavailableError, directAccessFailure } from './seller-sncf-session-resilient.js'
import { validatedTelemetry, type SncfRuntimeTelemetry } from './seller-sncf-session-telemetry.js'
import type { TransportRequest, TransportResponse } from './types.js'

export {
	SNCF_DATADOME_ENDPOINT, SNCF_DATADOME_PUBLIC_SITE_KEY, SNCF_DATADOME_TAG_VERSION,
} from './seller-sncf-session-datadome.js'
export {
	createSncfResilientApiSessionFactory, type SncfResilientApiSessionFactoryOptions,
} from './seller-sncf-session-resilient.js'
export {
	collectSncfRuntimeTelemetry, type SncfRuntimeTelemetry,
} from './seller-sncf-session-telemetry.js'

const DEFAULT_SESSION_TTL_MS = 10 * 60_000
const DEFAULT_BROWSER_TIMEOUT_MS = 20_000
const MIN_BOUND_MS = 1000

/** Platform-native request boundary; Electron session.fetch or Capacitor fetch can implement it. */
export interface SncfPlatformRequest extends TransportRequest {
	/** Electron must pass this as RequestInit.referrer instead of a forbidden Referer header. */
	referrer: string
}

export interface SncfPlatformRequestBoundary {
	request (request: SncfPlatformRequest): Promise<TransportResponse>
}

export interface SncfDirectApiSessionFactoryOptions {
	platform: SncfPlatformRequestBoundary
	telemetry: () => SncfRuntimeTelemetry
	now?: () => number
	sessionTtlMs?: number
}

export interface SncfSameOriginApiSessionFactoryOptions {
	client: SellerCheckoutBrowserClient
	now?: () => number
	randomBytes?: (length: number) => Uint8Array
	sessionTtlMs?: number
	timeoutMs?: number
}

const boundedMs = (value: number, maximum: number, message: string): number => {
	if (!Number.isFinite(value) || value < MIN_BOUND_MS || value > maximum) {
		throw new Error(message)
	}
	return value
}

const boundedTtl = (value: number): number =>
	boundedMs(value, 30 * 60_000, 'Invalid SNCF session lifetime')

const boundedTimeout = (value: number): number =>
	boundedMs(value, 60_000, 'Invalid SNCF browser timeout')

const platformRequest = async (
	platform: SncfPlatformRequestBoundary,
	request: SncfPlatformRequest,
): Promise<TransportResponse> => {
	try {
		return await platform.request(request)
	} catch {
		throw new SncfDirectUnavailableError('SNCF direct transport unavailable')
	}
}

interface DirectSessionScope {
	platform: SncfPlatformRequestBoundary
	telemetry: () => SncfRuntimeTelemetry
	now: () => number
	ttlMs: number
}

/** Fetch a fresh DataDome cookie and scope it to exact BFF requests of one session. */
const openDirectSession = async ({ platform, telemetry, now, ttlMs }: DirectSessionScope): Promise<SncfApiSession> => {
	const startedAt = now()
	const currentTelemetry = validatedTelemetry(telemetry())
	const response = await platformRequest(platform, datadomeRequest(currentTelemetry, startedAt))
	if (directAccessFailure(response)) {
		throw new SncfDirectUnavailableError('SNCF telemetry access was rejected')
	}
	if (response.status !== 200) {
		throw new Error('SNCF telemetry was rejected')
	}
	const parsedCookie = datadomeCookie(response.body, startedAt, ttlMs)
	if (!parsedCookie) {
		throw new Error('Invalid SNCF telemetry response')
	}
	let cookie: string | null = parsedCookie.header
	let closed = false
	const run = async (request: TransportRequest): Promise<TransportResponse> => {
		if (closed || !cookie || parsedCookie.expiresAt <= now()) {
			throw new Error('SNCF session expired')
		}
		const exact = exactBffRequest(request)
		return validResponse(await platformRequest(platform, {
			url: SNCF_CONNECT_ITINERARIES_ENDPOINT,
			referrer: SNCF_REFERER,
			method: 'POST',
			headers: { ...exact.headers, Cookie: cookie, 'User-Agent': currentTelemetry.userAgent },
			body: exact.body,
		}))
	}
	const queue = createRequestQueue(run)
	return {
		mode: 'fingerprinted-direct',
		expiresAt: parsedCookie.expiresAt,
		request: queue.request,
		async close (): Promise<void> {
			closed = true
			cookie = null
			await queue.idle()
		},
	}
}

/** Direct DataDome + BFF session. The cookie never leaves this closure or the exact BFF request. */
export const createSncfDirectApiSessionFactory = ({
	platform,
	telemetry,
	now = Date.now,
	sessionTtlMs = DEFAULT_SESSION_TTL_MS,
}: SncfDirectApiSessionFactoryOptions): SncfApiSessionFactory => {
	const ttlMs = boundedTtl(sessionTtlMs)
	return replacingSessionFactory(() => openDirectSession({ platform, telemetry, now, ttlMs }))
}

/** Hidden same-origin fetch fallback; it never fills, clicks or opens checkout UI. */
export const createSncfSameOriginApiSessionFactory = ({
	client,
	now = Date.now,
	randomBytes = defaultRandomBytes,
	sessionTtlMs = DEFAULT_SESSION_TTL_MS,
	timeoutMs = DEFAULT_BROWSER_TIMEOUT_MS,
}: SncfSameOriginApiSessionFactoryOptions): SncfApiSessionFactory => {
	const ttlMs = boundedTtl(sessionTtlMs)
	const boundedBrowserTimeout = boundedTimeout(timeoutMs)
	return replacingSessionFactory(() => createBrowserSession({
		client, now, randomBytes, ttlMs, timeoutMs: boundedBrowserTimeout,
	}))
}
