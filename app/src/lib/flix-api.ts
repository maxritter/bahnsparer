// Client for Flix's public search API, which prices FlixTrain.
//
// Transport-injected for the same reason as `db-api.ts`: the identical module
// runs in the WebView, in the Background Runner and in tests. Unlike DB, Flix
// needs no relay in a browser - measured 2026-08-09, it answers
// `access-control-allow-origin` reflecting the caller's Origin, and a plain
// curl gets 200 with no key, no session and no auth header.
//
// Measurements this module is built on, all 2026-08-09 against the live API:
//
//   - One search covers a WHOLE DAY. Berlin->Koeln returned 57 itineraries in
//     one 7.6 KB response, so a 28-day calendar is 28 requests, not 28 x n.
//   - Ten rapid searches returned ten 200s, no 429, 13 s wall at concurrency
//     two. Flix is a different host from DB with its own bucket, so a Flix
//     request does not bring a DB 429 closer.
//   - `price.total` is the PARTY total, not per person: adult=2 returned
//     exactly 2x the adult=1 figure (17.98 vs 8.99).
//   - An unrecognised `products` key returns zero results rather than being
//     silently ignored, which is the opposite of DB's behaviour and the reason
//     an unmappable party is refused rather than approximated.
//   - `platform_fee_in_price_required` was true, and `total_with_platform_fee`
//     exceeded `total` by 0.99 EUR. That difference is larger than some of the
//     measured DB-vs-Flix gaps, so quoting `total` would flip a comparison.

import type { Meter } from './throttle.js'
import type { Transport } from './types.js'
import { createFlixCaller } from './flix-api-http.js'
import { parseFlixTrainDay, type RawSearch } from './flix-api-parse.js'

const CITIES_ENDPOINT = 'https://global.api.flixbus.com/search/autocomplete/cities'
const SEARCH_ENDPOINT = 'https://global.api.flixbus.com/search/service/v4/search'

/**
 * A Flix "city", which is coarser than a DB station - one id covers Berlin Hbf,
 * Suedkreuz, Ostbahnhof and every coach stop in the city. `hasTrainStation` is
 * the flag that decides whether FlixTrain serves the place at all; Muenchen
 * returns false, which is why a Berlin->Muenchen search must stay silent.
 */
export interface FlixCity {
	id: string
	name: string
	hasTrainStation: boolean
}

/**
 * The party, in the only shape this module will send.
 *
 * Verified live on 2026-12-30 against flixtrain.de (`exploration-map-children-age-hint`:
 * "0 bis 14 Jahre"), flixtrain.de/agb (14.3 "Kinder unter 15 Jahren", 3.2.1-3.2.2
 * accompaniment rules for minors), shop.flixbus.de (`&adult=1&children=1` parsed
 * into `products: { adult: 1, children: 1 }`), and v4/search (Berlin->Koeln and
 * Leipzig->Koeln Kombiticket). DB `KIND` (6-14) and `KLEINKIND` (0-5) are strict
 * subsets of Flix `children` (0-14) when accompanied by at least one adult.
 * Unverified/ambiguous groups (unaccompanied minors, youth 15-26 crossing 18+
 * supervision rules, senior, dogs) stay fail-closed in `flixParty`.
 */
export interface FlixParty {
	adults: number
	children?: number
}

export type FlixCapacity = 'low' | 'medium' | 'high'

/** One bookable train itinerary sold by Flix. */
export interface FlixTrip {
	/** Flix's own `uid`, unique within a day. */
	id: string
	departure: string
	arrival: string
	durationMs: number
	/** Party total including the booking fee when Flix requires it in the price. */
	price: number
	/** What Flix calls the bare fare, kept so the fee can be shown separately. */
	fare: number
	changes: number
	departureStation: string
	arrivalStation: string
	/**
	 * Flix's own stop ids for this itinerary.
	 *
	 * The shop takes `departureStop`/`arrivalStop` beside the city ids and
	 * narrows to them - verified 2026-08-09 on Koeln -> Hamburg: 16 mixed
	 * results including coaches and departures from Messe/Deutz and the airport
	 * collapsed to the two Koeln Hbf trains. Without these the traveller lands
	 * on the whole day and has to find their departure by hand.
	 */
	departureStopId: string
	arrivalStopId: string
	/**
	 * The brands actually carrying this itinerary, in the order Flix lists them.
	 *
	 * NOT always FlixTrain. Measured on one Berlin->Koeln day, four of the eight
	 * bookable train itineraries had a `nationalexpress` leg - a partner brand,
	 * not FlixTrain. Calling those "FlixTrain" in the UI would name the wrong
	 * operator on half the results, so the surface reads this instead of
	 * assuming.
	 */
	operators: string[]
	/** Remaining seats reported by Flix (`available.seats`), when present. */
	availableSeats?: number
	/** Remaining bicycle slots reported by Flix (`available.bike_slots`), when present. */
	availableBikeSlots?: number
	/** Remaining capacity tier reported by Flix (`remaining.capacity`), when present. */
	capacity?: FlixCapacity
	/** Whether bicycles are allowed on this trip (`restrictions.bikes_allowed`), when present. */
	bikesAllowed?: boolean
	/** Deduplicated onboard amenity codes declared across legs (e.g. `WIFI`, `POWER_SOCKETS`). */
	amenities?: string[]
	/** Standard seat is guaranteed and included in the fare on own-brand FlixTrain rides. */
	seatIncluded?: boolean
	/** Own-brand direct train, with its railway number when supplied. */
	flixTrain?: { trainNumber: string | null }
	/** True when at least one segment is operated by a regional/partner railway rather than FlixTrain itself. */
	includesRegionalPartner?: boolean
}

