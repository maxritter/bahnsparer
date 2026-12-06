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

import { resolveStation } from './api.ts'
import { isStopping, runCycle, sleep, stopTiming } from './collect-cycle.ts'
import { budget, DB_PATH, journeysDueOnCycle, loadScenarios, travelDate } from './config.ts'
import {
	cacheStationId, cachedStationId, clearSamples, makeInserter, openDb, readAnchor, writeAnchor,
} from './db.ts'
import type { Scenarios } from './types.ts'

const args = new Set(process.argv.slice(2))
const ONCE = args.has('--once')
const RESET = args.has('--reset')
const DRY_RUN = args.has('--dry-run')

// ---- startup -------------------------------------------------------------

type Db = ReturnType<typeof openDb>

const isoToday = (): string => new Date().toISOString().slice(0, 10)

const installShutdown = (db: Db): void => {
	const shutdown = (): void => {
		if (isStopping()) {
			return
		}
		stopTiming()
		try {
			db.close()
		} catch {
			/* already closed */
		}
		console.log('\nstopped, DB closed cleanly.')
		process.exit(0)
	}
	process.on('SIGINT', shutdown)
	process.on('SIGTERM', shutdown)
}

/** The stored anchor date, set to today on first run or after --reset. */
const ensureAnchor = (db: Db): string => {
	if (RESET) {
		const dropped = clearSamples(db)
		writeAnchor(db, isoToday())
		console.log(`--reset: dropped ${dropped} sample rows, re-anchored to today`)
	}
	const stored = readAnchor(db)
	if (stored) {
		return stored
	}
	const anchor = isoToday()
	writeAnchor(db, anchor)
	return anchor
}

const cadenceNote = (everyNCycles: number): string =>
	everyNCycles > 1 ? ` (every ${everyNCycles} cycles)` : ''

const printPlan = (scenarios: Scenarios, anchor: string): void => {
	const cost = budget(scenarios)
	console.log(`collector up. DB: ${DB_PATH}`)
	console.log(`anchor ${anchor}`)
	for (const h of scenarios.horizons) {
		console.log(`  +${h.days}d ${travelDate(anchor, h.days)}${cadenceNote(h.everyNCycles)}`)
	}
	console.log(`${scenarios.corridors.length} corridors x ${scenarios.profiles.length} profiles`)
	console.log(`~${cost.average} requests per cycle (peak ${cost.peak}), every ${scenarios.intervalMinutes} min`)
}

const printDryRun = (scenarios: Scenarios, anchor: string, today: string): void => {
	for (let c = 0; c < 4; c++) {
		const due = journeysDueOnCycle(scenarios, anchor, today, c)
		console.log(`  cycle ${c}: ${due.length} journeys, ${due.length * scenarios.profiles.length} requests`)
	}
}

const resolveStationIds = async (db: Db, scenarios: Scenarios): Promise<Record<string, string>> => {
	const ids: Record<string, string> = {}
	for (const name of new Set(scenarios.corridors.flatMap(c => [c.from, c.to]))) {
		if (isStopping()) {
			break
		}
		const cached = cachedStationId(db, name)
		if (cached) {
			ids[name] = cached
			continue
		}
		ids[name] = await resolveStation(name)
		cacheStationId(db, name, ids[name])
		await sleep(400)
	}
	return ids
}

const runForever = async (db: Db, scenarios: Scenarios, anchor: string, ids: Record<string, string>): Promise<void> => {
	const insert = makeInserter(db)
	let cycle = 0
	while (!isStopping()) {
		const started = Date.now()
		try {
			await runCycle(scenarios, anchor, ids, insert, cycle)
		} catch (e) {
			console.error('cycle error (continuing):', (e as Error).message)
		}
		if (ONCE || isStopping()) {
			break
		}
		cycle++
		const wait = Math.max(0, scenarios.intervalMinutes * 60_000 - (Date.now() - started))
		console.log(`sleeping ${Math.round(wait / 1000)} s until cycle ${cycle}...`)
		await sleep(wait)
	}
}

const main = async (): Promise<void> => {
	const scenarios = loadScenarios()
	const db = openDb()
	installShutdown(db)

	const anchor = ensureAnchor(db)
	const today = isoToday()
	printPlan(scenarios, anchor)

	if (DRY_RUN) {
		printDryRun(scenarios, anchor, today)
		db.close()
		return
	}

	console.log('Ctrl-C to stop.')
	const ids = await resolveStationIds(db, scenarios)
	await runForever(db, scenarios, anchor, ids)
	if (!isStopping()) {
		db.close()
	}
}

try {
	await main()
} catch (e) {
	console.error('fatal:', (e as Error).message)
	process.exit(1)
}
