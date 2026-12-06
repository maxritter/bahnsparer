// One collection cycle for collect.ts: interruptible timing, AIMD pacing and
// the request-and-store step for every journey due on a cycle.

import { fetchDay } from './api.ts'
import { daysUntil, journeysDueOnCycle } from './config.ts'
import type { makeInserter } from './db.ts'
import { cheapest, cheapestBucket, is2xx } from './parse.ts'
import type { Journey, ProfileSpec, Scenarios } from './types.ts'

// ---- interruptible timing ------------------------------------------------

let stopping = false
let pendingTimer: NodeJS.Timeout | null = null

export const isStopping = (): boolean => stopping

/** Marks the run as stopping and cancels the pending wait, so no new request starts. */
export const stopTiming = (): void => {
	stopping = true
	if (pendingTimer) {
		clearTimeout(pendingTimer)
		pendingTimer = null
	}
}

export const sleep = (ms: number): Promise<void> => new Promise(resolve => {
	if (ms <= 0 || stopping) {
		resolve()
		return
	}
	pendingTimer = setTimeout(() => {
		pendingTimer = null
		resolve()
	}, ms)
})

const jitter = (ms: number): number => ms * (0.8 + ((Date.now() % 400) / 1000))

const shuffle = <T>(list: T[]): T[] => {
	const out = [...list]
	for (let i = out.length - 1; i > 0; i--) {
		const j = (Date.now() + i * 7919) % (i + 1)
		;[out[i], out[j]] = [out[j], out[i]]
	}
	return out
}

// ---- pacing --------------------------------------------------------------

// AIMD: creep faster while requests succeed, back off hard and wait out the
// bucket on a 429. DB's 429 is a cumulative token bucket that clears in 15-30 s,
// so a fixed delay demonstrably cannot be tuned in advance.
const FLOOR_MS = 700
const CAP_MS = 8000
const COOLDOWN_MS = 25_000
let delay = 1200

// ---- the cycle -----------------------------------------------------------

interface CycleResult { requests: number; ok: number }

export const runCycle = async (
	scenarios: Scenarios, anchor: string, ids: Record<string, string>,
	insert: ReturnType<typeof makeInserter>, cycle: number,
): Promise<CycleResult> => {
	const today = new Date().toISOString().slice(0, 10)
	const journeys = journeysDueOnCycle(scenarios, anchor, today, cycle)
	if (!journeys.length) {
		console.error('no journeys due - every anchored travel date has passed. Restart with --reset.')
		return { requests: 0, ok: 0 }
	}
	const tasks = shuffle(journeys.flatMap(j => scenarios.profiles.map(p => ({ journey: j, profile: p }))))
	let ok = 0
	for (const { journey, profile } of tasks) {
		if (stopping) {
			break
		}
		ok += await sampleOne(scenarios, journey, profile, ids, insert) ? 1 : 0
		await sleep(jitter(delay))
	}
	const stamp = new Date().toISOString().slice(11, 19)
	console.log(`${stamp}  cycle ${cycle}: ${ok}/${tasks.length} requests ok, ${journeys.length} journeys, delay ${delay} ms`)
	return { requests: tasks.length, ok }
}

/** One request, its retry, and every series stored from it. Returns success. */
const sampleOne = async (
	scenarios: Scenarios, journey: Journey, profile: ProfileSpec,
	ids: Record<string, string>, insert: ReturnType<typeof makeInserter>,
): Promise<boolean> => {
	const now = new Date()
	const fromId = ids[journey.from]
	const toId = ids[journey.to]
	let result = await fetchDay(fromId, toId, journey.day, profile)

	if (result.status === '429') {
		delay = Math.min(CAP_MS, delay * 2)
		process.stderr.write(`  429 - cooldown ${COOLDOWN_MS / 1000} s, delay now ${delay} ms\n`)
		await sleep(COOLDOWN_MS)
		if (stopping) {
			return false
		}
		result = await fetchDay(fromId, toId, journey.day, profile)
	} else if (is2xx(result.status)) {
		delay = Math.max(FLOOR_MS, delay - 40)
	}

	const until = daysUntil(journey.day, now.toISOString().slice(0, 10))
	const base = {
		ts: now, origin: journey.from, dest: journey.to, travelDay: journey.day,
		horizon: journey.horizon, daysUntil: until,
	}

	if (!is2xx(result.status) || result.buckets === null) {
		// One error row per request, keyed to the profile's first series, so a gap
		// is visible without inventing rows for windows never computed.
		insert({
			...base, filter: profile.series[0].key, minPrice: null, ok: false,
			error: result.status, buckets: null, durSeconds: null, changes: null,
		})
		return false
	}

	let carriesBuckets = true
	for (const series of profile.series) {
		const hours = scenarios.windows[series.window] ?? null
		const best = cheapestBucket(result.buckets, hours)
		insert({
			...base, filter: series.key,
			minPrice: cheapest(result.buckets, hours), ok: true, error: null,
			// The six buckets are stored once per request, not once per series.
			buckets: carriesBuckets ? result.buckets : null,
			durSeconds: best?.dur ?? null, changes: best?.ch ?? null,
		})
		carriesBuckets = false
	}
	return true
}
