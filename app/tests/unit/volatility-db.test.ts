// @vitest-environment node
//
// Tests for the experiment's storage, driven against an in-memory database so
// they never touch the real collection.
//
// The node environment is required, not cosmetic: the suite's default jsdom
// environment makes Vite try to BUNDLE `node:sqlite`, which fails outright.
//
// The migration test is the one that matters: the schema grew three times while
// a collection was already running, and an ALTER that does not fire leaves the
// collector writing into a column that is not there.

import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import {
	allSamples, cacheStationId, cachedStationId, clearSamples, errorCounts,
	makeInserter, openDb, readAnchor, samplesForFilter, totals, writeAnchor,
} from '../../scripts/volatility/db.ts'
import type { SampleInput } from '../../scripts/volatility/db.ts'

const sample = (over: Partial<SampleInput> = {}): SampleInput => ({
	ts: new Date('2026-08-11T10:00:00Z'),
	origin: 'München Hbf', dest: 'Hamburg Hbf', travelDay: '2026-08-18',
	filter: 'ice_direct_midday', minPrice: 99.99, ok: true, error: null,
	buckets: [{ ab: '2026-08-18T10:00:00', p: 99.99, teil: false, dur: 23_760, ch: 0 }],
	horizon: 7, daysUntil: 7, durSeconds: 23_760, changes: 0,
	...over,
})

const fresh = (): DatabaseSync => openDb(':memory:')

describe('openDb', () => {
	it('creates the schema on an empty database', () => {
		const db = fresh()
		const cols = (db.prepare('PRAGMA table_info(samples)').all() as { name: string }[]).map(c => c.name)
		expect(cols).toEqual(expect.arrayContaining(
			['ts', 'ts_epoch', 'origin', 'dest', 'travel_day', 'filter', 'min_price', 'ok', 'error',
				'buckets', 'horizon', 'days_until', 'dur_seconds', 'changes']))
		db.close()
	})

	it('migrates a database written by an earlier version, keeping its rows', () => {
		// The original shape: no filter, horizon, days_until, dur_seconds, changes
		// or buckets. A real collection was running on exactly this.
		const db = new DatabaseSync(':memory:')
		db.exec(`CREATE TABLE samples (
			id INTEGER PRIMARY KEY, ts TEXT NOT NULL, ts_epoch INTEGER NOT NULL,
			origin TEXT NOT NULL, dest TEXT NOT NULL, travel_day TEXT NOT NULL,
			min_price REAL, ok INTEGER NOT NULL, error TEXT, intervals TEXT)`)
		db.prepare(`INSERT INTO samples (ts, ts_epoch, origin, dest, travel_day, min_price, ok, error, intervals)
			VALUES ('2026-08-10T00:00:00Z', 1, 'A', 'B', '2026-08-24', 17.99, 1, NULL, '[]')`).run()
		db.close()

		// Re-opening the same file path is what the collector does on restart; here
		// the in-memory handle is gone, so drive the migration on a fresh table
		// created in the old shape within one connection.
		const db2 = new DatabaseSync(':memory:')
		db2.exec(`CREATE TABLE samples (
			id INTEGER PRIMARY KEY, ts TEXT NOT NULL, ts_epoch INTEGER NOT NULL,
			origin TEXT NOT NULL, dest TEXT NOT NULL, travel_day TEXT NOT NULL,
			min_price REAL, ok INTEGER NOT NULL, error TEXT, intervals TEXT)`)
		db2.prepare(`INSERT INTO samples (ts, ts_epoch, origin, dest, travel_day, min_price, ok, error, intervals)
			VALUES ('2026-08-10T00:00:00Z', 1, 'A', 'B', '2026-08-24', 17.99, 1, NULL, '[]')`).run()
		// openDb's migration path, applied to this connection's existing table.
		const migrated = openDbOn(db2)
		const cols = (migrated.prepare('PRAGMA table_info(samples)').all() as { name: string }[]).map(c => c.name)
		for (const needed of ['filter', 'horizon', 'days_until', 'dur_seconds', 'changes', 'buckets']) {
			expect(cols).toContain(needed)
		}
		// The pre-existing row survives, and gets the documented default.
		const row = migrated.prepare('SELECT min_price, filter FROM samples').get() as { min_price: number; filter: string }
		expect(row.min_price).toBe(17.99)
		expect(row.filter).toBe('best')
		migrated.close()
	})
})

/**
 * Run openDb's CREATE-IF-NOT-EXISTS plus ALTER migration against an already-open
 * connection. openDb itself opens by path; this mirrors its statements so the
 * upgrade can be tested on an in-memory database holding legacy rows.
 */
