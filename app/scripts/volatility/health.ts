// Health check and backup for a running collection.
//
// This exists because a collection silently died once already: the process was
// still alive, `ps` showed it running, and it had not written a row for two
// hours. A week-long run that stops on day two and is noticed on day seven costs
// the whole story, so "is it alive" has to be one command, not a SQL session.
//
//   node scripts/volatility/health.ts            # status, exit 1 if unhealthy
//   node scripts/volatility/health.ts --backup   # also snapshot the database
//
// Exit code 1 when the last write is older than STALE_FACTOR cycles, so this can
// be dropped into a cron or a `watch` without reading the output.

import { copyFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR, DB_PATH, loadScenarios, seriesList } from './config.ts'
import { allSamples, errorCounts, openDb, totals } from './db.ts'
import { headline, seriesStats } from './analyze.ts'
import type { Scenarios } from './types.ts'

/** A run is stale once it has missed this many cycles. */
const STALE_FACTOR = 2.5

type Db = ReturnType<typeof openDb>

const args = new Set(process.argv.slice(2))
const eur = (n: number | null): string => n === null ? '-' : `${n.toFixed(2)} EUR`

/** Prints the liveness lines and returns whether the last write is recent enough. */
const reportLiveness = (t: ReturnType<typeof totals>, scenarios: Scenarios): boolean => {
	const ageMin = (Date.now() - (t.last as number)) / 60_000
	const spanH = ((t.last as number) - (t.first as number)) / 3_600_000
	const staleAfter = scenarios.intervalMinutes * STALE_FACTOR
	const healthy = ageMin <= staleAfter

	console.log(`${healthy ? 'HEALTHY' : 'STALE'}  last write ${ageMin.toFixed(1)} min ago (stale after ${staleAfter} min)`)
	console.log(`  ${t.rows} rows, ${t.ok} ok (${(t.ok / t.rows * 100).toFixed(1)} %), ${spanH.toFixed(1)} h collected`)
	return healthy
}

const reportErrors = (db: Db): void => {
	const errors = errorCounts(db)
	const summary = errors.length ? errors.map(e => `${e.error}:${e.count}`).join('  ') : 'none'
	console.log(`  errors: ${summary}`)
	// A 429 is the one error that means "slow down"; everything else is transient.
	const rateLimited = errors.find(e => e.error === '429')
	if (rateLimited) {
		console.log(`  WARNING: ${rateLimited.count} rate-limit responses - consider raising the interval`)
	}
}

const reportFindings = (db: Db, scenarios: Scenarios): void => {
	const samples = allSamples(db)
	const stats = seriesStats(samples)
	const h = headline(stats, samples)
	console.log(`  ${h.journeys} journeys, ${seriesList(scenarios).length} scenarios each`)
	if (h.meanWatcherAdvantage !== null) {
		console.log(`  watching is worth ${eur(h.meanWatcherAdvantage)} on average; ${h.sharePercentMoved} % of series have moved`)
	}
	if (h.mostVolatile) {
		const m = h.mostVolatile
		console.log(`  biggest swing so far: ${m.origin} -> ${m.dest} ${m.travelDay} [${m.filter}] ${eur(m.min)} .. ${eur(m.max)}`)
	}
}

const backup = (db: Db): void => {
	const dir = join(DATA_DIR, 'backups')
	if (!existsSync(dir)) {
		mkdirSync(dir, { recursive: true })
	}
	// VACUUM INTO writes a consistent snapshot even while the collector is
	// mid-write; copying the file by hand can catch a torn WAL.
	const stamp = new Date().toISOString().slice(0, 16).replaceAll(/[:T]/g, '-')
	const target = join(dir, `prices-${stamp}.db`)
	try {
		db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`)
		console.log(`  backup written: ${target}`)
	} catch (e) {
		// VACUUM INTO refuses an existing file; fall back to a plain copy.
		copyFileSync(DB_PATH, target)
		console.log(`  backup copied: ${target} (${(e as Error).message})`)
	}
}

const main = (): void => {
	const scenarios = loadScenarios()
	const db = openDb()
	const t = totals(db)

	if (t.rows === 0) {
		console.log('no samples yet - the collector has not written anything.')
		db.close()
		process.exit(1)
	}

	const healthy = reportLiveness(t, scenarios)
	reportErrors(db)
	reportFindings(db, scenarios)

	if (args.has('--backup')) {
		backup(db)
	}

	db.close()
	if (!healthy) {
		process.exit(1)
	}
}

main()
