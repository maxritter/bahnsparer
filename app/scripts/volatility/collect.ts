// Price-volatility collector. A forever loop, meant to be started in its own
// terminal and left running for days.
//
// WHAT IT MEASURES. Each journey is priced under several scenarios a real
// traveller would accept, defined in scenarios.json. The first version of this
// experiment reported the unconstrained day minimum, which describes a journey
// nobody books: measured 2026-08-11, Muenchen -> Hamburg read 17,99 EUR that way,
// while the ICE a person actually takes - direct, leaving mid-day - cost
// 99,99 EUR at seven days' notice with a 141,99 EUR morning peak. The premium
// scenarios are also where the movement is: series averaging 50-80 EUR swung
// 9,75 EUR and repriced 1,3x per 16 h, against 1,62 EUR and 0,3x under 25 EUR.
//
// Booking horizons are anchored ONCE, on the first run, and stored in the
// database. Every later cycle re-prices the same absolute travel dates, so a
// change in a logged price is a real repricing rather than a different day
// sliding into view - and each journey's lead time shrinks as the run continues,
// which is the convergence the lead-time story needs.
//
// Design goals it is built to meet:
//   - Persistent for days: every request is wrapped, so no single failure kills
//     the run.
//   - Stops instantly on Ctrl-C: every wait is an awaited setTimeout, never a
//     blocking spin, so the event loop stays free and the signal handler runs at
//     once. (An earlier build slept with Atomics.wait, which froze the thread so
//     that Ctrl-C and even `kill` were ignored.)
//   - Restart-safe: append-only rows in WAL-mode SQLite. A restart mid-cycle
//     adds a partial cycle, never a duplicate or a corruption.
//   - Not blocked over a week: AIMD backoff, jitter, a shuffled task order, and
//     per-horizon sampling cadence so adding corridors does not raise the peak
//     request rate. Measured over 16 h at 216 requests per cycle: 18.248
//     samples, 99,2 % ok, zero 429s.
//
// Honest method: a stored price is the cheapest non-teilpreis fare under that
// scenario. A teilpreis does not cover the route, so including it would invent
// movement. A failed request is stored with ok = 0 and price null, never
// dropped; a gap is a gap.
//
//   node scripts/volatility/collect.ts            # run forever (Ctrl-C to stop)
//   node scripts/volatility/collect.ts --reset    # clear samples, re-anchor to today
//   node scripts/volatility/collect.ts --once     # one cycle, then exit
//   node scripts/volatility/collect.ts --dry-run  # print the plan, make no requests

import { fetchDay, resolveStation } from './api.ts'
import { budget, daysUntil, DB_PATH, journeysDueOnCycle, loadScenarios, travelDate } from './config.ts'
import {
	cacheStationId, cachedStationId, clearSamples, makeInserter, openDb, readAnchor, writeAnchor,
} from './db.ts'
import { cheapest, cheapestBucket, is2xx } from './parse.ts'
import type { Journey, ProfileSpec, Scenarios } from './types.ts'

const args = new Set(process.argv.slice(2))
const ONCE = args.has('--once')
const RESET = args.has('--reset')
const DRY_RUN = args.has('--dry-run')

// ---- interruptible timing ------------------------------------------------

let stopping = false
let pendingTimer: NodeJS.Timeout | null = null

const sleep = (ms: number): Promise<void> => new Promise(resolve => {
	if (ms <= 0 || stopping) { resolve(); return }
	pendingTimer = setTimeout(() => { pendingTimer = null; resolve() }, ms)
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

const runCycle = async (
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
		if (stopping) break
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
		if (stopping) return false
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

// ---- startup -------------------------------------------------------------

const main = async (): Promise<void> => {
	const scenarios = loadScenarios()
	const db = openDb()

	const shutdown = (): void => {
		if (stopping) return
		stopping = true
		if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null }
		try { db.close() } catch { /* already closed */ }
		console.log('\nstopped, DB closed cleanly.')
		process.exit(0)
	}
	process.on('SIGINT', shutdown)
	process.on('SIGTERM', shutdown)

	if (RESET) {
		const dropped = clearSamples(db)
		writeAnchor(db, new Date().toISOString().slice(0, 10))
		console.log(`--reset: dropped ${dropped} sample rows, re-anchored to today`)
	}
	let anchor = readAnchor(db)
	if (!anchor) {
		anchor = new Date().toISOString().slice(0, 10)
		writeAnchor(db, anchor)
	}

	const today = new Date().toISOString().slice(0, 10)
	const cost = budget(scenarios)
	const dates = scenarios.horizons.map(h => `+${h.days}d ${travelDate(anchor, h.days)}${h.everyNCycles > 1 ? ` (every ${h.everyNCycles} cycles)` : ''}`)
	console.log(`collector up. DB: ${DB_PATH}`)
	console.log(`anchor ${anchor}`)
	for (const d of dates) console.log(`  ${d}`)
	console.log(`${scenarios.corridors.length} corridors x ${scenarios.profiles.length} profiles`)
	console.log(`~${cost.average} requests per cycle (peak ${cost.peak}), every ${scenarios.intervalMinutes} min`)

	if (DRY_RUN) {
		for (let c = 0; c < 4; c++) {
			const due = journeysDueOnCycle(scenarios, anchor, today, c)
			console.log(`  cycle ${c}: ${due.length} journeys, ${due.length * scenarios.profiles.length} requests`)
		}
		db.close()
		return
	}

	console.log('Ctrl-C to stop.')
	const ids: Record<string, string> = {}
	for (const name of [...new Set(scenarios.corridors.flatMap(c => [c.from, c.to]))]) {
		if (stopping) break
		const cached = cachedStationId(db, name)
		if (cached) { ids[name] = cached; continue }
		ids[name] = await resolveStation(name)
		cacheStationId(db, name, ids[name])
		await sleep(400)
	}

	const insert = makeInserter(db)
	let cycle = 0
	while (!stopping) {
		const started = Date.now()
		try {
			await runCycle(scenarios, anchor, ids, insert, cycle)
		} catch (e) {
			console.error('cycle error (continuing):', (e as Error).message)
		}
		if (ONCE || stopping) break
		cycle++
		const wait = Math.max(0, scenarios.intervalMinutes * 60_000 - (Date.now() - started))
		console.log(`sleeping ${Math.round(wait / 1000)} s until cycle ${cycle}...`)
		await sleep(wait)
	}
	if (!stopping) db.close()
}

main().catch((e: Error) => { console.error('fatal:', e.message); process.exit(1) })
