// FlixTrain lookups for saving-levers.mjs: the city table, matching a DB
// station to a Flix city, and the cheapest bookable train of a day.

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { curl } from './saving-levers-http.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

// The generated city table, read rather than imported: it is a .ts module and
// this script is plain node. The shape is one record per line by construction.
export const flixCities = () => {
	const text = readFileSync(join(HERE, '..', 'src', 'lib', 'flix-cities.ts'), 'utf8')
	const rows = []
	for (const line of text.split('\n')) {
		const m = line.match(/^\t\{ id: '([^']+)', name: '(.+)', lat: (-?[\d.]+), lon: (-?[\d.]+) \},$/)
		if (m) {
			rows.push({ id: m[1], name: m[2].replaceAll(String.raw`\'`, "'"), lat: Number(m[3]), lon: Number(m[4]) })
		}
	}
	if (rows.length < 100) {
		throw new Error(`flix-cities.ts parsed to only ${rows.length} rows`)
	}
	return rows
}

// Mirrors src/lib/flix-route.ts. Kept in step with it by the app's own tests;
// a drift here would only ever make the study SKIP a corridor, never invent one.
const QUALIFIER = /\b(hbf|hauptbahnhof|bf|bahnhof|pbf|flughafen|airport|messe|nord|sued|ost|west|mitte)\b/g
const REGION = /\((?:main|westf|rhein|saale|oldb|hess|bay|wuertt|neckar|elbe|ruhr)\.?\)/g
const nameTokens = value => {
	const flat = value.toLowerCase()
		.replaceAll('\u00e4', 'ae').replaceAll('\u00f6', 'oe').replaceAll('\u00fc', 'ue').replaceAll('\u00df', 'ss')
		.replaceAll(REGION, ' ').replaceAll(QUALIFIER, ' ').replaceAll(/[^a-z0-9]+/g, ' ')
	return [...new Set(flat.split(' ').filter(t => t.length > 2))]
}
const distanceKm = (lat1, lon1, lat2, lon2) => {
	const toRad = d => (d * Math.PI) / 180
	const dLat = toRad(lat2 - lat1)
	const dLon = toRad(lon2 - lon1)
	const a = Math.sin(dLat / 2) ** 2 +
		Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2
	return 2 * 6371 * Math.asin(Math.sqrt(a))
}
const MAX_MATCH_KM = 15
export const resolveFlix = (cities, st) => {
	const wanted = nameTokens(st.name)
	let best = null
	let bestAway = Infinity
	for (const city of cities) {
		const away = distanceKm(st.lat, st.lon, city.lat, city.lon)
		const closer = away <= MAX_MATCH_KM && away < bestAway
		if (closer && nameTokens(city.name).some(t => wanted.includes(t))) {
			best = city
			bestAway = away
		}
	}
	return best
}

const flixDate = isoDay => {
	const [y, m, d] = isoDay.split('-')
	return `${d}.${m}.${y}`
}

const searchUrl = (fromId, toId, day) => 'https://global.api.flixbus.com/search/service/v4/search'
	+ `?from_city_id=${encodeURIComponent(fromId)}&to_city_id=${encodeURIComponent(toId)}`
	+ `&departure_date=${encodeURIComponent(flixDate(day))}`
	+ `&products=${encodeURIComponent(JSON.stringify({ adult: 1 }))}`
	+ '&currency=EUR&locale=de&search_by=cities&include_after_midnight_rides=1'

const isBookableTrain = result => {
	const legs = result.legs ?? []
	return legs.length > 0 && result.status === 'available' && legs.every(leg => leg.means_of_transport === 'train')
}

/** What the traveller pays for one result, or null when it is not bookable as a train. */
const trainPrice = (result, feeIncluded) => {
	if (!isBookableTrain(result)) {
		return null
	}
	const price = feeIncluded ? result.price?.total_with_platform_fee : result.price?.total
	return typeof price === 'number' ? price : null
}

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
export const flixDayMin = (fromId, toId, day) => {
	let data
	try {
		data = JSON.parse(curl([searchUrl(fromId, toId, day)]))
	} catch {
		return undefined
	}
	const feeIncluded = data.platform_fee_in_price_required === true
	const prices = (data.trips ?? [])
		.flatMap(trip => Object.values(trip.results ?? {}))
		.map(result => trainPrice(result, feeIncluded))
		.filter(price => price !== null)
	return prices.length ? Math.min(...prices) : null
}
