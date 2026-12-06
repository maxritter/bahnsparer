// The route gate: does Flix sell a train between these two DB stations at all?
//
// This runs BEFORE anything is priced, and answering "no" here is what keeps
// the whole feature affordable. FlixTrain serves a small fraction of the routes
// Bahnsparer can search - Muenchen is not on it - so the common case must cost
// nothing. It reads the shipped `flix-cities.ts` and spends no request.
//
// Matching is by COORDINATES, with the name as a veto. That order is not a
// style choice; it was measured on 2026-08-09, and the obvious way round is
// broken. Flix's autocomplete is a fuzzy search, so the top hit for a DB
// station name is routinely a different city:
//
//   "Koeln Hbf"    -> Berlin      (top autocomplete hit)
//   "Hamburg Hbf"  -> Berlin
//   "Bad Toelz"    -> Koblenz
//
// Coordinates cannot make that mistake. The name veto then stops the opposite
// failure, where a station simply has no Flix city of its own and the nearest
// one belongs to the town next door - Ludwigshafen resolving to Mannheim, or
// Offenbach to Frankfurt, would price a train from a station the traveller is
// not standing at. Both were verified to resolve to themselves under this rule.

import { FLIX_TRAIN_CITIES, type FlixCityRecord } from './flix-cities.js'
import type { Station } from './types.js'

/**
 * How far a Flix city may sit from the DB station and still be the same place.
 *
 * 15 km, because a city's coordinate is its centre while a Hauptbahnhof is not:
 * Stuttgart measured 6.8 km and Frankfurt 3.4 km, the largest of the corridors
 * checked. Bad Toelz's nearest candidate was 271 km away, so the threshold has
 * a wide margin on both sides.
 */
export const MAX_MATCH_KM = 15

/** Station qualifiers that are not part of the town's name. */
const QUALIFIER = /\b(hbf|hauptbahnhof|bf|bahnhof|pbf|flughafen|airport|messe|nord|sued|ost|west|mitte)\b/g
const REGION = /\((?:main|westf|rhein|saale|oldb|hess|bay|wuertt|neckar|elbe|ruhr)\.?\)/g

const foldUmlauts = (value: string): string => value
	.replaceAll('\u00e4', 'ae').replaceAll('\u00f6', 'oe').replaceAll('\u00fc', 'ue')
	.replaceAll('\u00df', 'ss')

/**
 * A station or city name reduced to comparable word tokens.
 *
 * Hand-rolled rather than via `Intl.Collator`: this module is imported by the
 * Background Runner, whose engine has no `Intl` at all, and a missing global at
 * module scope kills every runner event rather than just the one that uses it.
 */
export const nameTokens = (value: string): string[] => {
	const flat = foldUmlauts(value.toLowerCase())
		.replaceAll(REGION, ' ')
		.replaceAll(QUALIFIER, ' ')
		.replaceAll(/[^a-z0-9]+/g, ' ')
	const tokens: string[] = []
	for (const token of flat.split(' ')) {
		// Two-letter fragments match far too much to be evidence of anything.
		if (token.length > 2 && !tokens.includes(token)) {
			tokens.push(token)
		}
	}
	return tokens
}

/** Great-circle distance in kilometres. */
export const distanceKm = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
	const radius = 6371
	const toRad = (deg: number): number => (deg * Math.PI) / 180
	const dLat = toRad(lat2 - lat1)
	const dLon = toRad(lon2 - lon1)
	const a = Math.sin(dLat / 2) ** 2 +
		Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2
	return 2 * radius * Math.asin(Math.sqrt(a))
}

type Located = Station & { lat: number, lon: number }

const isLocated = (station: Station): station is Located =>
	typeof station.lat === 'number' && typeof station.lon === 'number'

/**
 * The name veto. Coordinates decide WHICH candidate; the shared token
 * decides whether the nearest one is the same place at all.
 */
const sharesNameToken = (city: FlixCityRecord, wanted: string[]): boolean =>
	nameTokens(city.name).some(token => wanted.includes(token))

/**
 * The Flix city this DB station is, or null when Flix sells no train there.
 *
 * Null is a real answer and the common one - it is what makes a Berlin ->
 * Muenchen search show nothing rather than an empty panel.
 */
export const resolveFlixCity = (station: Station): FlixCityRecord | null => {
	if (!isLocated(station)) {
		return null
	}
	const wanted = nameTokens(station.name)
	if (wanted.length === 0) {
		return null
	}

	let best: FlixCityRecord | null = null
	let bestDistance = Number.POSITIVE_INFINITY
	for (const city of FLIX_TRAIN_CITIES) {
		const away = distanceKm(station.lat, station.lon, city.lat, city.lon)
		if (away <= MAX_MATCH_KM && away < bestDistance && sharesNameToken(city, wanted)) {
			best = city
			bestDistance = away
		}
	}
	return best
}

/** Both ends of a journey, resolved to the cities a Flix search needs. */
export interface FlixCorridor {
	from: FlixCityRecord
	to: FlixCityRecord
}

/**
 * The corridor to price, or null when Flix cannot sell this journey.
 *
 * Free of requests by construction, which is the point: a route FlixTrain does
 * not serve must not cost the traveller a round trip to find that out.
 */
export const resolveCorridor = (origin: Station, destination: Station): FlixCorridor | null => {
	const from = resolveFlixCity(origin)
	if (!from) {
		return null
	}
	const to = resolveFlixCity(destination)
	if (!to) {
		return null
	}
	// Both stations inside one Flix city is not a journey Flix can sell, and
	// searching it would return the whole city's departures against itself.
	if (from.id === to.id) {
		return null
	}
	return { from, to }
}
