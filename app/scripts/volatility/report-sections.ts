// The Markdown sections of the volatility study, one function per section, so
// report.ts only gathers the data and writes the files.

import {
	byFilter, byHorizon, byPriceBand, coversFullDay, median, nightsObserved,
	observedHours, repricingByHour,
} from './analyze.ts'
import type { Aggregate, Headline, SeriesStats } from './analyze.ts'
import { seriesList } from './config.ts'
import type { Totals } from './db.ts'
import type { Sample, Scenarios } from './types.ts'

/** Everything the study is rendered from. */
export interface Study {
	scenarios: Scenarios
	labelFor: (k: string) => string
	stats: SeriesStats[]
	samples: Sample[]
	totals: Totals
	anchor: string | null
	errors: { error: string; count: number }[]
	/** File name of the raw per-series JSON written beside the page. */
	rawDataName: string | undefined
	measuredOn: string
	h: Headline
	/** Series with enough observations to be reported. */
	usable: SeriesStats[]
	/** Hours between the first and the last sample. */
	spanH: number
}

export const de = (n: number | null | undefined, unit = ''): string =>
	n === null || n === undefined ? '-' : `${n.toFixed(2).replace('.', ',')}${unit}`
export const pct = (n: number | null | undefined): string =>
	n === null || n === undefined ? '-' : `${n.toFixed(1).replace('.', ',')} %`
const route = (s: { origin: string; dest: string }): string =>
	`${s.origin.replace(' Hbf', '')} - ${s.dest.replace(' Hbf', '')}`
const mean = (xs: number[]): number => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0
const twoDigits = (n: number | undefined): string => String(n).padStart(2, '0')

/** The lines, built only when the condition holds; otherwise nothing. */
const when = (condition: boolean, lines: () => string[]): string[] => (condition ? lines() : [])

export const coveredHours = (t: Totals): number => t.first && t.last ? (t.last - t.first) / 3_600_000 : 0

const aggregateTable = (title: string, firstCol: string, rows: Aggregate[], labelFor: (l: string) => string): string => {
	const usable = rows.filter(r => r.series > 0)
	if (!usable.length) {
		return ''
	}
	const lines = [
		`### ${title}`, '',
		`| ${firstCol} | Serien | Ø Preis | Ø Spanne | Ø Spanne % | Ø Änderungen | Beobachten bringt | bewegt sich |`,
		'| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
		...usable.map(r => `| ${labelFor(r.label)} | ${r.series} | ${de(r.meanPrice, ' EUR')} | ${de(r.meanSwing, ' EUR')} | `
			+ `${pct(r.meanSwingPercent)} | ${de(r.meanChanges)} | ${de(r.meanWatcherAdvantage, ' EUR')} | ${pct(r.sharePercentMoved)} |`),
	]
	return lines.join('\n') + '\n'
}

const topTable = (title: string, rows: SeriesStats[], labelFor: (k: string) => string): string => {
	if (!rows.length) {
		return ''
	}
	const lines = [
		`### ${title}`, '',
		'| Strecke | Reisetag | Szenario | tiefster | höchster | Spanne | Änderungen |',
		'| --- | --- | --- | ---: | ---: | ---: | ---: |',
		...rows.map(s => `| ${route(s)} | ${s.travelDay} | ${labelFor(s.filter)} | ${de(s.min, ' EUR')} | `
			+ `${de(s.max, ' EUR')} | **${de(s.swing, ' EUR')}** | ${s.changes} |`),
	]
	return lines.join('\n') + '\n'
}

const introSection = ({ measuredOn, scenarios, spanH, rawDataName }: Study): string[] => [
	'# Wie oft die Bahn ihre Preise ändert', '',
	`Eigene Messung, Stand ${measuredOn}. Dieselbe Fahrt wurde alle `
		+ `${scenarios.intervalMinutes} Minuten neu abgefragt, ${spanH.toFixed(1)} Stunden lang.`, '',
	'```bash', 'npm run volatility:collect      # sammelt', 'npm run volatility:report       # erzeugt diese Datei', '```', '',
	`Rohdaten: \`${rawDataName}\`, eine Zeile je Fahrt und Szenario.`, '',
]

const nightRepricingNote = (samples: Sample[]): string => {
	const seenHours = observedHours(samples)
	const nightObserved = [0, 1, 2, 3, 4, 5].every(hour => seenHours.includes(hour))
	const nightChanges = repricingByHour(samples)
		.filter(r => r.hour >= 0 && r.hour < 6).reduce((sum, r) => sum + r.changes, 0)
	return nightObserved && nightChanges > 0
		? ` Davon **${nightChanges}** zwischen 0 und 6 Uhr - zu Zeiten, in denen niemand von Hand nachsieht.`
		: ''
}

