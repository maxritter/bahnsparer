import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	RateLimitError, createMeter, createRequestPool, foregroundPool, resetForegroundPool, runPool, sleep,
} from '../../src/lib/throttle.js'

describe('runPool', () => {
	it('counts sequential inner requests in the same pacing and token budget without deadlocking', async () => {
		vi.useFakeTimers()
		vi.setSystemTime(0)
		try {
			const starts: number[] = []
			const pool = createRequestPool({ concurrency: 1, spacingMs: 100, burst: 2, refillPerMinute: 60 })
			const first = pool.run(async () => {
				starts.push(Date.now())
				await pool.pace!()
				starts.push(Date.now())
			})
			const second = pool.run(async () => { starts.push(Date.now()) })
			await vi.runAllTimersAsync()
			await Promise.all([first, second])
			expect(starts.slice(0, 2)).toEqual([0, 100])
			expect(starts[2]).toBeGreaterThanOrEqual(1000)
			expect(starts[2]).toBeLessThan(1010)
		} finally { vi.useRealTimers() }
	})
	it('runs every task and preserves input order', async () => {
		const results = await runPool([1, 2, 3, 4].map(n => async () => n * 10), { spacingMs: 0, concurrency: 2 })
		expect(results.map(r => (r.ok ? r.value : null))).toEqual([10, 20, 30, 40])
	})

	it('never exceeds the concurrency limit', async () => {
		let running = 0
		let peak = 0
		await runPool(
			Array.from({ length: 8 }, () => async () => {
				running++
				peak = Math.max(peak, running)
				await new Promise(resolve => setTimeout(resolve, 5))
				running--
			}),
			{ concurrency: 3, spacingMs: 0 },
		)
		expect(peak).toBeLessThanOrEqual(3)
	})

	it('paces starts globally while requests overlap', async () => {
		vi.useFakeTimers()
		vi.setSystemTime(0)
		try {
			const starts: number[] = []
			let running = 0
			let peak = 0
			const pending = runPool(
				Array.from({ length: 4 }, () => async () => {
					starts.push(Date.now())
					running++
					peak = Math.max(peak, running)
					await sleep(350)
					running--
				}),
				{ concurrency: 4, spacingMs: 100 },
			)

			await vi.runAllTimersAsync()
			await pending

			expect(starts).toEqual([0, 100, 200, 300])
			expect(peak).toBe(4)
		} finally {
			vi.useRealTimers()
		}
	})

	it('shares one concurrency and pacing budget across parallel scans', async () => {
		vi.useFakeTimers()
		vi.setSystemTime(0)
		try {
			const starts: number[] = []
			let running = 0
			let peak = 0
			const pool = createRequestPool({ concurrency: 4, spacingMs: 100 })
			const task = () => async () => {
				starts.push(Date.now())
				running++
				peak = Math.max(peak, running)
				await sleep(350)
				running--
			}
			const pending = Promise.all([
				runPool(Array.from({ length: 4 }, task), { concurrency: 2, pool }),
				runPool(Array.from({ length: 4 }, task), { concurrency: 2, pool }),
			])

			await vi.runAllTimersAsync()
			await pending

			expect(starts).toEqual([0, 100, 200, 300, 400, 500, 600, 700])
			expect(peak).toBe(4)
		} finally {
			vi.useRealTimers()
		}
	})

	it('retries a rate-limited task until it succeeds', async () => {
		let attempts = 0
		const [result] = await runPool([async () => {
			attempts++
			if (attempts < 3) throw new RateLimitError(429)
			return 'ok'
		}], { spacingMs: 1, concurrency: 1 })

		expect(attempts).toBe(3)
		expect(result.ok && result.value).toBe('ok')
	})

	it('gives up after the retry budget and reports failure', async () => {
		let attempts = 0
		const [result] = await runPool([async () => {
			attempts++
			throw new RateLimitError(429)
		}], { spacingMs: 1, retries: 2, concurrency: 1 })

		expect(attempts).toBe(3) // initial + 2 retries
		expect(result.ok).toBe(false)
	})

	it('does not retry an error that is not a rate limit', async () => {
		let attempts = 0
		const [result] = await runPool([async () => {
			attempts++
			throw new Error('boom')
		}], { spacingMs: 0, retries: 5, concurrency: 1 })

		expect(attempts).toBe(1)
		expect(result.ok).toBe(false)
	})

	it('lets one task fail without taking the others down', async () => {
		const results = await runPool([
			async () => 'a',
			async () => { throw new Error('boom') },
			async () => 'c',
		], { spacingMs: 0, concurrency: 1 })

		expect(results.map(r => r.ok)).toEqual([true, false, true])
		expect(results[2].ok && results[2].value).toBe('c')
	})

	it('slows down after a rate limit and does not immediately speed back up', async () => {
		// AIMD: a 429 must widen the gap between requests. Without this, the pool
		// would keep hammering an API that just asked it to stop.
		const spacings: number[] = []
		let attempts = 0
		await runPool(
			[
				async () => { attempts++; if (attempts === 1) throw new RateLimitError(429); return 1 },
				async () => 2,
			],
			{
				spacingMs: 100,
				concurrency: 1,
				onProgress: (_done, _total, info) => spacings.push(info.spacing),
			},
		)
		expect(spacings.length).toBeGreaterThan(0)
		expect(Math.max(...spacings)).toBeGreaterThan(100)
	})

	it('applies a rate-limit pause to already queued workers', async () => {
		vi.useFakeTimers()
		vi.setSystemTime(0)
		try {
			const starts: Array<{ task: string, at: number }> = []
			let limitedAttempts = 0
			const pending = runPool([
				async () => {
					starts.push({ task: 'limited', at: Date.now() })
					limitedAttempts++
					if (limitedAttempts === 1) throw new RateLimitError(429)
				},
				async () => { starts.push({ task: 'queued', at: Date.now() }) },
			], { spacingMs: 100, concurrency: 2, retries: 1 })

			await vi.runAllTimersAsync()
			await pending

			expect(starts[0]).toEqual({ task: 'limited', at: 0 })
			expect(starts.slice(1).every(start => start.at >= 500)).toBe(true)
		} finally {
			vi.useRealTimers()
		}
	})

	it('keeps pacing when the device clock jumps backward instead of parking every request', async () => {
		vi.useFakeTimers()
		vi.setSystemTime(10_000_000)
		try {
			const pool = createRequestPool({ concurrency: 1, spacingMs: 100, maxSpacingMs: 800 })
			const first = pool.run(async () => 'first')
			await vi.runAllTimersAsync()
			expect(await first).toBe('first')

			// An hour backwards, which is what a phone's clock does when NTP
			// corrects it after a cold boot. The pacing deadline set by the request
			// above now sits an hour in the future.
			vi.setSystemTime(10_000_000 - 3_600_000)
			const startedAt = Date.now()
			let ranAt = -1
			const second = pool.run(async () => { ranAt = Date.now() })
			await vi.runAllTimersAsync()
			await second

			// The next request waits out the pool's own ceiling at worst, not the
			// size of the jump - an unclamped wait would put it an hour out.
			expect(ranAt).toBeGreaterThanOrEqual(0)
			expect(ranAt - startedAt).toBeLessThanOrEqual(800)
		} finally {
			vi.useRealTimers()
		}
	})

	it('refills the token bucket rather than draining it when the clock jumps backward', async () => {
		vi.useFakeTimers()
		vi.setSystemTime(10_000_000)
		try {
			// One token of allowance, refilling slowly: if a backward jump subtracted
			// from the bucket, the second request would wait minutes for a refill.
			const pool = createRequestPool({
				concurrency: 1, spacingMs: 0, maxSpacingMs: 800, burst: 2, refillPerMinute: 1,
			})
			await (async () => {
				const first = pool.run(async () => 'first')
				await vi.runAllTimersAsync()
				await first
			})()

			vi.setSystemTime(10_000_000 - 3_600_000)
			const startedAt = Date.now()
			let ranAt = -1
			const second = pool.run(async () => { ranAt = Date.now() })
			await vi.runAllTimersAsync()
			await second

			expect(ranAt - startedAt).toBeLessThanOrEqual(800)
		} finally {
			vi.useRealTimers()
		}
	})

	it('reports progress once per completed task', async () => {
		const onProgress = vi.fn()
		await runPool([async () => 1, async () => 2, async () => 3], { spacingMs: 0, concurrency: 1, onProgress })
		expect(onProgress).toHaveBeenCalledTimes(3)
		expect(onProgress).toHaveBeenLastCalledWith(3, 3, expect.anything())
	})

	it('handles an empty task list', async () => {
		expect(await runPool([], { spacingMs: 0 })).toEqual([])
	})
})

