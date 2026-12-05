// Concurrency pool with adaptive spacing, plus request metering.
//
// Measured against int.bahn.de on 2026-08-04: 429 is a cumulative token bucket
// rather than a requests-per-minute ceiling. Lowering the rate from 66/min to
// 21/min produced exactly the same number of 429s, while the first scan of the
// day ran 28 requests at 138/min with none. So a fixed delay cannot be tuned
// correctly in advance - the pool has to react to what it is told.

export class RateLimitError extends Error {
	readonly status: number

	constructor (status: number) {
		super(`rate limited (HTTP ${status})`)
		this.name = 'RateLimitError'
		this.status = status
	}
}

export interface MeterSummary {
	requests: number
	rateLimited: number
	failed: number
	elapsedMs: number
	requestsPerMinute: number
	p50: number
	p95: number
}

export interface Meter {
	rateLimited: number
	failed: number
	record (ms: number): void
	summary (): MeterSummary
}

export const createMeter = (): Meter => {
	const started = Date.now()
	const latencies: number[] = []
	let requests = 0

	const meter: Meter = {
		rateLimited: 0,
		failed: 0,
		record (ms) {
			requests++
			latencies.push(ms)
		},
		summary () {
			const elapsedMs = Date.now() - started
			const sorted = [...latencies].sort((a, b) => a - b)
			const at = (q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] : 0)
			return {
				requests,
				rateLimited: meter.rateLimited,
				failed: meter.failed,
				elapsedMs,
				requestsPerMinute: elapsedMs > 0 ? Number((requests / (elapsedMs / 60000)).toFixed(1)) : 0,
				p50: at(0.5),
				p95: at(0.95),
			}
		},
	}
	return meter
}

export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

export interface RequestPoolOptions {
	concurrency?: number
	spacingMs?: number
	maxSpacingMs?: number
	retries?: number
	/**
	 * Requests the pool will let through before it starts pacing, mirroring DB's
	 * own cumulative bucket. `Infinity` disables the limiter.
	 *
	 * AIMD alone cannot prevent a 429, only react to one - it has nothing to go
	 * on until the first refusal has already happened. Measured on a Pixel 7a on
	 * 2026-08-19, three 14-day searches in under a minute: the first two ran
	 * clean at 29 requests each, and the third took TEN 429s and never finished.
	 * A bucket on this side turns that into waiting, which shows progress and
	 * completes, instead of a retry storm that does not.
	 */
	burst?: number
	/** How fast that allowance comes back, in requests per minute. */
	refillPerMinute?: number
}

export interface RequestPool {
	run<T> (task: () => Promise<T>): Promise<T>
	spacing (): number
	/** Pace an extra request inside an already acquired slot, without re-entering run(). */
	pace? (): Promise<void>
}

export interface PoolOptions extends RequestPoolOptions {
	/** Share one aggregate concurrency, pacing and backoff budget across scans. */
	pool?: RequestPool
	/** `info.spacing` exposes the current AIMD delay, so callers can observe backoff. */
	onProgress?: (done: number, total: number, info: { spacing: number }) => void
}

export type PoolResult<T> = { ok: true, value: T } | { ok: false, error: unknown }

/**
 * One request budget shared by any number of scans.
 *
 * Starts are globally paced. Concurrency hides network latency without raising
 * the launch rate, and a 429 delays every lane rather than only the worker that
 * happened to receive it.
 */
