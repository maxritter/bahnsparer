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

import { RateLimitError, type Meter } from './throttle.js'
import type { Transport } from './types.js'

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
 * Adults only, deliberately. Flix accepts a `children` key and prices it - but
 * at the same fare as an adult on the measured route, and its age band is
 * undocumented and unverified. Guessing that band would price a DB `KIND`
 * against a Flix passenger who may be a different person entirely, so an
 * unmappable party is refused by `flixParty` instead.
 *
 * SHORTCUT: adults only. Widen when Flix's own passenger-type metadata has been
 * read and each band matched to a DB `TravellerType` by measurement.
 */
export interface FlixParty {
	adults: number
}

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

interface RawStation {
	id?: string
	name?: string
	is_train?: boolean
}

interface RawEndpoint {
	date?: string
	station_id?: string
}

interface RawLeg {
	means_of_transport?: string
	brand_id?: string
}

interface RawBrand {
	name?: string
	type?: string
}

interface RawResult {
	uid?: string
	status?: string
	departure?: RawEndpoint
	arrival?: RawEndpoint
	price?: {
		total?: number
		total_with_platform_fee?: number
	}
	legs?: RawLeg[]
}

interface RawSearch {
	platform_fee_in_price_required?: boolean
	stations?: Record<string, RawStation>
	brands?: Record<string, RawBrand>
	trips?: Array<{ results?: Record<string, RawResult> }>
}

/** `2026-09-08` -> `08.09.2026`, without touching `Date` or `Intl`. */
export const flixDate = (isoDay: string): string =>
	`${isoDay.slice(8, 10)}.${isoDay.slice(5, 7)}.${isoDay.slice(0, 4)}`

/**
 * The `products` query value Flix expects: a JSON object, URL-encoded.
 * Hand-encoded rather than via `URLSearchParams`, which the runner lacks.
 */
export const flixProducts = (party: FlixParty): string =>
	encodeURIComponent(JSON.stringify({ adult: party.adults }))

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
	fromCityId: string,
	toCityId: string,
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
	`?departureCity=${encodeURIComponent(fromCityId)}` +
	`&arrivalCity=${encodeURIComponent(toCityId)}` +
	`&rideDate=${encodeURIComponent(flixDate(isoDay))}` +
	`&adult=${encodeURIComponent(String(party.adults))}` +
	(stops && stops.from && stops.to
		? `&departureStop=${encodeURIComponent(stops.from)}&arrivalStop=${encodeURIComponent(stops.to)}`
		: '')

/**
 * True when every leg is a train and the itinerary can be booked.
 *
 * Measured on one Berlin->Koeln day: 26 bus-only, 10 train+bus, 9 train-only,
 * 10 train+train and 2 bus+train. Without this the cheapest "result" of the day
 * is a ten-hour coach, presented beside an ICE as if the two were alternatives.
 */
const isBookableTrain = (result: RawResult): boolean => {
	const legs = result.legs ?? []
	if (legs.length === 0) return false
	if (result.status !== 'available') return false
	for (const leg of legs) {
		if (leg.means_of_transport !== 'train') return false
	}
	return true
}

const parseInstant = (value: string | undefined): number =>
	value ? new Date(value).getTime() : Number.NaN

export const createFlixApi = ({ transport, meter, retries = 3 }: {
	transport: Transport
	meter?: Meter
	retries?: number
}): FlixApi => {
	const callOnce = async (url: string): Promise<unknown> => {
		const startedAt = Date.now()
		let response
		try {
			response = await transport({ url, method: 'GET', headers: { Accept: 'application/json' }, body: null })
		} catch (error) {
			if (meter) meter.failed++
			throw error
		}
		if (meter) {
			if (response.status === 429) meter.rateLimited++
			meter.record(Date.now() - startedAt)
		}
		if (response.status === 429) throw new RateLimitError(response.status)
		if (response.status !== 200) {
			throw new Error(`${url} -> HTTP ${response.status}: ${response.body.slice(0, 160)}`)
		}
		try {
			return JSON.parse(response.body)
		} catch {
			throw new Error(`${url} -> unparseable response (${response.body.length} bytes)`)
		}
	}

	const call = async (url: string): Promise<unknown> => {
		for (let attempt = 0; ; attempt++) {
			try {
				return await callOnce(url)
			} catch (error) {
				const isRateLimit = error instanceof Error && error.name === 'RateLimitError'
				if (!isRateLimit || attempt >= retries) throw error
				await new Promise(resolve => setTimeout(resolve, 800 * (2 ** attempt)))
			}
		}
	}

	return {
		async cities (query) {
			const params = `q=${encodeURIComponent(query)}&lang=de&country=de`
			const results = await call(`${CITIES_ENDPOINT}?${params}`) as RawCity[]
			if (!Array.isArray(results)) return []
			const cities: FlixCity[] = []
			for (const result of results) {
				if (!result.id || !result.name) continue
				cities.push({
					id: result.id,
					name: result.name,
					hasTrainStation: result.has_train_station === true,
				})
			}
			return cities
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
			const data = await call(`${SEARCH_ENDPOINT}?${params}`) as RawSearch

			// Flix decides per response whether its booking fee is part of the
			// price the traveller pays. Reading the flag rather than always
			// preferring one field is what keeps the figure honest in both cases.
			const feeIncluded = data.platform_fee_in_price_required === true
			const stations = data.stations ?? {}
			const brands = data.brands ?? {}
			const nameOf = (id: string | undefined): string =>
				(id && stations[id]?.name) ? stations[id].name as string : ''
			const operatorsOf = (legs: RawLeg[]): string[] => {
				const names: string[] = []
				for (const leg of legs) {
					const name = leg.brand_id ? brands[leg.brand_id]?.name : undefined
					if (name && !names.includes(name)) names.push(name)
				}
				return names
			}

			const trips: FlixTrip[] = []
			for (const trip of data.trips ?? []) {
				for (const result of Object.values(trip.results ?? {})) {
					if (!isBookableTrain(result)) continue
					const fare = result.price?.total
					const withFee = result.price?.total_with_platform_fee
					const price = feeIncluded ? withFee : fare
					if (typeof price !== 'number' || typeof fare !== 'number') continue
					const departure = result.departure?.date
					const arrival = result.arrival?.date
					if (!departure || !arrival) continue
					const durationMs = parseInstant(arrival) - parseInstant(departure)
					if (!Number.isFinite(durationMs) || durationMs <= 0) continue
					trips.push({
						id: result.uid ?? `${departure}:${price}`,
						departure,
						arrival,
						durationMs,
						price,
						fare,
						changes: (result.legs ?? []).length - 1,
						departureStation: nameOf(result.departure?.station_id),
						arrivalStation: nameOf(result.arrival?.station_id),
						departureStopId: result.departure?.station_id ?? '',
						arrivalStopId: result.arrival?.station_id ?? '',
						operators: operatorsOf(result.legs ?? []),
					})
				}
			}

			trips.sort((a, b) => parseInstant(a.departure) - parseInstant(b.departure))
			let cheapest: number | null = null
			for (const trip of trips) {
				if (cheapest === null || trip.price < cheapest) cheapest = trip.price
			}
			return { trips, cheapest }
		},
	}
}
