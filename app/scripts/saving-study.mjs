// A reproducible measurement of what a flexible traveller can save.
//
// Built for numbers that can survive a journalist checking them, which means
// the METHOD is the product and the figure is a by-product. Three rules:
//
//   1. Every route is fixed in advance, in the list below. No route is added or
//      dropped after seeing its numbers - that is the difference between a
//      study and a cherry-pick.
//   2. Every day in the window is priced, and every day that returns a fare
//      counts. Nothing is excluded for being inconvenient.
//   3. Partial fares are excluded, because a `teilpreis` does not cover the
//      route and comparing it to a through fare invents a saving.
//
// It reports several framings of the same data rather than one, so the honest
// spread is visible: median-vs-cheapest is what a flexible traveller actually
// gains, dearest-vs-cheapest is the widest true statement, and the count of
// routes with NO spread is reported alongside both.
//
//   node app/scripts/saving-study.mjs [--days 28] [--out docs/saving-study.json]

import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d }
const DAYS = Number(arg('--days', 28))
const OUT = arg('--out', 'docs/saving-study.json')

// The eight biggest German long-distance hubs, fixed before any data was seen.
// One direction per pair (28 routes), not both: 56 routes x 28 days would be
// over 1500 requests at one IP, and `bahnsparer-db-api.md` treats aggressive
// scanning as a correctness bug rather than a performance detail.
const CITIES = ['Berlin Hbf', 'Hamburg Hbf', 'München Hbf', 'Köln Hbf',
  'Frankfurt(Main)Hbf', 'Stuttgart Hbf', 'Düsseldorf Hbf', 'Leipzig Hbf']

const curl = url => JSON.parse(execFileSync('curl',
  ['-s', '--compressed', '-m', '30', url], { encoding: 'utf8', maxBuffer: 32e6 }))

const stationId = name => {
  const r = curl(`https://int.bahn.de/web/api/reiseloesung/orte?suchbegriff=${encodeURIComponent(name)}&typ=ALL&limit=1`)
  return r[0].id.split('@p=')[0] + '@'
}

const body = (from, to, day) => JSON.stringify({
  abfahrtsHalt: from, anfrageZeitpunkt: `${day}T00:00:00`, ankunftsHalt: to,
  ankunftSuche: 'ABFAHRT', klasse: 'KLASSE_2',
  produktgattungen: ['ICE', 'EC_IC', 'IR', 'REGIONAL', 'SBAHN', 'BUS', 'SCHIFF', 'UBAHN', 'TRAM', 'ANRUFPFLICHTIG'],
  reisende: [{ typ: 'ERWACHSENER', ermaessigungen: [{ art: 'KEINE_ERMAESSIGUNG', klasse: 'KLASSENLOS' }], alter: [], anzahl: 1 }],
  schnelleVerbindungen: true, autonomeReservierungOnly: false, bikeCarriage: false,
  reservierungsKontingenteVorhanden: false, nurDeutschlandTicketVerbindungen: false,
  deutschlandTicketVorhanden: false,
})

const dayPrice = (from, to, day) => {
  const out = execFileSync('curl', ['-s', '--compressed', '-m', '40',
    'https://int.bahn.de/web/api/angebote/tagesbestpreis',
    '-H', 'Content-Type: application/json', '--data-binary', body(from, to, day)],
    { encoding: 'utf8', maxBuffer: 32e6 })
  let d; try { d = JSON.parse(out) } catch { return null }
  const ps = (d.intervalle ?? [])
    // A part-route fare is not this route's price.
    .filter(i => !i.teilpreis)
    .map(i => i.preis?.betrag)
    .filter(p => typeof p === 'number')
  return ps.length ? Math.min(...ps) : null
}

const median = xs => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length

const ids = Object.fromEntries(CITIES.map(c => [c, stationId(c)]))
const start = new Date(); start.setDate(start.getDate() + 1)
const days = Array.from({ length: DAYS }, (_, i) => {
  const d = new Date(start); d.setDate(d.getDate() + i); return d.toISOString().slice(0, 10)
})

const routes = []
for (let i = 0; i < CITIES.length; i++) for (let j = i + 1; j < CITIES.length; j++) routes.push([CITIES[i], CITIES[j]])

const results = []
for (const [a, b] of routes) {
  const vals = []
  for (const day of days) {
    const p = dayPrice(ids[a], ids[b], day)
    if (p !== null) vals.push(p)
    execFileSync('sleep', ['0.25'])
  }
  if (vals.length < DAYS / 2) { console.error(`skip ${a} -> ${b}: only ${vals.length} days`); continue }
  results.push({ route: `${a} -> ${b}`, n: vals.length,
    min: Math.min(...vals), median: median(vals), mean: Number(mean(vals).toFixed(2)), max: Math.max(...vals) })
  process.stderr.write(`${a} -> ${b}: ${vals.length}d  min ${Math.min(...vals)}  med ${median(vals)}  max ${Math.max(...vals)}\n`)
}

const vsMedian = results.map(r => r.median - r.min)
const vsMax = results.map(r => r.max - r.min)
const flat = results.filter(r => r.median - r.min < 0.01).length

const summary = {
  method: {
    measured: new Date().toISOString().slice(0, 10),
    source: 'int.bahn.de angebote/tagesbestpreis',
    window_days: DAYS, travel_days: [days[0], days[days.length - 1]],
    party: '1 Erwachsener, 2. Klasse, keine BahnCard',
    routes_planned: routes.length, direction: 'eine Richtung je Paar', routes_measured: results.length,
    priced_days: results.reduce((s, r) => s + r.n, 0),
    excluded: 'Teilpreise (decken die Strecke nicht ab)',
  },
  cheapest_vs_median: { mean: Number(mean(vsMedian).toFixed(2)), median: median(vsMedian),
    min: Math.min(...vsMedian), max: Math.max(...vsMedian) },
  cheapest_vs_dearest: { mean: Number(mean(vsMax).toFixed(2)), median: median(vsMax),
    min: Math.min(...vsMax), max: Math.max(...vsMax) },
  routes_with_no_spread: flat,
  routes: results,
}
writeFileSync(OUT, JSON.stringify(summary, null, 1))
console.log(JSON.stringify(summary.method, null, 1))
console.log('cheapest vs median :', summary.cheapest_vs_median)
console.log('cheapest vs dearest:', summary.cheapest_vs_dearest)
console.log('routes with no spread:', flat, 'of', results.length)
