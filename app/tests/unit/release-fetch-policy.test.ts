// @vitest-environment node
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import {
	FetchTimeoutError,
	JSON_TIMEOUT_MS,
	fetchWithPolicy,
	retryAfterMs,
	retryFor,
	timeoutFor,
	uploadTimeoutMs,
	worstCaseMs,
} from '../../scripts/lib/fetch-policy.mjs'

const reply = (status: number, body: unknown = null, headers: Record<string, string> = {}) =>
	new Response(body === null ? null : JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json', ...headers },
	})

/** A fetch that answers from a script, one step per attempt. */
const scripted = (...steps: Array<Response | Error>) =>
	vi.fn(async (_url: string, _init?: RequestInit) => {
		const step = steps.shift()
		if (!step) throw new Error('no scripted answer left')
		if (step instanceof Error) throw step
		return step
	})

const quiet = (fetch: ReturnType<typeof scripted>) => ({
	fetch,
	sleep: vi.fn(async (_ms: number) => {}),
	random: () => 0.5,
	now: () => 0,
	onRetry: vi.fn((_message: string) => {}),
})

describe('which requests may be repeated', () => {
	it('retries reads, replacements and fixed-value writes, and sends a POST once', () => {
		for (const method of ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'get']) {
			expect(retryFor(method)).toBe('idempotent')
		}
		expect(retryFor(undefined)).toBe('idempotent')
		expect(retryFor('POST')).toBe('once')
	})

	it('sizes an upload deadline to its bytes with a two-minute floor', () => {
		expect(timeoutFor(undefined)).toBe(JSON_TIMEOUT_MS)
		expect(timeoutFor('{"data":{}}')).toBe(JSON_TIMEOUT_MS)
		expect(timeoutFor(new URLSearchParams({ a: 'b' }))).toBe(JSON_TIMEOUT_MS)
		expect(timeoutFor(Buffer.alloc(1024 * 1024))).toBe(120_000)
		expect(uploadTimeoutMs(100 * 1024 * 1024)).toBe(400_000)
		expect(timeoutFor(new Uint8Array(100 * 1024 * 1024))).toBe(400_000)
	})
})

describe('fetchWithPolicy', () => {
	it('retries a transient answer and a network error with growing, jittered waits', async () => {
		const fetch = scripted(reply(503), new TypeError('fetch failed'), reply(200, { ok: true }))
		const runtime = quiet(fetch)

		const response = await fetchWithPolicy('https://api.test/v1/builds', {}, {}, runtime)

		expect(response.status).toBe(200)
		await expect(response.json()).resolves.toEqual({ ok: true })
		expect(fetch).toHaveBeenCalledTimes(3)
		// Equal jitter with random() = 0.5: three quarters of 1 s, then of 2 s.
		expect(runtime.sleep.mock.calls.map(([ms]) => ms)).toEqual([750, 1500])
	})

	it('repeats a presigned PUT with the identical bytes', async () => {
		const fetch = scripted(reply(504), reply(200))
		const chunk = Buffer.from('png bytes')

		await fetchWithPolicy('https://upload.test/chunk?sig=secret', { method: 'PUT', body: chunk }, {}, quiet(fetch))

		expect(fetch).toHaveBeenCalledTimes(2)
		expect(fetch.mock.calls[1]?.[1]?.body).toBe(chunk)
	})

	it.each([400, 401, 403, 404, 409, 422, 500])('never retries a %i', async status => {
		const fetch = scripted(reply(status), reply(200))

		const response = await fetchWithPolicy('https://api.test/v1/apps', {}, {}, quiet(fetch))

		expect(response.status).toBe(status)
		expect(fetch).toHaveBeenCalledTimes(1)
	})

	it('sends a creating POST exactly once, whatever goes wrong', async () => {
		const unavailable = scripted(reply(503), reply(201))
		const response = await fetchWithPolicy('https://api.test/v1/appScreenshots',
			{ method: 'POST', body: '{}' }, {}, quiet(unavailable))
		expect(response.status).toBe(503)
		expect(unavailable).toHaveBeenCalledTimes(1)

		const lost = scripted(new TypeError('socket hang up'), reply(201))
		await expect(fetchWithPolicy('https://api.test/v1/edits',
			{ method: 'POST' }, {}, quiet(lost))).rejects.toThrow('socket hang up')
		expect(lost).toHaveBeenCalledTimes(1)
	})

	it('lets a POST without a lasting effect opt into retries', async () => {
		const fetch = scripted(reply(502), reply(200, { access_token: 'x' }))

		const response = await fetchWithPolicy('https://oauth.test/token',
			{ method: 'POST', body: new URLSearchParams({ a: 'b' }) }, { retry: 'idempotent' }, quiet(fetch))

		expect(response.status).toBe(200)
		expect(fetch).toHaveBeenCalledTimes(2)
	})

	it('hands back the last transient answer, or rethrows the last error, once attempts run out', async () => {
		const busy = scripted(reply(503), reply(503), reply(503), reply(200))
		expect((await fetchWithPolicy('https://api.test/a', {}, {}, quiet(busy))).status).toBe(503)
		expect(busy).toHaveBeenCalledTimes(3)

		const down = scripted(new TypeError('a'), new TypeError('b'), new TypeError('still down'))
		await expect(fetchWithPolicy('https://api.test/a', {}, {}, quiet(down))).rejects.toThrow('still down')
		expect(down).toHaveBeenCalledTimes(3)
	})

	it('waits for Retry-After within the cap and gives up rather than asking early', async () => {
		const brief = scripted(reply(429, null, { 'retry-after': '5' }), reply(200))
		const briefRuntime = quiet(brief)
		await fetchWithPolicy('https://api.test/a', {}, {}, briefRuntime)
		expect(briefRuntime.sleep.mock.calls[0]?.[0]).toBe(5_000)

		const long = scripted(reply(429, null, { 'retry-after': '3600' }), reply(200))
		const longRuntime = quiet(long)
		expect((await fetchWithPolicy('https://api.test/a', {}, {}, longRuntime)).status).toBe(429)
		expect(long).toHaveBeenCalledTimes(1)
		expect(longRuntime.sleep).not.toHaveBeenCalled()
	})

	it('treats a DELETE that finds nothing on its retry as done', async () => {
		const fetch = scripted(new TypeError('socket hang up'), reply(404))
		const response = await fetchWithPolicy('https://api.test/v1/appScreenshots/1',
			{ method: 'DELETE' }, {}, quiet(fetch))
		expect(response.status).toBe(204)
		expect(response.ok).toBe(true)

		const missing = scripted(reply(404))
		expect((await fetchWithPolicy('https://api.test/v1/appScreenshots/1',
			{ method: 'DELETE' }, {}, quiet(missing))).status).toBe(404)
	})

	it('logs a retry by method and host, never the presigned query', async () => {
		const fetch = scripted(reply(503), reply(200))
		const runtime = quiet(fetch)

		await fetchWithPolicy('https://upload.test/path?X-Amz-Signature=secret', { method: 'PUT', body: Buffer.alloc(1) },
			{}, runtime)

		const message = runtime.onRetry.mock.calls[0]?.[0] ?? ''
		expect(message).toContain('PUT upload.test')
		expect(message).toContain('HTTP 503')
		expect(message).not.toContain('secret')
	})
})

