// Deadlines and retries for the release tooling's HTTP calls (App Store
// Connect, Google Play, TestFlight, operator station pages).
//
// WHY THIS EXISTS
//
// A request that never answers stalls `npm run release:local` with no error and
// no end. So every attempt here has a deadline that really aborts, and the
// deadline covers the whole body, not only the headers: a response can start
// and then stall. The body is buffered inside that deadline, so reading the
// returned Response can never hang either.
//
// ⛔ A RETRY MUST NOT REPEAT AN EFFECT. Only transient failures are retried - a
// network error, a timeout, 429 (Retry-After honoured up to the cap), 502, 503
// and 504 - and only for requests whose repeat leaves the same state. By
// default that is decided by the method: GET, HEAD, PUT, PATCH and DELETE are
// retried, POST is sent exactly once. Every PATCH in these scripts writes fixed
// values, every PUT replaces a whole resource or uploads the same bytes to a
// presigned URL, and every POST creates something (an edit, a reservation, a
// localization, a submission) that a blind repeat could create twice. A PATCH
// that is not to fixed values must pass `retry: 'once'`; a POST without a
// lasting effect (a token exchange) may pass `retry: 'idempotent'`.
//
// Other 4xx answers and 500 are returned at once: a repeat would get the same
// answer, and a 500 may already have done the work.
//
// Kept dependency-free: a release script that imports a helper is one more
// thing that can break at the worst moment, so this one is plain Node.

/** HTTP answers that say "try again", as opposed to "this will not work". */
export const RETRYABLE_STATUSES = new Set([429, 502, 503, 504])

const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE'])

// A Response with one of these statuses must not be constructed with a body.
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304])

/** A JSON API call: Apple and Google answer in well under a second normally. */
export const JSON_TIMEOUT_MS = 30_000

/*
 * A binary upload (AAB, screenshot, preview chunk) is sized to its bytes: a
 * slow home uplink of 256 KB/s, never less than two minutes. A 20 MB AAB gets
 * the floor, a 100 MB one 400 s.
 */
export const UPLOAD_FLOOR_MS = 120_000
export const UPLOAD_BYTES_PER_SECOND = 256 * 1024

const DEFAULT_ATTEMPTS = 3
const DEFAULT_BASE_DELAY_MS = 1000
const DEFAULT_MAX_DELAY_MS = 15_000

/** One attempt ran out of time. Named like the platform's own timeout error. */
export class FetchTimeoutError extends Error {
	constructor(timeoutMs) {
		// No URL in the message: presigned upload URLs carry their signature.
		super(`request timed out after ${timeoutMs} ms`)
		this.name = 'TimeoutError'
		this.timeoutMs = timeoutMs
	}
}

/** The deadline for sending `bytes` over a slow uplink, with a two-minute floor. */
export const uploadTimeoutMs = bytes =>
	Math.max(UPLOAD_FLOOR_MS, Math.ceil((bytes / UPLOAD_BYTES_PER_SECOND) * 1000))

/** Whether a request with this method may be sent again: 'idempotent' or 'once'. */
export const retryFor = method =>
	IDEMPOTENT_METHODS.has(String(method ?? 'GET').toUpperCase()) ? 'idempotent' : 'once'

const binaryLength = body => {
	if (body instanceof ArrayBuffer) {
		return body.byteLength
	}
	if (ArrayBuffer.isView(body)) {
		return body.byteLength
	}
	return null
}

/** The default deadline for this body: sized uploads, 30 s for everything else. */
export const timeoutFor = body => {
	const bytes = binaryLength(body)
	return bytes === null ? JSON_TIMEOUT_MS : uploadTimeoutMs(bytes)
}

/** Retry-After in milliseconds, from delta-seconds or an HTTP date; null when absent or invalid. */
export const retryAfterMs = (value, now) => {
	const trimmed = value?.trim()
	if (!trimmed) {
		return null
	}
	if (/^\d+$/.test(trimmed)) {
		return Number(trimmed) * 1000
	}
	const date = Date.parse(trimmed)
	return Number.isNaN(date) ? null : Math.max(0, date - now)
}

/** The longest one call can take: every attempt and every capped wait. */
export const worstCaseMs = ({ timeoutMs, retry, attempts = DEFAULT_ATTEMPTS, maxDelayMs = DEFAULT_MAX_DELAY_MS }) => {
	const count = retry === 'once' ? 1 : attempts
	return count * timeoutMs + (count - 1) * maxDelayMs
}

const sleepFor = ms => new Promise(resolve => setTimeout(resolve, ms))

const hostOf = url => {
	try {
		return new URL(url).host
	} catch {
		return 'request'
	}
}

