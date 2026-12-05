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

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d }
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

// curl, not fetch: `bahnsparer-db-api.md` - DB answers a scripting runtime's TLS
// fingerprint with 403 OPS_BLOCKED, and Flix is fetched the same way for
// consistency rather than because it blocks.
//
// The status code is read, not discarded. DB's 429 is a cumulative token bucket
// that clears in 15-30s, and its body parses as JSON with no `intervalle` - so a
// throttled request that is not recognised as one lands in the data as "DB sold
// nothing that day". Measured: a second full pass an hour after the first came
// back with 15 priced days on a route that had 28, purely from that. Caching an
// unknown as a fact is the same bug `bahnsparer-other-operators.md` names for
// Flix, and it biases every lever downward.
const sleep = seconds => execFileSync('sleep', [String(seconds)])

const curlStatus = (args) => {
	const out = execFileSync('curl', ['-s', '--compressed', '-m', '40',
		'-w', '\\n%{http_code}', ...args], { encoding: 'utf8', maxBuffer: 32e6 })
	const cut = out.lastIndexOf('\n')
	return { status: Number(out.slice(cut + 1)), body: out.slice(0, cut) }
}

/** Retries a 429 with the backoff DB's bucket actually needs. Throws otherwise. */
const RETRY_WAITS = [20, 40, 60]
const curl = (args) => {
	for (let attempt = 0; ; attempt++) {
		const { status, body } = curlStatus(args)
		// `tagesbestpreis` answers 201, not 200. Accepting only 200 turned every
		// fare request into a failure and emptied the whole study.
		if (status >= 200 && status < 300) return body
		if (status === 429 && attempt < RETRY_WAITS.length) {
			process.stderr.write(`  429, warte ${RETRY_WAITS[attempt]}s\n`)
			sleep(RETRY_WAITS[attempt])
			continue
		}
		throw new Error(`HTTP ${status}`)
	}
}

const getJson = url => JSON.parse(curl([url]))

// ---------------------------------------------------------------- DB

const station = name => {
	const rows = getJson(`https://int.bahn.de/web/api/reiseloesung/orte?suchbegriff=${encodeURIComponent(name)}&typ=ALL&limit=1`)
	const row = rows[0]
	return { id: row.id.split('@p=')[0] + '@', name: row.name, lat: row.lat, lon: row.lon }
}

const fareBody = (from, to, day) => JSON.stringify({
	abfahrtsHalt: from, anfrageZeitpunkt: `${day}T00:00:00`, ankunftsHalt: to,
	ankunftSuche: 'ABFAHRT', klasse: 'KLASSE_2',
	produktgattungen: ['ICE', 'EC_IC', 'IR', 'REGIONAL', 'SBAHN', 'BUS', 'SCHIFF', 'UBAHN', 'TRAM', 'ANRUFPFLICHTIG'],
	reisende: [{ typ: 'ERWACHSENER', ermaessigungen: [{ art: 'KEINE_ERMAESSIGUNG', klasse: 'KLASSENLOS' }], alter: [], anzahl: 1 }],
	schnelleVerbindungen: true, autonomeReservierungOnly: false, bikeCarriage: false,
	reservierungsKontingenteVorhanden: false, nurDeutschlandTicketVerbindungen: false,
	deutschlandTicketVorhanden: false,
})

/**
 * Every through-fare a day offers, one per time-of-day window, with the hour the
 * train carrying it actually leaves.
 *
 * The first study kept only the minimum and threw five sixths of each response
 * away - which is exactly the lever a traveller with a fixed date can still
 * pull. The departure hour comes with it because the cheapest window of a day is
 * routinely the overnight one, and a saving that is only available to someone
 * willing to leave at 23:40 has to say so.
 *
 * The hour is read off the FIRST leg of the connection behind the fare, not off
 * the window label: one measured window runs 00:00-07:00 and its cheapest train
 * left at 06:36, which is an early train and not a night train.
 *
 * Returns `[]` for a day DB genuinely does not sell and `null` when the request
 * failed. Those are different facts and the study counts them separately: an
 * empty day is data, a failed one is a hole.
 */
const dayWindows = (from, to, day) => {
	let data
	try {
		data = JSON.parse(curl(['https://int.bahn.de/web/api/angebote/tagesbestpreis',
			'-H', 'Content-Type: application/json', '--data-binary', fareBody(from, to, day)]))
	} catch { return null }
	const out = []
	for (const interval of data.intervalle ?? []) {
		if (interval.teilpreis) continue
		const price = interval.preis?.betrag
		if (typeof price !== 'number') continue
		// `abfahrt` is an object, not a string: { sollzeit: '2026-08-20T06:36:00' }.
		const leg = interval.verbindungen?.[0]?.verbindung?.verbindungsAbschnitte?.[0]
		const sollzeit = leg?.abfahrt?.sollzeit
		const departs = typeof sollzeit === 'string' ? Number(sollzeit.slice(11, 13)) : NaN
		out.push({ price, hour: Number.isInteger(departs) ? departs : null })
	}
	return out
}