const numbersSection = ({ h, usable, scenarios, samples }: Study): string[] => {
	const swings = usable.map(s => s.swing ?? 0)
	const totalChanges = usable.reduce((sum, s) => sum + s.changes, 0)
	// The movers-only figure is the honest way to say what a moving fare does,
	// because averaging 8 % of movers with 92 % of flat series buries both.
	const movers = usable.filter(s => s.changes > 0)
	return [
		'## Die Zahlen', '',
		`- **${h.observations.toLocaleString('de-DE')} Preisabfragen** über `
			+ `**${h.journeys} Fahrten** und ${seriesList(scenarios).length} Szenarien.`,
		...when(h.meanWatcherAdvantage !== null, () => [
			`- Wer **einmal** nachschaut, zahlt im Schnitt **${de(h.meanWatcherAdvantage, ' EUR')}** mehr `
				+ 'als wer den günstigsten beobachteten Moment erwischt.',
		]),
		`- **${pct(h.sharePercentMoved)}** der beobachteten Fahrten haben ihren Preis mindestens einmal geändert.`,
		...when(swings.length > 0, () => [
			`- Mittlere Spanne je Fahrt: **${de(median(swings), ' EUR')}** (Median), `
				+ `größte gemessene Spanne **${de(Math.max(...swings), ' EUR')}**.`,
		]),
		...when(totalChanges > 0, () => [
			`- **${totalChanges}** Preisänderungen insgesamt.` + nightRepricingNote(samples),
		]),
		...when(movers.length > 0, () => [
			`- Bei den **${movers.length} Fahrten, die sich bewegt haben**, lagen im Schnitt `
				+ `**${de(mean(movers.map(s => s.swing ?? 0)), ' EUR')}** zwischen Hoch und Tief.`,
		]),
		'',
	]
}

const mostVolatileLines = (m: SeriesStats | null, labelFor: (k: string) => string): string[] => {
	if (!m) {
		return []
	}
	return [
		`**Die größte Schwankung:** ${route(m)} am ${m.travelDay} (${labelFor(m.filter)}) `
			+ `bewegte sich zwischen ${de(m.min, ' EUR')} und ${de(m.max, ' EUR')} - `
			+ `${de(m.swing, ' EUR')} Unterschied für dieselbe Fahrt.`, '',
	]
}

const mostRepricedLines = (m: SeriesStats | null, labelFor: (k: string) => string, spanH: number): string[] => {
	if (!m || m.changes <= 0) {
		return []
	}
	return [
		`**Am häufigsten neu bepreist:** ${route(m)} am ${m.travelDay} (${labelFor(m.filter)}) `
			+ `mit ${m.changes} Änderungen in ${spanH.toFixed(1)} Stunden.`, '',
	]
}

const tablesSection = ({ stats, usable, labelFor }: Study): string[] => [
	aggregateTable('Nach Szenario', 'Szenario', byFilter(stats), labelFor),
	aggregateTable('Nach Vorlaufzeit', 'Buchung', byHorizon(stats), l => l),
	aggregateTable('Nach Preisklasse', 'Preisklasse', byPriceBand(stats), l => l),
	topTable('Die zehn größten Schwankungen', usable.slice(0, 10), labelFor),
]

const hoursCaveat = (samples: Sample[]): string[] => {
	if (!coversFullDay(samples)) {
		// Without this line the table reads as "DB reprices at midday" when it
		// only says "the collector ran at midday".
		const seenHours = observedHours(samples)
		return [
			`⛔ **Noch nicht aussagekräftig.** Die Messung lief bisher nur zwischen `
				+ `${twoDigits(seenHours[0])} und ${twoDigits(seenHours.at(-1))} Uhr `
				+ `(${seenHours.length} von 24 Stunden). Die Verteilung unten zeigt, wann GEMESSEN wurde, `
				+ 'nicht wann die Bahn bevorzugt ändert. Erst nach einem vollen Tag ist die Frage beantwortbar.', '',
		]
	}
	const nights = nightsObserved(samples)
	if (nights < 2) {
		// A batch seen once is an anecdote. Two nights make it a pattern.
		return [
			'⛔ **Bisher nur eine Nacht gemessen.** Alle 24 Stunden sind abgedeckt, aber jede '
				+ 'Uhrzeit bisher nur an einem Kalendertag. Eine Häufung zu einer bestimmten Stunde kann '
				+ 'damit ein einmaliger Vorgang sein und noch kein wiederkehrendes Muster. Ab der zweiten '
				+ 'Nacht ist die Frage beantwortbar.', '',
		]
	}
	return [`Gemessen über ${nights} Nächte.`, '']
}

const hoursSection = ({ samples }: Study): string[] => {
	const hours = repricingByHour(samples).filter(r => r.changes > 0)
	if (!hours.length) {
		return []
	}
	return [
		'### Wann die Bahn die Preise ändert', '',
		...hoursCaveat(samples),
		'| Uhrzeit | Änderungen |', '| --- | ---: |',
		...hours.map(r => `| ${twoDigits(r.hour)}:00 | ${r.changes} |`),
		'',
	]
}