const attemptOnce = async (fetchImpl, url, init, timeoutMs) => {
	const controller = new AbortController()
	let failure
	const stopped = new Promise((_, reject) => {
		controller.signal.addEventListener('abort', () => reject(failure), { once: true })
	})
	stopped.catch(() => {})
	const timer = setTimeout(() => {
		failure = new FetchTimeoutError(timeoutMs)
		controller.abort(failure)
	}, timeoutMs)
	try {
		// The race returns control at the deadline even from an implementation
		// that ignores the signal; the abort still cancels the real request.
		const response = await Promise.race([fetchImpl(url, { ...init, signal: controller.signal }), stopped])
		const body = NULL_BODY_STATUSES.has(response.status)
			? null
			: await Promise.race([response.arrayBuffer(), stopped])
		return new Response(body, {
			status: response.status,
			statusText: response.statusText,
			headers: response.headers,
		})
	} catch (error) {
		throw failure ?? error
	} finally {
		clearTimeout(timer)
	}
}

const GONE_STATUSES = new Set([404, 410])

/** The effective policy and runtime of one call, with its backoff and retry notice. */
const resolveSettings = (url, init, policy, runtime) => {
	const method = String(init.method ?? 'GET').toUpperCase()
	const retry = policy.retry ?? retryFor(method)
	const attempts = retry === 'once' ? 1 : Math.max(1, policy.attempts ?? DEFAULT_ATTEMPTS)
	const baseDelay = policy.baseDelayMs ?? DEFAULT_BASE_DELAY_MS
	const maxDelay = policy.maxDelayMs ?? DEFAULT_MAX_DELAY_MS
	const random = runtime.random ?? Math.random
	const onRetry = runtime.onRetry ?? (message => console.warn(message))
	return {
		url,
		init,
		method,
		attempts,
		maxDelay,
		timeoutMs: policy.timeoutMs ?? timeoutFor(init.body),
		fetchImpl: runtime.fetch ?? ((target, options) => fetch(target, options)),
		sleep: runtime.sleep ?? sleepFor,
		now: runtime.now ?? Date.now,
		// Equal jitter: at least half the step, so no retry collapses to zero.
		backoff: attempt => {
			const step = Math.min(maxDelay, baseDelay * 2 ** (attempt - 1))
			return step / 2 + random() * (step / 2)
		},
		announce: (attempt, reason, waitMs) => onRetry(
			`[fetch] ${method} ${hostOf(url)}: ${reason}; attempt ${attempt + 1}/${attempts} in ${Math.round(waitMs)} ms`),
	}
}

/** Either the final `result` of a received response, or the wait before the next attempt. */
const responseOutcome = (response, attempt, settings) => {
	if (settings.method === 'DELETE' && attempt > 1 && GONE_STATUSES.has(response.status)) {
		return { result: new Response(null, { status: 204 }) }
	}
	if (attempt >= settings.attempts || !RETRYABLE_STATUSES.has(response.status)) {
		return { result: response }
	}
	const retryAfter = retryAfterMs(response.headers.get('retry-after'), settings.now())
	// Asking sooner than the server said would only earn another 429.
	if (retryAfter !== null && retryAfter > settings.maxDelay) {
		return { result: response }
	}
	return { waitMs: Math.max(settings.backoff(attempt), retryAfter ?? 0), reason: `HTTP ${response.status}` }
}

const attemptOutcome = async (settings, attempt) => {
	let response
	try {
		response = await attemptOnce(settings.fetchImpl, settings.url, settings.init, settings.timeoutMs)
	} catch (error) {
		if (attempt >= settings.attempts) {
			throw error
		}
		return { waitMs: settings.backoff(attempt), reason: error?.message ?? String(error) }
	}
	return responseOutcome(response, attempt, settings)
}

/**
 * fetch() with a deadline per attempt and bounded, jittered retries.
 *
 * Resolves with the final Response, a non-2xx one included, so each script
 * keeps its own error handling. Rejects with the last network error or a
 * FetchTimeoutError. The body must be replayable (string, Buffer,
 * URLSearchParams), because a retry sends the same init again.
 *
 * A DELETE that answers 404 or 410 on a retry resolves as 204: the resource is
 * gone, which is all a DELETE asks, and the earlier attempt may well have
 * removed it before its answer was lost.
 *
 * @param {string} url
 * @param {RequestInit} [init]
 * @param {{ timeoutMs?: number, retry?: 'idempotent' | 'once', attempts?: number,
 *   baseDelayMs?: number, maxDelayMs?: number }} [policy]
 *   Defaults: `timeoutFor(init.body)`, `retryFor(init.method)`, 3 attempts,
 *   1 s first wait doubling with jitter, 15 s cap on any wait.
 * @param {{ fetch?: typeof fetch, sleep?: (ms: number) => Promise<void>,
 *   random?: () => number, now?: () => number,
 *   onRetry?: (message: string) => void }} [runtime] Test seams.
 */
export const fetchWithPolicy = async (url, init = {}, policy = {}, runtime = {}) => {
	const settings = resolveSettings(url, init, policy, runtime)
	for (let attempt = 1; ; attempt += 1) {
		const outcome = await attemptOutcome(settings, attempt)
		if ('result' in outcome) {
			return outcome.result
		}
		settings.announce(attempt, outcome.reason, outcome.waitMs)
		await settings.sleep(outcome.waitMs)
	}
}
