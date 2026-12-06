// Turns the collection into a publishable study: a Markdown page with the
// method and the caveats, plus the raw per-series JSON beside it.
//
// Written to the same discipline as docs/saving-study.md - the METHOD is the
// product and the figure is a by-product. Several framings are reported side by
// side rather than one headline, and the things that weaken the claim are in the
// document rather than left for a journalist to find. A number that cannot
// survive being checked is worth less than no number.
//
//   node scripts/volatility/report.ts [--out docs/volatility-study.md]

import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadScenarios, seriesList } from './config.ts'
import { allSamples, errorCounts, openDb, readAnchor, totals } from './db.ts'
import { byFilter, byHorizon, byPriceBand, headline, repricingByHour, seriesStats } from './analyze.ts'
import { coveredHours, de, pct, renderStudy } from './report-sections.ts'
import type { Study } from './report-sections.ts'

const argValue = (flag: string, fallback: string): string => {
	const i = process.argv.indexOf(flag)
	return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

// docs/ lives at the REPOSITORY root, not under app/, and this is normally run
// through an npm script whose cwd is app/ - so the default is resolved from this
// file rather than from wherever it happens to be invoked.
const REPO_DOCS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'docs')
const OUT = argValue('--out', join(REPO_DOCS, 'volatility-study.md'))
const JSON_OUT = OUT.replace(/\.md$/, '.json')

const main = (): void => {
	const scenarios = loadScenarios()
	const labels = new Map(seriesList(scenarios).map(s => [s.key, s.label]))
	const labelFor = (k: string): string => labels.get(k) ?? k

	const db = openDb()
	const samples = allSamples(db)
	const stats = seriesStats(samples)
	const t = totals(db)
	const anchor = readAnchor(db)
	const errors = errorCounts(db)
	db.close()

	if (!samples.length) {
		console.error('no samples yet - nothing to report')
		process.exit(1)
	}

	const h = headline(stats, samples)
	const spanH = coveredHours(t)
	const measuredOn = new Date().toISOString().slice(0, 10)
	const study: Study = {
		scenarios, labelFor, stats, samples, totals: t, anchor, errors,
		rawDataName: JSON_OUT.split('/').pop(), measuredOn,
		h, usable: stats.filter(s => s.n >= 5), spanH,
	}

	writeFileSync(OUT, renderStudy(study).join('\n'))
	writeFileSync(JSON_OUT, JSON.stringify({
		method: {
			measured: measuredOn, anchor, source: 'int.bahn.de angebote/tagesbestpreis',
			intervalMinutes: scenarios.intervalMinutes, hoursCovered: +spanH.toFixed(1),
			corridors: scenarios.corridors.length, horizons: scenarios.horizons.map(x => x.days),
			party: '1 Erwachsener, 2. Klasse, keine BahnCard',
			excluded: 'Teilpreise', requests: t.rows, failed: t.rows - t.ok, errors,
		},
		headline: h,
		byFilter: byFilter(stats), byHorizon: byHorizon(stats), byPriceBand: byPriceBand(stats),
		repricingByHour: repricingByHour(samples),
		series: stats,
	}, null, 1))

	console.log(`wrote ${OUT} and ${JSON_OUT}`)
	console.log(`  ${h.observations} observations, ${h.journeys} journeys, ${spanH.toFixed(1)} h`)
	console.log(`  watching worth ${de(h.meanWatcherAdvantage, ' EUR')}, ${pct(h.sharePercentMoved)} of series moved`)
}

main()