/** One day at FlixTrain. An empty `trips` means no train service that day. */
export interface FlixDay {
	trips: FlixTrip[]
	cheapest: number | null
}

export interface FlixApi {
	cities (query: string): Promise<FlixCity[]>
	/**
	 * Train-only itineraries for one day. `isoDay` is `YYYY-MM-DD`; Flix wants
	 * `DD.MM.YYYY`, converted by slicing rather than by `Date`, because this
	 * module is loaded in the Background Runner.
	 */
	trainDay (fromCityId: string, toCityId: string, isoDay: string, party: FlixParty): Promise<FlixDay>
}

interface RawCity {
	id?: string
	name?: string
	has_train_station?: boolean
}

/** Cities with an id and a name; anything else in the response is ignored. */
const parseFlixCities = (results: unknown): FlixCity[] => {
	if (!Array.isArray(results)) {
		return []
	}
	const cities: FlixCity[] = []
	for (const result of results as RawCity[]) {
		if (!result.id || !result.name) {
			continue
		}
		cities.push({
			id: result.id,
			name: result.name,
			hasTrainStation: result.has_train_station === true,
		})
	}
	return cities
}

/** `2026-09-08` -> `08.09.2026`, without touching `Date` or `Intl`. */
export const flixDate = (isoDay: string): string =>
	`${isoDay.slice(8, 10)}.${isoDay.slice(5, 7)}.${isoDay.slice(0, 4)}`

/**
 * The `products` query value Flix expects: a JSON object, URL-encoded.
 * Hand-encoded rather than via `URLSearchParams`, which the runner lacks.
 */
export const flixProducts = (party: FlixParty): string => {
	const products: Record<string, number> = { adult: party.adults }
	if (party.children && party.children > 0) {
		products.children = party.children
	}
	return encodeURIComponent(JSON.stringify(products))
}

/**
 * The Flix shop, opened on this exact search.
 *
 * `shop.flixbus.de`, not `shop.flixtrain.com` - the latter does not resolve
 * (measured 2026-08-09, curl exit 6). Verified to carry the ids and the date
 * through: the returned shell contains both city ids and `22.08.2026`. The page
 * itself is client-rendered, so the city NAMES never appear in its HTML, which
 * is why this checks ids rather than names.
 */
export const flixShopLink = (
	cities: { from: string, to: string },
	isoDay: string,
	party: FlixParty,
	/**
	 * The chosen itinerary's stops, when one was chosen.
	 *
	 * `departureStop`/`arrivalStop` are the shop's own parameters - read out of
	 * its search bundle rather than guessed - and they are what turns "here is
	 * the whole day, find it yourself" into a two-row list. Omitted, the link
	 * still works and simply opens the day.
	 */
	stops?: { from: string, to: string },
): string =>
	'https://shop.flixbus.de/search' +
	`?departureCity=${encodeURIComponent(cities.from)}` +
	`&arrivalCity=${encodeURIComponent(cities.to)}` +
	`&rideDate=${encodeURIComponent(flixDate(isoDay))}` +
	`&adult=${encodeURIComponent(String(party.adults))}` +
	(party.children && party.children > 0 ? `&children=${encodeURIComponent(String(party.children))}` : '') +
	(stops?.from && stops.to
		? `&departureStop=${encodeURIComponent(stops.from)}&arrivalStop=${encodeURIComponent(stops.to)}`
		: '')

// Every field of a search body is optional, so an array or a bare JSON value
// (0, "error", true) carries none of them and reads as an empty day. Only null
// has no fields to read and fails the day.
const searchBody = (data: unknown): RawSearch => {
	if (data === null) {
		throw new TypeError('Flix search response is null')
	}
	return data as RawSearch
}

export const createFlixApi = ({ transport, meter, retries = 3 }: {
	transport: Transport
	meter?: Meter
	retries?: number
}): FlixApi => {
	const call = createFlixCaller({ transport, meter, retries })

	return {
		async cities (query) {
			const params = `q=${encodeURIComponent(query)}&lang=de&country=de`
			return parseFlixCities(await call(`${CITIES_ENDPOINT}?${params}`))
		},

		async trainDay (fromCityId, toCityId, isoDay, party) {
			const params = [
				`from_city_id=${encodeURIComponent(fromCityId)}`,
				`to_city_id=${encodeURIComponent(toCityId)}`,
				`departure_date=${encodeURIComponent(flixDate(isoDay))}`,
				`products=${flixProducts(party)}`,
				'currency=EUR',
				'locale=de',
				'search_by=cities',
				'include_after_midnight_rides=1',
			].join('&')
			return parseFlixTrainDay(searchBody(await call(`${SEARCH_ENDPOINT}?${params}`)))
		},
	}
}