describe('fetchWithPolicy deadlines', () => {
	it('aborts an attempt that never answers', async () => {
		const signals: AbortSignal[] = []
		// Ignores its signal on purpose: the deadline must hold regardless.
		const fetch = vi.fn((_url: string, init?: RequestInit) => {
			if (init?.signal) signals.push(init.signal)
			return new Promise<Response>(() => {})
		})

		const failure = await fetchWithPolicy('https://api.test/a', { method: 'POST' }, { timeoutMs: 20 }, { fetch })
			.catch((error: unknown) => error)

		expect(failure).toBeInstanceOf(FetchTimeoutError)
		expect((failure as Error).name).toBe('TimeoutError')
		expect(signals[0]?.aborted).toBe(true)
		expect(fetch).toHaveBeenCalledTimes(1)
	})

	it('retries a timed-out read', async () => {
		let calls = 0
		const fetch = vi.fn(async () => {
			calls += 1
			return calls < 3 ? new Promise<Response>(() => {}) : reply(200)
		})

		const response = await fetchWithPolicy('https://api.test/a', {},
			{ timeoutMs: 20, baseDelayMs: 1, maxDelayMs: 1 }, { fetch, onRetry: () => {} })

		expect(response.status).toBe(200)
		expect(fetch).toHaveBeenCalledTimes(3)
	})

	it('covers a body that starts and then stalls', async () => {
		const fetch = vi.fn(async () => new Response(new ReadableStream({ start() {} }), { status: 200 }))

		await expect(fetchWithPolicy('https://api.test/a', { method: 'POST' }, { timeoutMs: 20 }, { fetch }))
			.rejects.toBeInstanceOf(FetchTimeoutError)
	})
})

describe('policy arithmetic', () => {
	it('reads Retry-After as seconds or an HTTP date', () => {
		const now = Date.parse('2026-09-18T12:00:00.000Z')
		expect(retryAfterMs('2', now)).toBe(2_000)
		expect(retryAfterMs('Fri, 18 Sep 2026 12:00:03 GMT', now)).toBe(3_000)
		expect(retryAfterMs('soon', now)).toBeNull()
		expect(retryAfterMs(null, now)).toBeNull()
	})

	it('bounds a call by every attempt and every capped wait', () => {
		expect(worstCaseMs({ timeoutMs: 30_000, retry: 'idempotent' })).toBe(120_000)
		expect(worstCaseMs({ timeoutMs: 30_000, retry: 'once' })).toBe(30_000)
	})
})