/** Departures a traveller who will not ride overnight can still take. */
const DAY_FROM = 5
const DAY_TO = 22
const isDaytime = f => f.hour === null ? false : f.hour >= DAY_FROM && f.hour < DAY_TO
const priceOf = f => f.price

// ---------------------------------------------------------------- Flix

// The generated city table, read rather than imported: it is a .ts module and
// this script is plain node. The shape is one record per line by construction.
const flixCities = () => {
	const text = readFileSync(join(HERE, '..', 'src', 'lib', 'flix-cities.ts'), 'utf8')
	const rows = []
	for (const line of text.split('\n')) {
		const m = line.match(/^\t\{ id: '([^']+)', name: '(.+)', lat: (-?[\d.]+), lon: (-?[\d.]+) \},$/)
		if (m) rows.push({ id: m[1], name: m[2].replace(/\\'/g, "'"), lat: Number(m[3]), lon: Number(m[4]) })
	}
	if (rows.length < 100) throw new Error(`flix-cities.ts parsed to only ${rows.length} rows`)
	return rows
}

// Mirrors src/lib/flix-route.ts. Kept in step with it by the app's own tests;
// a drift here would only ever make the study SKIP a corridor, never invent one.
const QUALIFIER = /\b(hbf|hauptbahnhof|bf|bahnhof|pbf|flughafen|airport|messe|nord|sued|ost|west|mitte)\b/g
const REGION = /\((?:main|westf|rhein|saale|oldb|hess|bay|wuertt|neckar|elbe|ruhr)\.?\)/g
const nameTokens = value => {
	const flat = value.toLowerCase()
		.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
		.replace(REGION, ' ').replace(QUALIFIER, ' ').replace(/[^a-z0-9]+/g, ' ')
	return [...new Set(flat.split(' ').filter(t => t.length > 2))]
}
const distanceKm = (lat1, lon1, lat2, lon2) => {
	const toRad = d => (d * Math.PI) / 180
	const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1)
	const a = Math.sin(dLat / 2) ** 2 +
		Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2
	return 2 * 6371 * Math.asin(Math.sqrt(a))
}
const MAX_MATCH_KM = 15
const resolveFlix = (cities, st) => {
	const wanted = nameTokens(st.name)
	let best = null, bestAway = Infinity
	for (const city of cities) {
		const away = distanceKm(st.lat, st.lon, city.lat, city.lon)
		if (away > MAX_MATCH_KM || away >= bestAway) continue
		if (!nameTokens(city.name).some(t => wanted.includes(t))) continue
		best = city; bestAway = away
	}
	return best
}

const flixDate = isoDay => { const [y, m, d] = isoDay.split('-'); return `${d}.${m}.${y}` }

/**
 * The cheapest bookable TRAIN itinerary Flix sells that day.
 *
 * Three-valued on purpose: `undefined` when the request failed, `null` when Flix
 * answered and runs no bookable train that day, a number otherwise. Collapsing
 * the first two would drop every DB-wins day out of the denominator and make
 * Flix look like it undercuts far more often than it does.
 *
 * Same three filters as src/lib/flix-api.ts, and each one moves the number: a leg
 * that is a coach is not an alternative to an ICE, an unavailable result cannot
 * be bought, and `platform_fee_in_price_required` decides which of the two price
 * fields the traveller actually pays.
 */
const flixDayMin = (fromId, toId, day) => {
	let data
	try {
		data = JSON.parse(curl([`https://global.api.flixbus.com/search/service/v4/search`
			+ `?from_city_id=${encodeURIComponent(fromId)}&to_city_id=${encodeURIComponent(toId)}`
			+ `&departure_date=${encodeURIComponent(flixDate(day))}`
			+ `&products=${encodeURIComponent(JSON.stringify({ adult: 1 }))}`
			+ `&currency=EUR&locale=de&search_by=cities&include_after_midnight_rides=1`]))
	} catch { return undefined }
	const feeIncluded = data.platform_fee_in_price_required === true
	let best = null
	for (const trip of data.trips ?? []) {
		for (const result of Object.values(trip.results ?? {})) {
			const legs = result.legs ?? []
			if (legs.length === 0 || result.status !== 'available') continue
			if (legs.some(leg => leg.means_of_transport !== 'train')) continue
			const price = feeIncluded ? result.price?.total_with_platform_fee : result.price?.total
			if (typeof price !== 'number') continue
			if (best === null || price < best) best = price
		}
	}
	return best
}

// ---------------------------------------------------------------- stats

const median = xs => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length
const r2 = n => Number(n.toFixed(2))
const spread = xs => xs.length === 0 ? null : {
	mean: r2(mean(xs)), median: r2(median(xs)),
	min: r2(Math.min(...xs)), max: r2(Math.max(...xs)),
	n: xs.length, none: xs.filter(x => x < 0.01).length,
}

// ---------------------------------------------------------------- run

const iso = date => date.toISOString().slice(0, 10)
const plusDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d) }

