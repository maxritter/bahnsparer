// The JSON request step every DB client shares: send through the injected
// transport, meter it, turn DB's rate limit and bot-manager block into typed
// errors, and parse the answer. The int.bahn.de client (db-api.ts) and both
// Vendo clients (db-vendo.ts, db-vendo-fares.ts) differ only in what counts as
// a block, how a transport rejection is read and how fast a 429 backs off.
//
// Runner-safe: no DOM, Intl or Capacitor imports.

import { RateLimitError, type Meter } from './throttle.js'
import { BlockedError } from './db-errors.js'
import type { Transport, TransportRequest, TransportResponse } from './types.js'

export interface JsonClient {
	transport: Transport
	meter?: Meter
	/** Whether an answered response is DB's stored bot-manager verdict. */
	isBlocked: (response: TransportResponse) => boolean
	/** The error to throw for a transport rejection; the rejection itself by default. */
	rejection?: (error: unknown) => unknown
}

/** An `Error` with the given `name`, the way DB's typed errors are recognised across bundles. */
export const isNamedError = (error: unknown, name: string): error is Error =>
	error instanceof Error && error.name === name

const send = async (
	{ transport, meter, rejection }: JsonClient,
	request: TransportRequest,
): Promise<TransportResponse> => {
	try {
		return await transport(request)
	} catch (error) {
		if (meter) {
			meter.failed++
		}
		throw rejection ? rejection(error) : error
	}
}

const recordAnswer = (meter: Meter | undefined, status: number, startedAt: number): void => {
	if (!meter) {
		return
	}
	if (status === 429) {
		meter.rateLimited++
	}
	meter.record(Date.now() - startedAt)
}

const parseAnswer = (
	url: string,
	response: TransportResponse,
	isBlocked: JsonClient['isBlocked'],
): unknown => {
	if (response.status === 429) {
		throw new RateLimitError(response.status)
	}
	if (isBlocked(response)) {
		throw new BlockedError()
	}
	if (response.status !== 200 && response.status !== 201) {
		throw new Error(`${url} -> HTTP ${response.status}: ${response.body.slice(0, 160)}`)
	}
	try {
		return JSON.parse(response.body)
	} catch {
		throw new Error(`${url} -> unparseable response (${response.body.length} bytes)`)
	}
}

/** One request, without any retry. */
export const requestJson = async (client: JsonClient, request: TransportRequest): Promise<unknown> => {
	const startedAt = Date.now()
	const response = await send(client, request)
	recordAnswer(client.meter, response.status, startedAt)
	return parseAnswer(request.url, response, client.isBlocked)
}

/*
 * A block earns exactly one retry, and only once something was cleared.
 * DB's verdict rides in a cookie this device stores for up to a year, so the
 * first request after a cleared jar is the one that can answer differently;
 * a second attempt against the same jar would only re-ask a settled question.
 * The retry is deliberately outside the 429 loop - it is not a rate limit and
 * must not consume an attempt or lengthen that backoff.
 */
export const retryOnceUnblocked = async <T>(
	task: () => Promise<T>,
	onBlocked: (() => Promise<boolean>) | undefined,
): Promise<T> => {
	try {
		return await task()
	} catch (error) {
		if (!isNamedError(error, 'BlockedError')) {
			throw error
		}
		if (!onBlocked || !(await onBlocked())) {
			throw error
		}
		return await task()
	}
}

const WEB_RECOVERY_COOLDOWN_MS = 10_000
let lastWebRecoveryAt = 0

/** Record that `int.bahn.de` just cleared the device cookie jar / Cronet session. */
export const noteWebRecovery = (now = Date.now()): void => {
	lastWebRecoveryAt = now
}

/** Clear the web-recovery cooldown once a real Vendo response succeeds (or in tests). */
export const clearWebRecoveryCooldown = (): void => {
	lastWebRecoveryAt = 0
}

/** True right after `int.bahn.de` already cleared the shared jar and before Vendo answers. */
export const isWebRecoveryCoolingDown = (now = Date.now()): boolean =>
	lastWebRecoveryAt > 0 && now - lastWebRecoveryAt < WEB_RECOVERY_COOLDOWN_MS

/** Wrap a Vendo recovery callback so it skips redundant clears during the web-recovery cooldown. */
export const withWebRecoveryCooldown = (
	onBlocked: (() => Promise<boolean>) | undefined,
): (() => Promise<boolean>) | undefined => (
	onBlocked
		? async (): Promise<boolean> => (isWebRecoveryCoolingDown() ? false : await onBlocked())
		: undefined
)

/** Retries a 429 up to `retries` times, waiting `baseMs`, then twice that, and so on. */
export const retryRateLimited = async <T>(task: () => Promise<T>, retries: number, baseMs: number): Promise<T> => {
	for (let attempt = 0; ; attempt++) {
		try {
			return await task()
		} catch (error) {
			if (!isNamedError(error, 'RateLimitError') || attempt >= retries) {
				throw error
			}
			await new Promise(resolve => setTimeout(resolve, baseMs * (2 ** attempt)))
		}
	}
}