const caveatsSection = ({ usable, spanH }: Study): string[] => {
	const flat = usable.length - usable.filter(s => s.changes > 0).length
	const spikes = usable.reduce((sum, s) => sum + s.spikes, 0)
	return [
		'## ⛔ Was dazugehört, wenn die Zahlen zitiert werden', '',
		`**Der Beobachtungszeitraum ist ${spanH.toFixed(1)} Stunden.** Eine Spanne beschreibt, was in dieser Zeit `
			+ 'passiert ist, nicht was ein einzelner Mensch spart. Wer den günstigsten Moment verpasst hat, kann ihn nicht nachbuchen.', '',
		...when(flat > 0, () => [
			`**${flat} von ${usable.length} beobachteten Fahrten haben sich gar nicht bewegt.** `
				+ 'Eine Schlagzeile, die nur die Schwankungen nennt, ist nicht durch die Messung gedeckt.', '',
		]),
		'**"Beobachten bringt X EUR" ist ein Mittelwert, keine Zusage.** Die Zahl vergleicht den mittleren Preis '
			+ 'über alle Messzeitpunkte mit dem tiefsten gemessenen Preis. Sie sagt, was ein einmaliger Blick im Mittel '
			+ 'kostet - nicht, dass jede Fahrt so viel günstiger wird.', '',
		'**Bahnsparer verkauft keine Tickets und verhandelt keine Preise.** Die App liest die Preise, '
			+ 'die die Bahn selbst stellt. Gebucht wird auf bahn.de.', '',
		...when(spikes > 0, () => [
			`**${spikes} Einzelmessungen wurden als Ausreißer gefiltert.** Ein Preis, der in genau einer `
				+ 'Messung auftaucht und sofort wieder verschwindet, war für niemanden buchbar - gemessen etwa '
				+ 'Frankfurt - Berlin: 47,99 EUR über fünf Messungen, einmal 6,99 EUR, danach wieder 47,99 EUR. '
				+ 'Solche Punkte erzeugen sonst die größten Schlagzeilen und halten keiner Nachprüfung stand. '
				+ 'Die Rohwerte stehen weiterhin als `rawMin` und `rawMax` in den Rohdaten.', '',
		]),
		'**Der günstigste Preis eines Tages ist nicht der Preis, den jemand zahlt.** Er gehört fast immer zur '
			+ 'Abfahrt vor 7 Uhr oder zu einer Verbindung mit mehreren Umstiegen. Deshalb wird jede Fahrt zusätzlich in '
			+ 'Szenarien gemessen, die eine reale Person auch buchen würde - direkt, ICE, mittags.', '',
	]
}

const formatError = (e: { error: string; count: number }): string => `${e.error}: ${e.count}`

const methodSection = ({ scenarios, anchor, totals: t, errors }: Study): string[] => {
	const horizonList = scenarios.horizons.map(x => `+${x.days}`).join('/')
	const failedPercent = ((t.rows - t.ok) / t.rows * 100).toFixed(1)
	const errorSummary = errors.length ? ` - ${errors.map(formatError).join(', ')}.` : '.'
	return [
		'## Methode', '',
		'- **Quelle:** `int.bahn.de`, Endpunkt `angebote/tagesbestpreis` - dieselbe Preisauskunft, die bahn.de benutzt.',
		`- **Stichprobe:** ${scenarios.corridors.length} Strecken, `
			+ `${horizonList} Tage Vorlauf. Die Liste stand **vor** der Messung fest.`,
		`- **Reisetage sind absolut**, verankert am ${anchor ?? 'Startdatum'}: jede Abfrage bepreist dieselben `
			+ 'Fahrten neu. Eine Preisänderung ist damit eine echte Änderung und kein anderer Tag.',
		`- **Takt:** alle ${scenarios.intervalMinutes} Minuten je Fahrt und Szenario.`,
		'- **Reisende:** eine erwachsene Person, 2. Klasse, ohne BahnCard.',
		'- **Ausgeschlossen:** Teilpreise. Ein `teilpreis` deckt die Strecke nicht ab, und ihn gegen einen '
			+ 'durchgehenden Preis zu rechnen erfindet eine Ersparnis.',
		`- **Fehlversuche zählen als Lücke, nicht als "keine Änderung":** `
			+ `${t.rows - t.ok} von ${t.rows} Abfragen (${failedPercent} %)`
			+ errorSummary,
		'- **Auswertung:** nur Serien mit mindestens 5 Messpunkten.', '',
	]
}

/** The whole study page as lines, in reading order. */
export const renderStudy = (study: Study): string[] => [
	...introSection(study),
	...numbersSection(study),
	...mostVolatileLines(study.h.mostVolatile, study.labelFor),
	...mostRepricedLines(study.h.mostRepriced, study.labelFor, study.spanH),
	...tablesSection(study),
	...hoursSection(study),
	...caveatsSection(study),
	...methodSection(study),
]
