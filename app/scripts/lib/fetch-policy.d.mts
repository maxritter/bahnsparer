/** Whether a request may be sent again after a transient failure. */
export type RetryPolicy = 'idempotent' | 'once'

export type FetchPolicy = {
	timeoutMs?: number
	retry?: RetryPolicy
	attempts?: number
	baseDelayMs?: number
	maxDelayMs?: number
}

/** Test seams; every member defaults to the real platform behaviour. */
export type FetchRuntime = {
	fetch?: (url: string, init?: RequestInit) => Promise<Response>
	sleep?: (ms: number) => Promise<void>
	random?: () => number
	now?: () => number
	onRetry?: (message: string) => void
}

export declare const RETRYABLE_STATUSES: Set<number>
export declare const JSON_TIMEOUT_MS: number
export declare const UPLOAD_FLOOR_MS: number
export declare const UPLOAD_BYTES_PER_SECOND: number

/** One attempt ran out of time. Named like the platform's own timeout error. */
export declare class FetchTimeoutError extends Error {
	constructor(timeoutMs: number)
	timeoutMs: number
}

export declare const uploadTimeoutMs: (bytes: number) => number
export declare const retryFor: (method: string | null | undefined) => RetryPolicy
export declare const timeoutFor: (body: unknown) => number
export declare const retryAfterMs: (value: string | null | undefined, now: number) => number | null
export declare const worstCaseMs: (options: {
	timeoutMs: number
	retry: RetryPolicy
	attempts?: number
	maxDelayMs?: number
}) => number

/** fetch() with a deadline per attempt and bounded, jittered retries. */
export declare const fetchWithPolicy: (
	url: string,
	init?: RequestInit,
	policy?: FetchPolicy,
	runtime?: FetchRuntime,
) => Promise<Response>