describe('createMeter', () => {
	it('counts requests and computes latency percentiles', () => {
		const meter = createMeter()
		for (const ms of [100, 200, 300, 400, 500]) meter.record(ms)
		const summary = meter.summary()
		expect(summary.requests).toBe(5)
		expect(summary.p50).toBe(300)
		expect(summary.p95).toBe(500)
	})

	it('starts at zero and stays safe with no samples', () => {
		const summary = createMeter().summary()
		expect(summary.requests).toBe(0)
		expect(summary.p50).toBe(0)
		expect(summary.requestsPerMinute).toBeGreaterThanOrEqual(0)
	})

	it('tracks rate limits and failures separately from successes', () => {
		const meter = createMeter()
		meter.record(10)
		meter.rateLimited++
		meter.failed++
		const summary = meter.summary()
		expect(summary.requests).toBe(1)
		expect(summary.rateLimited).toBe(1)
		expect(summary.failed).toBe(1)
	})
})

/*
 * The budget has to survive the search that spent it.
 *
 * DB's bucket is cumulative and does not reset between searches, so a pool
 * created inside `search()` walked into it at full speed every time. Measured
 * on a Pixel 7a on 2026-08-18: three 14-request bursts inside ten minutes, and
 * the third came back 26 of 28 rate limited.
 */
