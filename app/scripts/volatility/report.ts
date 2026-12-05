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
import {
	byFilter, byHorizon, byPriceBand, coversFullDay, headline, median, nightsObserved,
	observedHours, repricingByHour, seriesStats,
} from './analyze.ts'
import type { Aggregate, SeriesStats } from './analyze.ts'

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

const de = (n: number | null | undefined, unit = ''): string =>
	n === null || n === undefined ? '-' : `${n.toFixed(2).replace('.', ',')}${unit}`
const pct = (n: number | null | undefined): string =>
	n === null || n === undefined ? '-' : `${n.toFixed(1).replace('.', ',')} %`
const route = (s: { origin: string; dest: string }): string =>
	`${s.origin.replace(' Hbf', '')} - ${s.dest.replace(' Hbf', '')}`
const mean = (xs: number[]): number => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0

const aggregateTable = (title: string, firstCol: string, rows: Aggregate[], labelFor: (l: string) => string): string => {
	const usable = rows.filter(r => r.series > 0)
	if (!usable.length) return ''
	const lines = [
		`### ${title}`, '',
		`| ${firstCol} | Serien | Ø Preis | Ø Spanne | Ø Spanne % | Ø Änderungen | Beobachten bringt | bewegt sich |`,
		'| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
	]
	for (const r of usable) {
		lines.push(`| ${labelFor(r.label)} | ${r.series} | ${de(r.meanPrice, ' EUR')} | ${de(r.meanSwing, ' EUR')} | `
			+ `${pct(r.meanSwingPercent)} | ${de(r.meanChanges)} | ${de(r.meanWatcherAdvantage, ' EUR')} | ${pct(r.sharePercentMoved)} |`)
	}
	return lines.join('\n') + '\n'
}

