// What each kind of flexibility is actually worth, measured separately.
//
// `saving-study.mjs` answered one question - what moving your travel day inside
// four weeks is worth - and got 8,26 EUR. That is a true number and a small one,
// and it is small because it isolates ONE lever while throwing the other three
// away. This script measures four, so that a headline can name the lever it is
// talking about instead of implying all of them at once.
//
//   A  Uhrzeit       same travel day, a different departure window
//   B  Reisetag      a different day inside four weeks
//   C  Vorlaufzeit   the same weekday, but months out instead of next week
//   D  Anbieter      FlixTrain instead of DB, where FlixTrain runs
//
// The rules from the first study carry over unchanged, because they are what
// makes the figures quotable:
//
//   1. The route list is fixed in the source below, before any data was seen.
//      It is the SAME list as `saving-study.mjs`, so the two are comparable and
//      nothing was re-picked after the fact.
//   2. Every day that returns a fare counts. Nothing is dropped for being
//      inconvenient.
//   3. Partial fares are excluded. A `teilpreis` does not cover the route, and
//      comparing one to a through fare invents a saving.
//   4. Each lever is reported with the number of routes on which it is worth
//      NOTHING, because that is the sentence a fair write-up needs.
//
// The levers do NOT add up. Booking the cheapest window of the cheapest day is
// not "A plus B" - the cheapest day is often cheap precisely because one window
// on it is. So the combined figure is measured directly rather than summed.
//
//   node app/scripts/saving-levers.mjs [--days 28] [--out docs/saving-levers.json]

import { writeFileSync } from 'node:fs'
import { station } from './saving-levers-db.mjs'
import { flixCities } from './saving-levers-flix.mjs'
import { DAY_FROM, DAY_TO, measureRoute, r2, spread } from './saving-levers-route.mjs'

const arg = (k, d) => {
	const i = process.argv.indexOf(k)
	return i > 0 ? process.argv[i + 1] : d
}
const DAYS = Number(arg('--days', 28))
const OUT = arg('--out', 'docs/saving-levers.json')
// Smoke-test switch only. A truncated run records the cap in `method`, so its
// output can never be read as the study.
const LIMIT = Number(arg('--limit', 0))

// The eight biggest German long-distance hubs. Identical to saving-study.mjs.
const CITIES = ['Berlin Hbf', 'Hamburg Hbf', 'München Hbf', 'Köln Hbf',
	'Frankfurt(Main)Hbf', 'Stuttgart Hbf', 'Düsseldorf Hbf', 'Leipzig Hbf']

// Lever C compares the SAME WEEKDAY, so a Tuesday is never measured against a
// Saturday. All five offsets are multiples of seven from the near anchor.
const NEAR_OFFSET = 7
const FAR_OFFSETS = [63, 91, 119, 147]

// ---------------------------------------------------------------- run

const iso = date => date.toISOString().slice(0, 10)
const plusDays = n => {
	const d = new Date()
	d.setDate(d.getDate() + n)
	return iso(d)
}

const stations = Object.fromEntries(CITIES.map(c => [c, station(c)]))
const plan = {
	days: DAYS,
	window: Array.from({ length: DAYS }, (_, i) => plusDays(i + 1)),
	nearDay: plusDays(NEAR_OFFSET),
	farDays: FAR_OFFSETS.map(plusDays),
	cities: flixCities(),
}

const allRoutes = CITIES.flatMap((from, i) => CITIES.slice(i + 1).map(to => [from, to]))
const routes = LIMIT > 0 ? allRoutes.slice(0, LIMIT) : allRoutes

const results = []
for (const [a, b] of routes) {
	const row = measureRoute(a, b, stations[a], stations[b], plan)
	if (row) {
		results.push(row)
		process.stderr.write(`${row.route}: ${row.days_priced}d/${row.fares}f `
			+ `A ${row.same_day_spread_mean} B ${row.travel_day_vs_median} `
			+ `C ${row.lead_time} D ${row.operator ? row.operator.best_gap : '-'}\n`)
	}
}

const pick = key => results.map(r => r[key]).filter(v => typeof v === 'number')
const total = (rows, value) => rows.reduce((s, r) => s + value(r), 0)
const flixRoutes = results.filter(r => r.operator)

const summary = {
	method: {
		measured: new Date().toISOString().slice(0, 10),
		sources: ['int.bahn.de angebote/tagesbestpreis', 'global.api.flixbus.com search/service/v4'],
		window_days: DAYS,
		travel_days: [plan.window[0], plan.window.at(-1)],
		lead_time_days: { near: plan.nearDay, far: plan.farDays, note: 'alle derselbe Wochentag' },
		party: '1 Erwachsener, 2. Klasse, keine BahnCard',
		routes_planned: allRoutes.length,
		direction: 'eine Richtung je Paar',
		routes_measured: results.length,
		...(LIMIT > 0 && { TRUNCATED: `nur die ersten ${LIMIT} Strecken - kein vollstaendiger Lauf` }),
		fares_read: total(results, r => r.fares),
		days_priced: total(results, r => r.days_priced),
		days_empty: total(results, r => r.days_empty),
		days_failed: total(results, r => r.days_failed),
		excluded: 'Teilpreise; bei Flix alles, was nicht auf jedem Abschnitt ein Zug und buchbar ist',
	},
	a_uhrzeit: spread(pick('same_day_spread_mean')),
	a_uhrzeit_best: spread(pick('same_day_spread_max')),
	a_uhrzeit_nur_tagsueber: spread(pick('same_day_daytime_mean')),
	naechte: {
		days_cheapest_is_night: total(results, r => r.days_cheapest_is_night),
		days_priced: total(results, r => r.days_priced),
		note: `Abfahrt vor ${DAY_FROM}:00 oder ab ${DAY_TO}:00 Uhr`,
	},
	b_reisetag_vs_median: spread(pick('travel_day_vs_median')),
	b_reisetag_vs_dearest: spread(pick('travel_day_vs_dearest')),
	c_vorlaufzeit: spread(pick('lead_time')),
	d_anbieter: {
		corridors_served: flixRoutes.length,
		corridors_planned: allRoutes.length,
		days_cheaper: total(flixRoutes, r => r.operator.days_cheaper),
		days_answered: total(flixRoutes, r => r.operator.days_answered),
		days_no_train: total(flixRoutes, r => r.operator.days_no_train),
		days_failed: total(flixRoutes, r => r.operator.days_failed),
		best_gap: flixRoutes.length ? r2(Math.max(...flixRoutes.map(r => r.operator.best_gap))) : null,
		mean_gap_when_cheaper: spread(flixRoutes
			.map(r => r.operator.mean_gap_when_cheaper)
			.filter(v => typeof v === 'number')),
	},
	combined_vs_median: spread(pick('combined_vs_median')),
	combined_daytime_vs_median: spread(pick('combined_daytime_vs_median')),
	routes: results,
}

writeFileSync(OUT, JSON.stringify(summary, null, 1))
console.log(JSON.stringify(summary.method, null, 1))
for (const key of ['a_uhrzeit', 'a_uhrzeit_nur_tagsueber', 'a_uhrzeit_best',
	'b_reisetag_vs_median', 'b_reisetag_vs_dearest', 'c_vorlaufzeit',
	'combined_vs_median', 'combined_daytime_vs_median']) {
	console.log(key.padEnd(28), JSON.stringify(summary[key]))
}
console.log('naechte'.padEnd(28), JSON.stringify(summary.naechte))
console.log('d_anbieter'.padEnd(28), JSON.stringify(summary.d_anbieter))
