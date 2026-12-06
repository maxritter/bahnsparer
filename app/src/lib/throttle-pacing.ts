// The parts of a request pool's pacing: concurrency slots, the client-side
// token bucket, the serialized start gate and the AIMD spacing it follows.

export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** Concurrency slots: `acquire` waits for a free one, `release` hands it on. */
export const createSlots = (concurrency: number) => {
	const limit = Math.max(1, Math.floor(concurrency))
	let active = 0
	const waiters: Array<() => void> = []
	return {
		acquire: async (): Promise<void> => {
			if (active < limit) {
				active++
				return
			}
			await new Promise<void>(resolve => waiters.push(resolve))
		},
		release: (): void => {
			const next = waiters.shift()
			if (next) {
				next()
			} else {
				active--
			}
		},
	}
}

export interface TokenBucket {
	take: () => Promise<void>
	empty: () => void
}

/*
 * The client-side half of the budget.
 *
 * Consumed in start order, because the only caller is inside the serialized
 * start gate (`createStartGate`) below. A retry after a 429 takes a token too -
 * it is a request like any other, and the whole point is to stop spending
 * what DB has already said it will not accept.
 */
export const createTokenBucket = (burst: number, refillPerMinute: number): TokenBucket => {
	let tokens = burst
	let refilledAt = Date.now()

	const refill = (): void => {
		const now = Date.now()
		// Never negative: the same backward clock jump the start gate guards
		// against would otherwise DRAIN the bucket instead of refilling it.
		const elapsed = Math.max(0, now - refilledAt)
		tokens = Math.min(burst, tokens + (elapsed / 60_000) * refillPerMinute)
		refilledAt = now
	}

	return {
		take: async (): Promise<void> => {
			if (burst === Infinity) {
				return
			}
			for (;;) {
				refill()
				if (tokens >= 1) {
					tokens -= 1
					return
				}
				// Capped, so a long wait still re-checks the clock rather than
				// sleeping through a device suspend in one go.
				const untilNext = Math.ceil(((1 - tokens) / refillPerMinute) * 60_000)
				await sleep(Math.max(50, Math.min(untilNext, 2000)))
			}
		},
		empty: (): void => {
			tokens = 0
		},
	}
}

/** The shared AIMD state every lane of one pool paces itself by. */
export interface Pacing {
	spacing: number
	cleanStreak: number
	nextStartAt: number
}

/** Serializes starts so each one waits for a token and the current spacing. */
export const createStartGate = (pacing: Pacing, bucket: TokenBucket, maxSpacingMs: number) => {
	let pacingTail = Promise.resolve()

	return async (): Promise<void> => {
		let releaseTurn = (): void => {}
		const previous = pacingTail
		pacingTail = new Promise<void>(resolve => {
			releaseTurn = resolve
		})
		await previous
		try {
			await bucket.take()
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
			if (pacing.nextStartAt - Date.now() > maxSpacingMs) {
				pacing.nextStartAt = Date.now()
			}
			// A 429 can move `nextStartAt` while this turn is asleep. Re-check it so
			// an already queued worker observes the shared backoff as well.
			while (pacing.nextStartAt > Date.now()) {
				await sleep(pacing.nextStartAt - Date.now())
			}
			pacing.nextStartAt = Date.now() + pacing.spacing
		} finally {
			releaseTurn()
		}
	}
}

export const penalise = (pacing: Pacing, bucket: TokenBucket, maxSpacingMs: number): void => {
	pacing.cleanStreak = 0
	pacing.spacing = Math.min(maxSpacingMs, Math.max(pacing.spacing * 2, 500))
	pacing.nextStartAt = Math.max(pacing.nextStartAt, Date.now() + pacing.spacing)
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
	bucket.empty()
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
export const reward = (pacing: Pacing, spacingMs: number): void => {
	pacing.cleanStreak++
	if (pacing.cleanStreak >= 3) {
		pacing.cleanStreak = 0
		pacing.spacing = Math.max(spacingMs, Math.round(pacing.spacing * 0.7))
	}
}