export const createRequestPool = ({
	concurrency = 2, spacingMs = 400, maxSpacingMs = 8000, retries = 5,
	burst = Infinity, refillPerMinute = 60,
}: RequestPoolOptions = {}): RequestPool => {
	const limit = Math.max(1, Math.floor(concurrency))
	let active = 0
	const waiters: Array<() => void> = []
	let spacing = spacingMs
	let cleanStreak = 0
	let nextStartAt = 0
	let pacingTail = Promise.resolve()

	/*
	 * The client-side half of the budget.
	 *
	 * Consumed in start order, because the only caller is inside the serialized
	 * section of `waitForStart` below. A retry after a 429 takes a token too -
	 * it is a request like any other, and the whole point is to stop spending
	 * what DB has already said it will not accept.
	 */
	let tokens = burst
	let refilledAt = Date.now()

	const takeToken = async (): Promise<void> => {
		if (burst === Infinity) return
		for (;;) {
			const now = Date.now()
			// Never negative: the same backward clock jump `waitForStart` guards
			// against would otherwise DRAIN the bucket instead of refilling it.
			const elapsed = Math.max(0, now - refilledAt)
			tokens = Math.min(burst, tokens + (elapsed / 60_000) * refillPerMinute)
			refilledAt = now
			if (tokens >= 1) {
				tokens -= 1
				return
			}
			// Capped, so a long wait still re-checks the clock rather than
			// sleeping through a device suspend in one go.
			const untilNext = Math.ceil(((1 - tokens) / refillPerMinute) * 60_000)
			await sleep(Math.max(50, Math.min(untilNext, 2_000)))
		}
	}

	const acquire = async (): Promise<void> => {
		if (active < limit) {
			active++
			return
		}
		await new Promise<void>(resolve => waiters.push(resolve))
	}

	const release = (): void => {
		const next = waiters.shift()
		if (next) next()
		else active--
	}

	const waitForStart = async (): Promise<void> => {
		let releaseTurn = (): void => {}
		const previous = pacingTail
		pacingTail = new Promise<void>(resolve => { releaseTurn = resolve })
		await previous
		try {
			await takeToken()
			/*
			 * A gap wider than the pool's own ceiling is not a wait, it is a clock.
			 *
			 * `nextStartAt` is only ever set to `Date.now() + spacing`, and `spacing`
			 * never exceeds `maxSpacingMs` - so a larger remaining gap can only mean
			 * the device clock moved BACKWARD underneath us, which phones do after a
			 * cold boot when NTP corrects them. Sleeping it out would park every
			 * request for the size of the jump behind a spinner with no error and no
			 * way back, so the pacing re-anchors on the clock it can actually see.
			 */
			if (nextStartAt - Date.now() > maxSpacingMs) nextStartAt = Date.now()
			// A 429 can move `nextStartAt` while this turn is asleep. Re-check it so
			// an already queued worker observes the shared backoff as well.
			while (nextStartAt > Date.now()) await sleep(nextStartAt - Date.now())
			nextStartAt = Date.now() + spacing
		} finally {
			releaseTurn()
		}
	}

	const penalise = () => {
		cleanStreak = 0
		spacing = Math.min(maxSpacingMs, Math.max(spacing * 2, 500))
		nextStartAt = Math.max(nextStartAt, Date.now() + spacing)
		/*
		 * A 429 is DB stating that its bucket is empty, so empty ours.
		 *
		 * This is the one piece of information about DB's budget that arrives
		 * for free, and it beats any constant fitted from outside. Without it
		 * the client kept whatever allowance it thought it had and threw request
		 * after request at a closed door - measured on a Pixel 7a on 2026-08-19,
		 * a third search inside a minute spent EIGHT of them that way, each one
		 * a refusal that pushed recovery further out. Zeroing the tokens turns
		 * those into a wait, which is what DB is asking for.
		 */
		tokens = 0
	}
	/**
	 * Recovery is proportional to the pool's own base spacing, not a fixed step.
	 *
	 * It used to subtract a flat 250 ms every 5 clean responses, which was
	 * written when the foreground pool paced starts 450 ms apart. At the 120 ms
	 * the foreground pool now uses, one 429 raises spacing to 500 ms and a flat
	 * step needs ten more clean responses to undo it - longer than the whole
	 * 14-day scan that provoked it, so the backoff outlived the burst that
	 * earned it. Thirty percent every three responses gets back to base in nine.
	 */
	const reward = () => {
		if (++cleanStreak >= 3) {
			cleanStreak = 0
			spacing = Math.max(spacingMs, Math.round(spacing * 0.7))
		}
	}

	return {
		spacing: () => spacing,
		pace: waitForStart,
		async run<T> (task: () => Promise<T>): Promise<T> {
			await acquire()
			try {
				for (let attempt = 0; ; attempt++) {
					await waitForStart()
					try {
						const value = await task()
						reward()
						return value
					} catch (error) {
						const isRateLimit = error instanceof Error && error.name === 'RateLimitError'
						if (!isRateLimit) throw error
						penalise()
						if (attempt >= retries) throw error
						// `spacing` already doubles on every 429. Multiplying it by the
						// attempt again made the gaps grow 4x and overshot DB's measured
						// 15-30 s recovery window after only a few responses.
						await sleep(spacing)
					}
				}
			} finally {
				release()
			}
		}
	}
}