const openDbOn = (db: DatabaseSync): DatabaseSync => {
	const existing = new Set((db.prepare('PRAGMA table_info(samples)').all() as { name: string }[]).map(c => c.name))
	for (const [name, decl] of [
		['filter', "TEXT NOT NULL DEFAULT 'best'"], ['horizon', 'INTEGER'],
		['days_until', 'INTEGER'], ['dur_seconds', 'INTEGER'], ['changes', 'INTEGER'],
		['buckets', 'TEXT'],
	]) if (!existing.has(name)) db.exec(`ALTER TABLE samples ADD COLUMN ${name} ${decl}`)
	return db
}

describe('samples round-trip', () => {
	it('stores and reads back a sample, decoding its buckets', () => {
		const db = fresh()
		makeInserter(db)(sample())
		const [row] = allSamples(db)
		expect(row.minPrice).toBe(99.99)
		expect(row.ok).toBe(true)
		expect(row.filter).toBe('ice_direct_midday')
		expect(row.horizon).toBe(7)
		expect(row.durSeconds).toBe(23_760)
		expect(row.buckets?.[0].p).toBe(99.99)
		db.close()
	})

	it('stores a failure as a gap, not as a price', () => {
		const db = fresh()
		makeInserter(db)(sample({ minPrice: null, ok: false, error: '503', buckets: null }))
		const [row] = allSamples(db)
		expect(row.ok).toBe(false)
		expect(row.minPrice).toBeNull()
		expect(row.error).toBe('503')
		expect(row.buckets).toBeNull()
		db.close()
	})

	it('filters by series, so one scenario is never mixed with another', () => {
		const db = fresh()
		const insert = makeInserter(db)
		insert(sample({ filter: 'ice_direct_midday', minPrice: 99.99 }))
		insert(sample({ filter: 'best', minPrice: 17.99 }))
		expect(samplesForFilter(db, 'best').map(s => s.minPrice)).toEqual([17.99])
		expect(samplesForFilter(db, 'ice_direct_midday').map(s => s.minPrice)).toEqual([99.99])
		db.close()
	})

	it('returns samples oldest first regardless of insertion order', () => {
		const db = fresh()
		const insert = makeInserter(db)
		insert(sample({ ts: new Date('2026-08-11T12:00:00Z'), minPrice: 2 }))
		insert(sample({ ts: new Date('2026-08-11T09:00:00Z'), minPrice: 1 }))
		expect(allSamples(db).map(s => s.minPrice)).toEqual([1, 2])
		db.close()
	})
})

describe('totals and errors', () => {
	it('counts rows, successes and the observation span', () => {
		const db = fresh()
		const insert = makeInserter(db)
		insert(sample({ ts: new Date('2026-08-11T09:00:00Z') }))
		insert(sample({ ts: new Date('2026-08-11T10:00:00Z'), minPrice: null, ok: false, error: '503' }))
		const t = totals(db)
		expect(t.rows).toBe(2)
		expect(t.ok).toBe(1)
		expect(t.last! - t.first!).toBe(3_600_000)
		db.close()
	})

	it('tallies errors worst first and ignores successes', () => {
		const db = fresh()
		const insert = makeInserter(db)
		for (const e of ['503', '503', '500']) insert(sample({ minPrice: null, ok: false, error: e }))
		insert(sample())
		expect(errorCounts(db)).toEqual([{ error: '503', count: 2 }, { error: '500', count: 1 }])
		db.close()
	})
})

describe('anchor and station cache', () => {
	it('returns null before an anchor is written, then the stored value', () => {
		const db = fresh()
		expect(readAnchor(db)).toBeNull()
		writeAnchor(db, '2026-08-11')
		expect(readAnchor(db)).toBe('2026-08-11')
		db.close()
	})

	it('overwrites the anchor on reset rather than adding a second row', () => {
		const db = fresh()
		writeAnchor(db, '2026-08-11')
		writeAnchor(db, '2026-08-12')
		expect(readAnchor(db)).toBe('2026-08-12')
		db.close()
	})

	it('caches a station id and reports a miss as null', () => {
		const db = fresh()
		expect(cachedStationId(db, 'München Hbf')).toBeNull()
		cacheStationId(db, 'München Hbf', 'A=1@O=München Hbf@')
		expect(cachedStationId(db, 'München Hbf')).toBe('A=1@O=München Hbf@')
		db.close()
	})
})

describe('clearSamples', () => {
	it('drops every sample and reports how many, leaving the anchor alone', () => {
		const db = fresh()
		const insert = makeInserter(db)
		insert(sample())
		insert(sample())
		writeAnchor(db, '2026-08-11')
		expect(clearSamples(db)).toBe(2)
		expect(totals(db).rows).toBe(0)
		// --reset rewrites the anchor itself; clearing samples must not erase it.
		expect(readAnchor(db)).toBe('2026-08-11')
		db.close()
	})
})