describe('the session request budget', () => {
	beforeEach(() => { resetForegroundPool() })
	afterEach(() => { resetForegroundPool() })

	it('is one pool for every foreground caller', () => {
		expect(foregroundPool()).toBe(foregroundPool())
	})

	it('carries a rate limit into the next search rather than starting fresh', async () => {
		// Its own pool, because the session one refills slowly on purpose and the
		// property under test is that backoff SURVIVES a run, not how long the
		// wait is.
		const pool = createRequestPool({
			concurrency: 2, spacingMs: 120, retries: 3, burst: 10, refillPerMinute: 60_000,
		})
		let attempts = 0
		await pool.run(async () => {
			attempts++
			if (attempts === 1) throw new RateLimitError(429)
			return 'ok'
		})
		const backedOff = pool.spacing()
		expect(backedOff).toBeGreaterThan(120)

		// A second, unrelated run through the same pool still sees it.
		await pool.run(async () => 'ok')
		expect(pool.spacing()).toBe(backedOff)
	})

	/*
	 * The one fact about DB's budget that arrives for free.
	 *
	 * A 429 means the bucket is empty, so retrying into it spends requests that
	 * cannot succeed and pushes recovery further out - eight of them, measured
	 * on a Pixel 7a on 2026-08-19.
	 */
	it('stops spending its allowance the moment DB refuses one', async () => {
		const pool = createRequestPool({
			concurrency: 1, spacingMs: 0, retries: 2, burst: 20, refillPerMinute: 600,
		})
		let attempts = 0
		const started = Date.now()
		await pool.run(async () => {
			attempts++
			if (attempts === 1) throw new RateLimitError(429)
			return 'ok'
		})
		// The retry had to wait for a token rather than going straight out: the
		// bucket had 19 left and the refusal emptied it.
		expect(Date.now() - started).toBeGreaterThanOrEqual(100)
		expect(attempts).toBe(2)
	})

	it('forgets the backoff only when the session is reset', () => {
		const pool = foregroundPool()
		resetForegroundPool()
		expect(foregroundPool()).not.toBe(pool)
		expect(foregroundPool().spacing()).toBe(120)
	})
})

/*
 * AIMD can only react to a refusal; this is what stops one happening.
 *
 * Measured on a Pixel 7a on 2026-08-19, three 14-day searches inside a minute:
 * the first two ran clean at 29 requests each, and the third took ten 429s and
 * never finished. The pool now spends a client-side allowance first.
 */
describe('the client-side token bucket', () => {
	it('lets a whole search through at full speed', async () => {
		const pool = createRequestPool({ concurrency: 8, spacingMs: 0, burst: 50, refillPerMinute: 24 })
		const started = Date.now()
		await Promise.all(Array.from({ length: 29 }, () => pool.run(async () => 'ok')))
		expect(Date.now() - started).toBeLessThan(500)
	})

	it('paces once the allowance is spent instead of letting the request go', async () => {
		// Two tokens, then one every 100 ms.
		const pool = createRequestPool({ concurrency: 4, spacingMs: 0, burst: 2, refillPerMinute: 600 })
		const started = Date.now()
		await Promise.all(Array.from({ length: 4 }, () => pool.run(async () => 'ok')))
		const elapsed = Date.now() - started
		// Two free, two waiting on refill.
		expect(elapsed).toBeGreaterThanOrEqual(150)
		expect(elapsed).toBeLessThan(2_000)
	})

	it('is off unless a budget is asked for, so no other pool changes behaviour', async () => {
		const pool = createRequestPool({ concurrency: 4, spacingMs: 0 })
		const started = Date.now()
		await Promise.all(Array.from({ length: 40 }, () => pool.run(async () => 'ok')))
		expect(Date.now() - started).toBeLessThan(500)
	})
})
