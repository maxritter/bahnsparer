// Every request the app sends passes one Transport; this is where it is bounded.
//
// On 2026-09-18 a Pixel kept the Sitzplatz check on "wird geprüft" for
// good: the ECB rate GET behind a ČD seat quote never answered, and neither
// the native HTTP stack nor any caller had a deadline. Every attempt now has
// one, and a failure that is transient and safe to repeat gets a paced retry.
//
// 429 is deliberately not retried here. The request pools own rate limiting
// (shared AIMD backoff, token bucket); retrying below them would hide the
// first 429 from exactly the logic that has to see it.
//
// Runner-safe: timers and Math only, no DOM, Intl, URL or AbortController.

import type { Transport, TransportRequest, TransportResponse } from './types.js'

export interface RequestPolicy {
	/** Deadline for one attempt, from sending until the body is read. */
	timeoutMs: number
	/** Further attempts after a transient failure. */
	retries: number
	/** Wait before the first retry; each later wait is three times longer, plus up to 50 % jitter. */
	backoffMs: number
}

/** Foreground: the traveller is waiting, so one request gives up after about a minute at worst. */
export const FOREGROUND_REQUEST_POLICY: RequestPolicy = { timeoutMs: 20_000, retries: 2, backoffMs: 600 }

/** Background Runner: iOS ends a refresh after about 30 s, so one shorter attempt and one retry. */
export const BACKGROUND_REQUEST_POLICY: RequestPolicy = { timeoutMs: 15_000, retries: 1, backoffMs: 1000 }

/** No answer within one attempt's deadline. */
export class RequestTimeoutError extends Error {
	constructor (url: string, timeoutMs: number) {
		// Query strings carry stations and dates; the endpoint is enough to diagnose.
		super(`${url.split('?')[0]} -> no response after ${Math.round(timeoutMs / 1000)} s`)
		this.name = 'RequestTimeoutError'
	}
}

/** Gateway and availability answers that usually pass within seconds. */
export const isTransientStatus = (status: number): boolean =>
	status === 502 || status === 503 || status === 504

/** Settle with `work`, or reject with `onTimeout()` once `timeoutMs` has passed. */
export const withDeadline = <T>(work: Promise<T>, timeoutMs: number, onTimeout: () => Error): Promise<T> =>
	new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => reject(onTimeout()), timeoutMs)
		work.then(
			value => {
				clearTimeout(timer)
				resolve(value)
			},
			(error: unknown) => {
				clearTimeout(timer)
				reject(error)
			},
		)
	})

const backoffMs = (policy: RequestPolicy, attempt: number, random: () => number): number =>
	Math.round(policy.backoffMs * 3 ** (attempt - 1) * (1 + random() * 0.5))

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

interface RequestPolicyHooks {
	sleep?: (ms: number) => Promise<void>
	random?: () => number
}

type AttemptOutcome =
	| { ok: true, response: TransportResponse }
	| { ok: false, error: unknown }

const attemptOnce = async (
	transport: Transport,
	request: TransportRequest,
	timeoutMs: number,
	url: string,
): Promise<AttemptOutcome> => {
	try {
		const response = await withDeadline(
			transport(request),
			timeoutMs,
			() => new RequestTimeoutError(url, timeoutMs),
		)
		return { ok: true, response }
	} catch (error) {
		return { ok: false, error }
	}
}

/**
 * Bound every attempt of `transport` and retry what is transient: no answer in
 * time, a rejected request, or 502/503/504. A request marked
 * `retryable: false` is sent once, still with its deadline. Other statuses,
 * 429 included, go back to the caller unchanged.
 */
export const withRequestPolicy = (
	transport: Transport,
	policy: RequestPolicy,
	{ sleep = pause, random = Math.random }: RequestPolicyHooks = {},
): Transport => async request => {
	const { retryable = true, ...wire } = request
	const attempts = retryable ? policy.retries + 1 : 1
	for (let attempt = 1; ; attempt++) {
		const outcome = await attemptOnce(transport, wire, policy.timeoutMs, request.url)
		const isLastAttempt = attempt >= attempts
		if (!outcome.ok && isLastAttempt) {
			throw outcome.error
		}
		if (outcome.ok && (isLastAttempt || !isTransientStatus(outcome.response.status))) {
			return outcome.response
		}
		await sleep(backoffMs(policy, attempt, random))
	}
}