/** Runs tasks with bounded concurrency through a shared, adaptive request pool. */
export const runPool = async <T>(
	tasks: Array<() => Promise<T>>,
	{
		concurrency = 2, spacingMs = 400, maxSpacingMs = 8000, retries = 5,
		pool, onProgress,
	}: PoolOptions = {},
): Promise<Array<PoolResult<T>>> => {
	const results = new Array<PoolResult<T>>(tasks.length)
	const requestPool = pool ?? createRequestPool({ concurrency, spacingMs, maxSpacingMs, retries })
	let cursor = 0
	let done = 0

	const worker = async (): Promise<void> => {
		while (cursor < tasks.length) {
			const index = cursor++
			try {
				results[index] = { ok: true, value: await requestPool.run(tasks[index]) }
			} catch (error) {
				results[index] = { ok: false, error }
			}
			done++
			onProgress?.(done, tasks.length, { spacing: requestPool.spacing() })
		}
	}

	const workers = Math.min(tasks.length, Math.max(1, Math.floor(concurrency)))
	await Promise.all(Array.from({ length: workers }, worker))
	return results
}

/*
 * ONE request budget for the whole session, not one per search.
 *
 * The pool used to be created inside `search()`, so every search started with a
 * fresh AIMD state and no memory of the 429s the last one collected. DB's
 * bucket is cumulative and does NOT reset between searches, so three searches
 * in quick succession walked into it at full speed every time - measured on a
 * Pixel 7a on 2026-08-18, three 14-request bursts inside ten minutes and the
 * third came back 26 of 28 rate limited.
 *
 * It is also what closes the other hole. The day detail, the first-class
 * comparison, the Deutschlandticket probe and the fare ladder are fired
 * straight from ConnectionPicker, and the split check from the summary; none of
 * them went through a pool at all, so opening a few days could spend a dozen
 * requests the calendar's own backoff never saw.
 *
 * ⛔ Nothing that runs INSIDE a task handed to this pool may call run() again -
 * the outer call holds a slot while the inner one waits for one, which is a
 * deadlock rather than a slow request. `scanCalendar` passes it to `runPool`,
 * so `DbApi` itself stays unpooled and the wrapping happens at the call site.
 * Sequential extra calls within that slot use pace() to keep every actual
 * request inside the same start-rate, token and backoff budget.
 */
let foreground: RequestPool | null = null
let reservations: Record<string, RequestPool> = {}

export const foregroundPool = (): RequestPool => {
	if (!foreground) {
		/*
		 * Measured settings; the reasoning is in bahnsparer-db-api.md.
		 *
		 * `burst` and `refillPerMinute` are the client-side half of DB's own
		 * bucket, fitted to what the phone saw on 2026-08-19 rather than to the
		 * shape of the API docs. Two 28-request searches back to back ran clean;
		 * a third inside the same minute did not, and 50/24 was still generous
		 * enough to let twelve of its requests through into a bucket DB had
		 * already closed - seven 429s.
		 *
		 * 56 is therefore the burst (two full searches at the 14-day cap, which
		 * is what measured clean) and the refill is deliberately slow, because
		 * DB's own recovery measured far slower than the 15-30 s its 429s
		 * suggest: the fourth search only ran clean about ninety seconds later.
		 */
		foreground = createRequestPool({
			concurrency: 8, spacingMs: 120, retries: 6, burst: 56, refillPerMinute: 12,
		})
	}
	return foreground
}

/** A conservative budget isolated per reservation or currency provider. */
export const reservationProviderPool = (providerId = 'cd'): RequestPool => {
	if (!reservations[providerId]) {
		reservations[providerId] = createRequestPool({
			concurrency: 1, spacingMs: 450, maxSpacingMs: 8000, retries: 2,
			burst: 12, refillPerMinute: 10,
		})
	}
	return reservations[providerId]
}

/** Tests only: drops the session's accumulated pacing and backoff. */
export const resetForegroundPool = (): void => {
	foreground = null
	reservations = {}
}