describe('release transports', () => {
	let keyDir = ''

	beforeAll(() => {
		// A throwaway key generated here, never a real credential.
		keyDir = mkdtempSync(join(tmpdir(), 'bahnsparer-fetch-policy-'))
		const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
		writeFileSync(join(keyDir, 'AuthKey_TEST.p8'), privateKey.export({ type: 'pkcs8', format: 'pem' }))
	})

	afterAll(() => {
		rmSync(keyDir, { recursive: true, force: true })
	})

	afterEach(() => {
		vi.useRealTimers()
		vi.unstubAllGlobals()
		vi.unstubAllEnvs()
		vi.restoreAllMocks()
		vi.resetModules()
	})

	// Deadlines and waits run on a fake clock; setImmediate stays real so the
	// key-file read inside ascToken() can finish between turns.
	const fakeClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

	const settle = async <T>(pending: Promise<T>) => {
		let outcome: { value: T } | { error: unknown } | undefined
		pending.then(value => { outcome = { value } }, (error: unknown) => { outcome = { error } })
		for (let turn = 0; !outcome && turn < 1_000; turn += 1) {
			await new Promise(resolve => setImmediate(resolve))
			await vi.advanceTimersByTimeAsync(1_000)
		}
		return outcome
	}

	const loadAsc = async () => {
		vi.stubEnv('ASC_KEY_PATH', join(keyDir, 'AuthKey_TEST.p8'))
		return import('../../scripts/asc.mjs')
	}

	it('asc() retries a read but never repeats a create', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {})
		fakeClock()
		const { asc } = await loadAsc()

		const read = scripted(reply(502), reply(200, { data: [] }))
		vi.stubGlobal('fetch', read)
		expect(await settle(asc('GET', '/certificates'))).toEqual({ value: { data: [] } })
		expect(read).toHaveBeenCalledTimes(2)

		const create = scripted(reply(503), reply(201, { data: { id: 'c1' } }))
		vi.stubGlobal('fetch', create)
		const created = await settle(asc('POST', '/appStoreVersions', { data: {} }))
		expect(String((created as { error: Error }).error)).toContain('POST /appStoreVersions -> 503')
		expect(create).toHaveBeenCalledTimes(1)
	})

	it('asc() gives up on a request that never answers', async () => {
		fakeClock()
		const { asc } = await loadAsc()
		const hang = vi.fn(() => new Promise<Response>(() => {}))
		vi.stubGlobal('fetch', hang)

		const outcome = await settle(asc('POST', '/betaAppReviewSubmissions', { data: {} }))

		// A fresh module copy, so match by name rather than by class identity.
		expect((outcome as { error: Error }).error.name).toBe('TimeoutError')
		expect(hang).toHaveBeenCalledTimes(1)
	})

	it('Play call() sends edits.insert and uploads once, and gives :commit two minutes', async () => {
		fakeClock()
		const { call } = await import('../../scripts/play-api.mjs')
		const hang = vi.fn(() => new Promise<Response>(() => {}))
		vi.stubGlobal('fetch', hang)

		const insert = await settle(call('token', 'https://play.test/edits', { method: 'POST' }))
		expect((insert as { error: FetchTimeoutError }).error.timeoutMs).toBe(30_000)

		const upload = await settle(call('token', 'https://play.test/upload/edits/1/listings/de-DE/phoneScreenshots',
			{ method: 'POST', body: Buffer.alloc(2 * 1024 * 1024), contentType: 'image/png' }))
		expect((upload as { error: FetchTimeoutError }).error.timeoutMs).toBe(120_000)

		const commit = await settle(call('token', 'https://play.test/edits/1:commit', { method: 'POST' }))
		expect((commit as { error: FetchTimeoutError }).error.timeoutMs).toBe(120_000)
		expect(hang).toHaveBeenCalledTimes(3)
	})

	it('Play accessToken() retries the token exchange, which has no lasting effect', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {})
		fakeClock()
		const { accessToken } = await import('../../scripts/play-api.mjs')
		const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
		const exchange = scripted(reply(503), reply(200, { access_token: 'fresh' }))
		vi.stubGlobal('fetch', exchange)

		const outcome = await settle(accessToken({
			client_email: 'release@test.invalid',
			private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
		}))

		expect(outcome).toEqual({ value: 'fresh' })
		expect(exchange).toHaveBeenCalledTimes(2)
	})

	it('TestFlight auto-notify retries its fixed-value PATCH', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {})
		fakeClock()
		const { enableAutomaticNotifications } = await import('../../scripts/testflight-external.mjs')
		const fetch = scripted(
			reply(200, { data: { id: 'detail-1' } }),
			new TypeError('socket hang up'),
			reply(200, { data: { id: 'detail-1' } }),
		)
		vi.stubGlobal('fetch', fetch)

		expect(await settle(enableAutomaticNotifications('jwt', 'build-1'))).toEqual({ value: undefined })
		expect(fetch.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual(['GET', 'PATCH', 'PATCH'])
		expect(fetch.mock.calls[1]?.[1]?.body).toBe(fetch.mock.calls[2]?.[1]?.body)
	})
})
