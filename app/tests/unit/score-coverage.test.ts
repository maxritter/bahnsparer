import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createDbApi } from '../../src/lib/db-api.js'
import { createDelayTable, type RawDelayTable } from '../../src/lib/delay-table.js'
import { createScoreModel, scoreConnection, type RawScoreModel } from '../../src/lib/score.js'
import { defaultFareOptions, type Connection, type Transport } from '../../src/lib/types.js'
import delaysRaw from '../../src/data/delays.json'
import modelRaw from '../../src/data/score-model.json'

/**
 * How many connections on real routes the Zuverlaessigkeits-Score can rate.
 *
 * Rules Criterion 4 of `docs/builds/2026-08-12-verbindungs-score.md`.
 *
 * WHY THIS IS NOT A RESTATEMENT OF THE TABLE'S ROW COUNTS
 * -------------------------------------------------------
 * "The table covers 5,425 stations" is a different claim. A journey is
 * unscoreable if ANY of its legs is missing, so coverage over itineraries is a
 * PRODUCT of per-leg coverage: legs at 95 % each land a four-leg journey at
 * 74 %. Only real itineraries measure the thing the traveller meets.
 *
 * It is also the half of the misfire that nothing else catches. The cheapest
 * way to satisfy "never score what we cannot measure" is to declare everything
 * regional unmeasurable - and then the well-measured ICE through the
 * well-measured hub is the only journey the app can ever recommend. That
 * failure is invisible in a unit test of the lookup and invisible in the row
 * counts. It shows up here, as this number falling.
 *
 * A test rather than a standalone script for two reasons: `src/lib` modules
 * import each other with `.js` specifiers that Node's native type stripping
 * cannot resolve, and a criterion enforced by `npm run check` cannot quietly
 * stop being true between releases.
 *
 * Fixtures are real `tagesbestpreis` responses captured 2026-08-12 for
 * 2026-09-02. Committed rather than fetched, because DB answers node's TLS
 * fingerprint with 403 OPS_BLOCKED (`bahnsparer-db-api.md`) - a live version of
 * this could not run at all.
 */

const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'coverage')
const MIN_COVERAGE_PERCENT = 80
const MIN_REGIONAL_ROUTES = 2

const LONG_DISTANCE = new Set(['ICE', 'IC', 'EC', 'ECE', 'RJ', 'RJX', 'NJ', 'EN', 'FLX', 'TGV'])

const fixtureTransport = (body: string): Transport => async () => ({ status: 200, body })

const isRegional = (connection: Connection): boolean =>
	connection.legs.some(leg =>
		leg.product !== 'WALK' && leg.category !== null && !LONG_DISTANCE.has(leg.category))

describe('what the score can actually rate, on real routes', () => {
	it('scores at least 80 % of connections, over at least two regional routes', async () => {
		const table = createDelayTable(delaysRaw as unknown as RawDelayTable)
		const model = createScoreModel(modelRaw as unknown as RawScoreModel)

		const rows: string[] = []
		let scored = 0
		let total = 0
		let regionalRoutes = 0
		const missing = new Map<string, number>()

		const files = readdirSync(FIXTURES).filter(name => name.endsWith('.json')).sort()
		expect(files.length).toBeGreaterThanOrEqual(5)

		for (const file of files) {
			const api = createDbApi({
				transport: fixtureTransport(readFileSync(join(FIXTURES, file), 'utf8')),
			})
			const day = await api.bestPriceForDay('from', 'to', '2026-09-02', defaultFareOptions())
			const connections = day.intervals.flatMap(interval => interval.connections)
			let routeScored = 0
			let routeRegional = 0
			for (const connection of connections) {
				const result = scoreConnection(connection, table, model)
				if (result.reliability !== null) routeScored++
				for (const name of result.uncovered) missing.set(name, (missing.get(name) ?? 0) + 1)
				if (isRegional(connection)) routeRegional++
			}

			if (routeRegional > 0) regionalRoutes++
			scored += routeScored
			total += connections.length
			const share = connections.length ? (100 * routeScored) / connections.length : 0
			rows.push(`${file.replace('.json', '').padEnd(22)} ${String(connections.length).padStart(4)} Verb.`
				+ ` ${String(routeScored).padStart(4)} bewertet ${share.toFixed(1).padStart(6)} %`
				+ `  regional: ${routeRegional > 0 ? routeRegional : 'nein'}`)
		}

		const coverage = total ? (100 * scored) / total : 0
		const top = [...missing].sort((a, b) => b[1] - a[1]).slice(0, 6)
		console.log(['', ...rows,
			`\n${scored} von ${total} Verbindungen bewertet: ${coverage.toFixed(1)} %`,
			`Routen mit Regionalbein: ${regionalRoutes}`,
			top.length ? `Haeufigste fehlende Zuege: ${top.map(([l, n]) => `${l} (${n}x)`).join(', ')}` : '',
		].join('\n'))

		expect(total).toBeGreaterThan(0)
		expect(regionalRoutes).toBeGreaterThanOrEqual(MIN_REGIONAL_ROUTES)
		expect(coverage).toBeGreaterThanOrEqual(MIN_COVERAGE_PERCENT)
	})
})
