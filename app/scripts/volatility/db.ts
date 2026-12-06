// Storage for the experiment. SQLite in WAL mode, which is what makes the run
// crash-safe (a hard kill loses at most the row in flight) and lets the
// dashboard read while the collector writes.
//
// Everything is append-only: a sample is a fresh timestamped row, so a restart
// mid-cycle adds a partial cycle and can never duplicate or corrupt earlier
// data.

import { mkdirSync, existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { DATA_DIR, DB_PATH } from './config.ts'
import type { Bucket, Sample } from './types.ts'

export interface SampleInput {
	ts: Date
	origin: string
	dest: string
	travelDay: string
	filter: string
	minPrice: number | null
	ok: boolean
	error: string | null
	/** Stored on one series per request only, so six buckets are kept once. */
	buckets: Bucket[] | null
	horizon: number | null
	daysUntil: number | null
	durSeconds: number | null
	changes: number | null
}

const COLUMNS: [string, string][] = [
	['filter', "TEXT NOT NULL DEFAULT 'best'"],
	['horizon', 'INTEGER'],
	['days_until', 'INTEGER'],
	['dur_seconds', 'INTEGER'],
	['changes', 'INTEGER'],
]

const INSERT_SQL = `INSERT INTO samples
	(ts, ts_epoch, origin, dest, travel_day, filter, min_price, ok, error, buckets, horizon, days_until, dur_seconds, changes)
	VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`

/** Open (or create) the database and bring its schema up to date. */
export const openDb = (path: string = DB_PATH): DatabaseSync => {
	if (path !== ':memory:' && !existsSync(DATA_DIR)) {
		mkdirSync(DATA_DIR, { recursive: true })
	}
	const db = new DatabaseSync(path)
	if (path !== ':memory:') {
		db.exec('PRAGMA journal_mode = WAL')
	}
	db.exec('PRAGMA synchronous = NORMAL')
	db.exec(`CREATE TABLE IF NOT EXISTS samples (
		id INTEGER PRIMARY KEY,
		ts TEXT NOT NULL, ts_epoch INTEGER NOT NULL,
		origin TEXT NOT NULL, dest TEXT NOT NULL, travel_day TEXT NOT NULL,
		filter TEXT NOT NULL DEFAULT 'best',
		min_price REAL, ok INTEGER NOT NULL, error TEXT, buckets TEXT,
		horizon INTEGER, days_until INTEGER, dur_seconds INTEGER, changes INTEGER
	)`)
	// Bring a database created by an earlier version up to the current shape.
	const existing = new Set((db.prepare('PRAGMA table_info(samples)').all() as { name: string }[]).map(c => c.name))
	for (const [name, decl] of COLUMNS) {
		if (!existing.has(name)) {
			db.exec(`ALTER TABLE samples ADD COLUMN ${name} ${decl}`)
		}
	}
	// The old column was called `intervals`; keep both readable rather than
	// rewriting history, and write to `buckets` from now on.
	if (!existing.has('buckets')) {
		db.exec('ALTER TABLE samples ADD COLUMN buckets TEXT')
	}
	db.exec('CREATE INDEX IF NOT EXISTS idx_journey_filter_ts ON samples (origin, dest, travel_day, filter, ts_epoch)')
	db.exec('CREATE INDEX IF NOT EXISTS idx_ts ON samples (ts_epoch)')
	db.exec('CREATE TABLE IF NOT EXISTS stations (name TEXT PRIMARY KEY, id TEXT NOT NULL)')
	db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
	return db
}

/** An appender bound to one database. */
export const makeInserter = (db: DatabaseSync): ((s: SampleInput) => void) => {
	const stmt = db.prepare(INSERT_SQL)
	return (s: SampleInput): void => {
		stmt.run(s.ts.toISOString(), s.ts.getTime(), s.origin, s.dest, s.travelDay, s.filter,
			s.minPrice, s.ok ? 1 : 0, s.error, s.buckets ? JSON.stringify(s.buckets) : null,
			s.horizon, s.daysUntil, s.durSeconds, s.changes)
	}
}

/**
 * The anchor every travel date is derived from: written once on the first run
 * and reused forever, so a restart never shifts the journeys being tracked.
 */
export const readAnchor = (db: DatabaseSync): string | null => {
	const row = db.prepare("SELECT value FROM meta WHERE key = 'anchor'").get() as { value?: string } | undefined
	return row?.value ?? null
}

export const writeAnchor = (db: DatabaseSync, anchorIso: string): void => {
	db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('anchor', ?)").run(anchorIso)
}

/** Drop every sample. Used by --reset to start a fresh collection. */
export const clearSamples = (db: DatabaseSync): number => {
	const before = (db.prepare('SELECT COUNT(*) c FROM samples').get() as { c: number }).c
	db.prepare('DELETE FROM samples').run()
	return before
}

export const cachedStationId = (db: DatabaseSync, name: string): string | null => {
	const row = db.prepare('SELECT id FROM stations WHERE name = ?').get(name) as { id?: string } | undefined
	return row?.id ?? null
}

export const cacheStationId = (db: DatabaseSync, name: string, id: string): void => {
	db.prepare('INSERT OR REPLACE INTO stations (name, id) VALUES (?, ?)').run(name, id)
}

interface RawRow {
	ts: string; ts_epoch: number; origin: string; dest: string; travel_day: string
	filter: string; min_price: number | null; ok: number; error: string | null
	buckets: string | null; horizon: number | null; days_until: number | null
	dur_seconds: number | null; changes: number | null
}

const toSample = (r: RawRow): Sample => ({
	ts: r.ts, tsEpoch: r.ts_epoch, origin: r.origin, dest: r.dest, travelDay: r.travel_day,
	filter: r.filter, minPrice: r.min_price, ok: r.ok === 1, error: r.error,
	buckets: r.buckets ? JSON.parse(r.buckets) as Bucket[] : null,
	horizon: r.horizon, daysUntil: r.days_until, durSeconds: r.dur_seconds, changes: r.changes,
})

const SELECT_COLUMNS = `ts, ts_epoch, origin, dest, travel_day, filter, min_price, ok, error,
	buckets, horizon, days_until, dur_seconds, changes`

/** Every sample for one series, oldest first. */
export const samplesForFilter = (db: DatabaseSync, filter: string): Sample[] =>
	(db.prepare(`SELECT ${SELECT_COLUMNS} FROM samples WHERE filter = ? ORDER BY ts_epoch ASC`)
		.all(filter) as unknown as RawRow[]).map(toSample)

/** Every sample, oldest first. Used by the analysis. */
export const allSamples = (db: DatabaseSync): Sample[] =>
	(db.prepare(`SELECT ${SELECT_COLUMNS} FROM samples ORDER BY ts_epoch ASC`)
		.all() as unknown as RawRow[]).map(toSample)

export interface Totals { rows: number; ok: number; first: number | null; last: number | null }

export const totals = (db: DatabaseSync): Totals => {
	const r = db.prepare('SELECT COUNT(*) rows, SUM(ok) ok, MIN(ts_epoch) first, MAX(ts_epoch) last FROM samples')
		.get() as { rows: number; ok: number | null; first: number | null; last: number | null }
	return { rows: r.rows, ok: r.ok ?? 0, first: r.first, last: r.last }
}

/** Error tallies, worst first, for spotting a run going wrong. */
export const errorCounts = (db: DatabaseSync): { error: string; count: number }[] =>
	db.prepare('SELECT error, COUNT(*) count FROM samples WHERE ok = 0 GROUP BY error ORDER BY count DESC')
		.all() as { error: string; count: number }[]