const stations = Object.fromEntries(CITIES.map(c => [c, station(c)]))
const cities = flixCities()

const window28 = Array.from({ length: DAYS }, (_, i) => plusDays(i + 1))
const nearDay = plusDays(NEAR_OFFSET)
const farDays = FAR_OFFSETS.map(plusDays)

const allRoutes = []
for (let i = 0; i < CITIES.length; i++) for (let j = i + 1; j < CITIES.length; j++) allRoutes.push([CITIES[i], CITIES[j]])
const routes = LIMIT > 0 ? allRoutes.slice(0, LIMIT) : allRoutes

const results = []
for (const [a, b] of routes) {
	const from = stations[a], to = stations[b]

	// Lever A + B: the whole four-week window, every window of every day.
	const byDay = []
	let failed = 0, empty = 0
	for (const day of window28) {
		const windows = dayWindows(from.id, to.id, day)
		if (windows === null) failed++
		else if (windows.length === 0) empty++
		else byDay.push({ day, windows })
		sleep(0.25)
	}
	// A route is dropped for too FEW PRICED days as before, and additionally for
	// too many failures - a route measured through a throttled patch is a
	// different measurement, not a cheaper one.
	if (byDay.length < DAYS / 2 || failed > DAYS / 10) {
		console.error(`skip ${a} -> ${b}: ${byDay.length} priced, ${empty} empty, ${failed} failed`)
		continue
	}

	const spreadOf = fares => fares.length > 1
		? Math.max(...fares.map(priceOf)) - Math.min(...fares.map(priceOf))
		: null
	const sameDay = byDay.map(d => spreadOf(d.windows)).filter(v => v !== null)
	const sameDayLight = byDay.map(d => spreadOf(d.windows.filter(isDaytime))).filter(v => v !== null)
	const dayMins = byDay.map(d => Math.min(...d.windows.map(priceOf)))
	const allFares = byDay.flatMap(d => d.windows.map(priceOf))
	const daytimeFares = byDay.flatMap(d => d.windows.filter(isDaytime).map(priceOf))
	// How often the day's cheapest fare is only reachable overnight - the first
	// thing anyone quoting lever A should be told.
	const nightWins = byDay.filter(d => {
		const cheapest = d.windows.reduce((a, b) => (b.price < a.price ? b : a))
		return !isDaytime(cheapest)
	}).length

	// Lever C: the same weekday, next week against four months out.
	const nearWindows = dayWindows(from.id, to.id, nearDay) ?? []
	sleep(0.25)
	const farMins = []
	for (const day of farDays) {
		const w = dayWindows(from.id, to.id, day)
		if (w !== null && w.length > 0) farMins.push(Math.min(...w.map(priceOf)))
		sleep(0.25)
	}
	const leadTime = (nearWindows.length > 0 && farMins.length > 0)
		? Math.min(...nearWindows.map(priceOf)) - Math.min(...farMins)
		: null

	// Lever D: FlixTrain, on the corridors it serves and nowhere else.
	const flixFrom = resolveFlix(cities, from)
	const flixTo = resolveFlix(cities, to)
	let operator = null
	if (flixFrom && flixTo) {
		const gaps = []
		let noTrain = 0, flixFailed = 0
		for (const { day, windows } of byDay) {
			const price = flixDayMin(flixFrom.id, flixTo.id, day)
			if (price === undefined) flixFailed++
			else if (price === null) noTrain++
			else gaps.push({ day, gap: Math.min(...windows.map(priceOf)) - price })
			sleep(0.2)
		}
		if (gaps.length > 0) {
			const cheaper = gaps.filter(g => g.gap > 0.005)
			operator = {
				corridor: `${flixFrom.name} -> ${flixTo.name}`,
				// Days Flix answered for: it ran a train, or it ran none. A failed
				// request is in neither, because it is not an observation.
				days_answered: gaps.length + noTrain,
				days_with_train: gaps.length,
				days_no_train: noTrain,
				days_failed: flixFailed,
				days_cheaper: cheaper.length,
				mean_gap_when_cheaper: cheaper.length ? r2(mean(cheaper.map(g => g.gap))) : null,
				best_gap: r2(Math.max(...gaps.map(g => g.gap))),
			}
		}
	}

	const row = {
		route: `${a} -> ${b}`,
		days_priced: byDay.length,
		days_empty: empty,
		days_failed: failed,
		fares: allFares.length,
		day_min: r2(Math.min(...dayMins)),
		day_median: r2(median(dayMins)),
		day_max: r2(Math.max(...dayMins)),
		// A: what a traveller who cannot move the date can still do.
		same_day_spread_mean: sameDay.length ? r2(mean(sameDay)) : null,
		same_day_spread_max: sameDay.length ? r2(Math.max(...sameDay)) : null,
		// A without the overnight departures, which is the version most people
		// can actually act on.
		same_day_daytime_mean: sameDayLight.length ? r2(mean(sameDayLight)) : null,
		days_cheapest_is_night: nightWins,
		// B: the first study's lever, re-measured on the same run.
		travel_day_vs_median: r2(median(dayMins) - Math.min(...dayMins)),
		travel_day_vs_dearest: r2(Math.max(...dayMins) - Math.min(...dayMins)),
		// C: booking horizon, same weekday at both ends.
		lead_time: leadTime === null ? null : r2(leadTime),
		// Combined, measured rather than summed.
		combined_vs_median: r2(median(allFares) - Math.min(...allFares)),
		combined_daytime_vs_median: daytimeFares.length > 1
			? r2(median(daytimeFares) - Math.min(...daytimeFares)) : null,
		operator,
	}
	results.push(row)
	process.stderr.write(`${row.route}: ${row.days_priced}d/${row.fares}f `
		+ `A ${row.same_day_spread_mean} B ${row.travel_day_vs_median} `
		+ `C ${row.lead_time} D ${operator ? operator.best_gap : '-'}\n`)
}