const topTable = (title: string, rows: SeriesStats[], labelFor: (k: string) => string): string => {
	if (!rows.length) return ''
	const lines = [
		`### ${title}`, '',
		'| Strecke | Reisetag | Szenario | tiefster | höchster | Spanne | Änderungen |',
		'| --- | --- | --- | ---: | ---: | ---: | ---: |',
	]
	for (const s of rows) {
		lines.push(`| ${route(s)} | ${s.travelDay} | ${labelFor(s.filter)} | ${de(s.min, ' EUR')} | `
			+ `${de(s.max, ' EUR')} | **${de(s.swing, ' EUR')}** | ${s.changes} |`)
	}
	return lines.join('\n') + '\n'
}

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
	const usable = stats.filter(s => s.n >= 5)
	const moved = usable.filter(s => s.changes > 0)
	const swings = usable.map(s => s.swing ?? 0)
	const hours = repricingByHour(samples).filter(r => r.changes > 0)
	const seenHours = observedHours(samples)
	const fullDay = coversFullDay(samples)
	const nights = nightsObserved(samples)
	const nightObserved = [0, 1, 2, 3, 4, 5].every(h => seenHours.includes(h))
	const nightChanges = repricingByHour(samples)
		.filter(r => r.hour >= 0 && r.hour < 6).reduce((sum, r) => sum + r.changes, 0)
	const totalChanges = usable.reduce((sum, s) => sum + s.changes, 0)
	const spikes = usable.reduce((sum, s) => sum + s.spikes, 0)
	const spanH = t.first && t.last ? (t.last - t.first) / 3_600_000 : 0
	const measuredOn = new Date().toISOString().slice(0, 10)

	const doc: string[] = []
	doc.push('# Wie oft die Bahn ihre Preise ändert', '')
	doc.push(`Eigene Messung, Stand ${measuredOn}. Dieselbe Fahrt wurde alle `
		+ `${scenarios.intervalMinutes} Minuten neu abgefragt, ${spanH.toFixed(1)} Stunden lang.`, '')
	doc.push('```bash', 'npm run volatility:collect      # sammelt', 'npm run volatility:report       # erzeugt diese Datei', '```', '')
	doc.push(`Rohdaten: \`${JSON_OUT.split('/').pop()}\`, eine Zeile je Fahrt und Szenario.`, '')

	doc.push('## Die Zahlen', '')
	doc.push(`- **${h.observations.toLocaleString('de-DE')} Preisabfragen** über `
		+ `**${h.journeys} Fahrten** und ${seriesList(scenarios).length} Szenarien.`)
	if (h.meanWatcherAdvantage !== null) {
		doc.push(`- Wer **einmal** nachschaut, zahlt im Schnitt **${de(h.meanWatcherAdvantage, ' EUR')}** mehr `
			+ 'als wer den günstigsten beobachteten Moment erwischt.')
	}
	doc.push(`- **${pct(h.sharePercentMoved)}** der beobachteten Fahrten haben ihren Preis mindestens einmal geändert.`)
	if (swings.length) {
		doc.push(`- Mittlere Spanne je Fahrt: **${de(median(swings), ' EUR')}** (Median), `
			+ `größte gemessene Spanne **${de(Math.max(...swings), ' EUR')}**.`)
	}
	if (totalChanges > 0) {
		doc.push(`- **${totalChanges}** Preisänderungen insgesamt.`
			+ (nightObserved && nightChanges > 0
				? ` Davon **${nightChanges}** zwischen 0 und 6 Uhr - zu Zeiten, in denen niemand von Hand nachsieht.`
				: ''))
	}
	// The movers-only figure is the honest way to say what a moving fare does,
	// because averaging 8 % of movers with 92 % of flat series buries both.
	const movers = usable.filter(s => s.changes > 0)
	if (movers.length) {
		doc.push(`- Bei den **${movers.length} Fahrten, die sich bewegt haben**, lagen im Schnitt `
			+ `**${de(mean(movers.map(s => s.swing ?? 0)), ' EUR')}** zwischen Hoch und Tief.`)
	}
	doc.push('')

	if (h.mostVolatile) {
		const m = h.mostVolatile
		doc.push(`**Die größte Schwankung:** ${route(m)} am ${m.travelDay} (${labelFor(m.filter)}) `
			+ `bewegte sich zwischen ${de(m.min, ' EUR')} und ${de(m.max, ' EUR')} - `
			+ `${de(m.swing, ' EUR')} Unterschied für dieselbe Fahrt.`, '')
	}
	if (h.mostRepriced && h.mostRepriced.changes > 0) {
		const m = h.mostRepriced
		doc.push(`**Am häufigsten neu bepreist:** ${route(m)} am ${m.travelDay} (${labelFor(m.filter)}) `
			+ `mit ${m.changes} Änderungen in ${spanH.toFixed(1)} Stunden.`, '')
	}

	doc.push(aggregateTable('Nach Szenario', 'Szenario', byFilter(stats), labelFor))
	doc.push(aggregateTable('Nach Vorlaufzeit', 'Buchung', byHorizon(stats), l => l))
	doc.push(aggregateTable('Nach Preisklasse', 'Preisklasse', byPriceBand(stats), l => l))
	doc.push(topTable('Die zehn größten Schwankungen', usable.slice(0, 10), labelFor))

	if (hours.length) {
		doc.push('### Wann die Bahn die Preise ändert', '')
		if (!fullDay) {
			// Without this line the table reads as "DB reprices at midday" when it
			// only says "the collector ran at midday".
			doc.push(`⛔ **Noch nicht aussagekräftig.** Die Messung lief bisher nur zwischen `
				+ `${String(seenHours[0]).padStart(2, '0')} und ${String(seenHours[seenHours.length - 1]).padStart(2, '0')} Uhr `
				+ `(${seenHours.length} von 24 Stunden). Die Verteilung unten zeigt, wann GEMESSEN wurde, `
				+ 'nicht wann die Bahn bevorzugt ändert. Erst nach einem vollen Tag ist die Frage beantwortbar.', '')
		} else if (nights < 2) {
			// A batch seen once is an anecdote. Two nights make it a pattern.
			doc.push('⛔ **Bisher nur eine Nacht gemessen.** Alle 24 Stunden sind abgedeckt, aber jede '
				+ 'Uhrzeit bisher nur an einem Kalendertag. Eine Häufung zu einer bestimmten Stunde kann '
				+ 'damit ein einmaliger Vorgang sein und noch kein wiederkehrendes Muster. Ab der zweiten '
				+ 'Nacht ist die Frage beantwortbar.', '')
		} else {
			doc.push(`Gemessen über ${nights} Nächte.`, '')
		}
		doc.push('| Uhrzeit | Änderungen |', '| --- | ---: |')
		for (const r of hours) doc.push(`| ${String(r.hour).padStart(2, '0')}:00 | ${r.changes} |`)
		doc.push('')
	}

	doc.push('## ⛔ Was dazugehört, wenn die Zahlen zitiert werden', '')
	doc.push(`**Der Beobachtungszeitraum ist ${spanH.toFixed(1)} Stunden.** Eine Spanne beschreibt, was in dieser Zeit `
		+ 'passiert ist, nicht was ein einzelner Mensch spart. Wer den günstigsten Moment verpasst hat, kann ihn nicht nachbuchen.', '')
	const flat = usable.length - moved.length
	if (flat > 0) {
		doc.push(`**${flat} von ${usable.length} beobachteten Fahrten haben sich gar nicht bewegt.** `
			+ 'Eine Schlagzeile, die nur die Schwankungen nennt, ist nicht durch die Messung gedeckt.', '')
	}
	doc.push('**"Beobachten bringt X EUR" ist ein Mittelwert, keine Zusage.** Die Zahl vergleicht den mittleren Preis '
		+ 'über alle Messzeitpunkte mit dem tiefsten gemessenen Preis. Sie sagt, was ein einmaliger Blick im Mittel '
		+ 'kostet - nicht, dass jede Fahrt so viel günstiger wird.', '')
	doc.push('**Bahnsparer verkauft keine Tickets und verhandelt keine Preise.** Die App liest die Preise, '
		+ 'die die Bahn selbst stellt. Gebucht wird auf bahn.de.', '')
	if (spikes > 0) {
		doc.push(`**${spikes} Einzelmessungen wurden als Ausreißer gefiltert.** Ein Preis, der in genau einer `
			+ 'Messung auftaucht und sofort wieder verschwindet, war für niemanden buchbar - gemessen etwa '
			+ 'Frankfurt - Berlin: 47,99 EUR über fünf Messungen, einmal 6,99 EUR, danach wieder 47,99 EUR. '
			+ 'Solche Punkte erzeugen sonst die größten Schlagzeilen und halten keiner Nachprüfung stand. '
			+ 'Die Rohwerte stehen weiterhin als `rawMin` und `rawMax` in den Rohdaten.', '')
	}
	doc.push('**Der günstigste Preis eines Tages ist nicht der Preis, den jemand zahlt.** Er gehört fast immer zur '
		+ 'Abfahrt vor 7 Uhr oder zu einer Verbindung mit mehreren Umstiegen. Deshalb wird jede Fahrt zusätzlich in '
		+ 'Szenarien gemessen, die eine reale Person auch buchen würde - direkt, ICE, mittags.', '')

	doc.push('## Methode', '')
	doc.push('- **Quelle:** `int.bahn.de`, Endpunkt `angebote/tagesbestpreis` - dieselbe Preisauskunft, die bahn.de benutzt.')
	doc.push(`- **Stichprobe:** ${scenarios.corridors.length} Strecken, `
		+ `${scenarios.horizons.map(x => `+${x.days}`).join('/')} Tage Vorlauf. Die Liste stand **vor** der Messung fest.`)
	doc.push(`- **Reisetage sind absolut**, verankert am ${anchor ?? 'Startdatum'}: jede Abfrage bepreist dieselben `
		+ 'Fahrten neu. Eine Preisänderung ist damit eine echte Änderung und kein anderer Tag.')
	doc.push(`- **Takt:** alle ${scenarios.intervalMinutes} Minuten je Fahrt und Szenario.`)
	doc.push('- **Reisende:** eine erwachsene Person, 2. Klasse, ohne BahnCard.')
	doc.push('- **Ausgeschlossen:** Teilpreise. Ein `teilpreis` deckt die Strecke nicht ab, und ihn gegen einen '
		+ 'durchgehenden Preis zu rechnen erfindet eine Ersparnis.')
	doc.push(`- **Fehlversuche zählen als Lücke, nicht als "keine Änderung":** `
		+ `${t.rows - t.ok} von ${t.rows} Abfragen (${((t.rows - t.ok) / t.rows * 100).toFixed(1)} %)`
		+ (errors.length ? ` - ${errors.map(e => `${e.error}: ${e.count}`).join(', ')}.` : '.'))
	doc.push('- **Auswertung:** nur Serien mit mindestens 5 Messpunkten.', '')

	writeFileSync(OUT, doc.join('\n'))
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
