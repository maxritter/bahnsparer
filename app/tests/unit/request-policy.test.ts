import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	BACKGROUND_REQUEST_POLICY, FOREGROUND_REQUEST_POLICY, RequestTimeoutError, withDeadline, withRequestPolicy,
	type RequestPolicy,
} from '../../src/lib/request-policy.js'
import type { Transport, TransportRequest, TransportResponse } from '../../src/lib/types.js'

const POLICY: RequestPolicy = { timeoutMs: 1_000, retries: 2, backoffMs: 100 }
const REQUEST: TransportRequest = {
	url: 'https://data-api.ecb.europa.eu/service/data/EXR/D.CZK.EUR.SP00.A?format=csvdata',
	method: 'GET',
	headers: { Accept: 'text/csv' },
	body: null,
}
const ok = (status = 200): TransportResponse => ({ status, body: 'ok' })
const never = (): Promise<TransportResponse> => new Promise(() => undefined)
const noWait = { sleep: async () => undefined, random: () => 0 }

describe('withRequestPolicy', () => {
	afterEach(() => {
		vi.useRealTimers()
	})

	it('passes a healthy answer through after one attempt', async () => {
		const transport = vi.fn<Transport>(async () => ok())
		await expect(withRequestPolicy(transport, POLICY, noWait)(REQUEST)).resolves.toEqual(ok())
		expect(transport).toHaveBeenCalledTimes(1)
	})

	// The Pixel case from 2026-09-18: the ECB GET behind a CD seat quote never
	// answered and the Sitzplatz row stayed on "wird geprueft" for good.
	it('gives up on a request that never answers instead of waiting forever', async () => {
		vi.useFakeTimers()
		const transport = vi.fn<Transport>(never)
		const settled = withRequestPolicy(transport, { ...POLICY, retries: 0 }, noWait)(REQUEST)
		const outcome = expect(settled).rejects.toBeInstanceOf(RequestTimeoutError)
		await vi.advanceTimersByTimeAsync(POLICY.timeoutMs)
		await outcome
		expect(transport).toHaveBeenCalledTimes(1)
	})

	it('retries a timed-out attempt and returns the answer of the next one', async () => {
		vi.useFakeTimers()
		const transport = vi.fn<Transport>()
			.mockImplementationOnce(never)
			.mockImplementationOnce(async () => ok())
		const settled = withRequestPolicy(transport, POLICY, noWait)(REQUEST)
		await vi.advanceTimersByTimeAsync(POLICY.timeoutMs)
		await expect(settled).resolves.toEqual(ok())
		expect(transport).toHaveBeenCalledTimes(2)
	})

	it('names only the endpoint in a timeout, never the query with stations and dates', async () => {
		vi.useFakeTimers()
		const settled = withRequestPolicy(never, { ...POLICY, retries: 0 }, noWait)(REQUEST)
		const outcome = expect(settled).rejects.toThrow(
			'https://data-api.ecb.europa.eu/service/data/EXR/D.CZK.EUR.SP00.A -> no response after 1 s',
		)
		await vi.advanceTimersByTimeAsync(POLICY.timeoutMs)
		await outcome
	})

	it('retries a rejected request and gives up after the policy allows', async () => {
		const transport = vi.fn<Transport>(async () => {
			throw new TypeError('Failed to fetch')
		})
		await expect(withRequestPolicy(transport, POLICY, noWait)(REQUEST)).rejects.toThrow('Failed to fetch')
		expect(transport).toHaveBeenCalledTimes(POLICY.retries + 1)
	})

	it.each([502, 503, 504])('retries a %i and returns the recovered answer', async status => {
		const transport = vi.fn<Transport>()
			.mockResolvedValueOnce(ok(status))
			.mockResolvedValueOnce(ok())
		await expect(withRequestPolicy(transport, POLICY, noWait)(REQUEST)).resolves.toEqual(ok())
		expect(transport).toHaveBeenCalledTimes(2)
	})

	it('returns the last transient answer when every attempt failed', async () => {
		const transport = vi.fn<Transport>(async () => ok(503))
		await expect(withRequestPolicy(transport, POLICY, noWait)(REQUEST)).resolves.toEqual(ok(503))
		expect(transport).toHaveBeenCalledTimes(POLICY.retries + 1)
	})

	// 429 belongs to the request pools: their shared backoff has to see the first one.
	it.each([200, 400, 403, 404, 429, 500])('hands a %i back without another attempt', async status => {
		const transport = vi.fn<Transport>(async () => ok(status))
		await expect(withRequestPolicy(transport, POLICY, noWait)(REQUEST)).resolves.toEqual(ok(status))
		expect(transport).toHaveBeenCalledTimes(1)
	})

	it('sends a request marked not retryable once, still with its deadline', async () => {
		vi.useFakeTimers()
		const transport = vi.fn<Transport>(never)
		const settled = withRequestPolicy(transport, POLICY, noWait)({ ...REQUEST, method: 'POST', retryable: false })
		const outcome = expect(settled).rejects.toBeInstanceOf(RequestTimeoutError)
		await vi.advanceTimersByTimeAsync(POLICY.timeoutMs * 5)
		await outcome
		expect(transport).toHaveBeenCalledTimes(1)
	})

	it('keeps the policy flag off the wire', async () => {
		const transport = vi.fn<Transport>(async () => ok())
		await withRequestPolicy(transport, POLICY, noWait)({ ...REQUEST, retryable: false })
		expect(transport.mock.calls[0]?.[0]).toEqual(REQUEST)
	})

	it('waits longer before each further retry, with bounded jitter', async () => {
		const waits: number[] = []
		const transport = vi.fn<Transport>(async () => ok(503))
		await withRequestPolicy(transport, POLICY, {
			sleep: async ms => { waits.push(ms) },
			random: () => 1,
		})(REQUEST)
		expect(waits).toEqual([150, 450])
	})

	it('keeps a foreground request under about a minute and a background one under the iOS window', () => {
		const worst = ({ timeoutMs, retries, backoffMs }: RequestPolicy): number =>
			timeoutMs * (retries + 1) +
			Array.from({ length: retries }, (_, index) => backoffMs * 3 ** index * 1.5).reduce((sum, ms) => sum + ms, 0)
		expect(worst(FOREGROUND_REQUEST_POLICY)).toBeLessThan(65_000)
		expect(BACKGROUND_REQUEST_POLICY.timeoutMs).toBeLessThan(30_000)
	})
})

describe('withDeadline', () => {
	afterEach(() => {
		vi.useRealTimers()
	})

	it('settles with the work when it finishes in time', async () => {
		await expect(withDeadline(Promise.resolve(7), 1_000, () => new Error('late'))).resolves.toBe(7)
	})

	it('rejects with the deadline error once the time is up', async () => {
		vi.useFakeTimers()
		const settled = withDeadline(new Promise<number>(() => undefined), 1_000, () => new Error('late'))
		const outcome = expect(settled).rejects.toThrow('late')
		await vi.advanceTimersByTimeAsync(1_000)
		await outcome
	})

	it('passes the work error through unchanged', async () => {
		await expect(withDeadline(Promise.reject(new Error('boom')), 1_000, () => new Error('late'))).rejects.toThrow('boom')
	})
})