const pick = key => results.map(r => r[key]).filter(v => typeof v === 'number')
const flixRoutes = results.filter(r => r.operator)

const summary = {
	method: {
		measured: new Date().toISOString().slice(0, 10),
		sources: ['int.bahn.de angebote/tagesbestpreis', 'global.api.flixbus.com search/service/v4'],
		window_days: DAYS,
		travel_days: [window28[0], window28[window28.length - 1]],
		lead_time_days: { near: nearDay, far: farDays, note: 'alle derselbe Wochentag' },
		party: '1 Erwachsener, 2. Klasse, keine BahnCard',
		routes_planned: allRoutes.length,
		direction: 'eine Richtung je Paar',
		routes_measured: results.length,
		...(LIMIT > 0 ? { TRUNCATED: `nur die ersten ${LIMIT} Strecken - kein vollstaendiger Lauf` } : {}),
		fares_read: results.reduce((s, r) => s + r.fares, 0),
		days_priced: results.reduce((s, r) => s + r.days_priced, 0),
		days_empty: results.reduce((s, r) => s + r.days_empty, 0),
		days_failed: results.reduce((s, r) => s + r.days_failed, 0),
		excluded: 'Teilpreise; bei Flix alles, was nicht auf jedem Abschnitt ein Zug und buchbar ist',
	},
	a_uhrzeit: spread(pick('same_day_spread_mean')),
	a_uhrzeit_best: spread(pick('same_day_spread_max')),
	a_uhrzeit_nur_tagsueber: spread(pick('same_day_daytime_mean')),
	naechte: {
		days_cheapest_is_night: results.reduce((s, r) => s + r.days_cheapest_is_night, 0),
		days_priced: results.reduce((s, r) => s + r.days_priced, 0),
		note: `Abfahrt vor ${DAY_FROM}:00 oder ab ${DAY_TO}:00 Uhr`,
	},
	b_reisetag_vs_median: spread(pick('travel_day_vs_median')),
	b_reisetag_vs_dearest: spread(pick('travel_day_vs_dearest')),
	c_vorlaufzeit: spread(pick('lead_time')),
	d_anbieter: {
		corridors_served: flixRoutes.length,
		corridors_planned: allRoutes.length,
		days_cheaper: flixRoutes.reduce((s, r) => s + r.operator.days_cheaper, 0),
		days_answered: flixRoutes.reduce((s, r) => s + r.operator.days_answered, 0),
		days_no_train: flixRoutes.reduce((s, r) => s + r.operator.days_no_train, 0),
		days_failed: flixRoutes.reduce((s, r) => s + r.operator.days_failed, 0),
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
