// The int.bahn.de endpoints, one method each. Split from db-api.ts, which owns
// the request policy (cookie recovery, 429 backoff) and the Vendo fallback;
// this module only shapes requests and reads answers through the `call` it is
// handed.

import type { DbApi } from './db-api.js'
import { flixTicketQuoteOf } from './db-api-flix-quote.js'
import { messagesOf, parseJourney } from './db-api-journey.js'
import { fareLadderOf, reservationFee } from './db-api-offers.js'
import { bookingFirstClass, quotedClassOf, type RawConnection, type RawInterval, type RawJourney, type RawLocation, type RawMessage } from './db-api-raw.js'
import {
	BESTPRICE_ENDPOINT,
	fareRequestBody,
	JOURNEYS_ENDPOINT,
	LOCATIONS_ENDPOINT,
	RECON_ENDPOINT,
	reconRequestBody,
	reservationRequestBody,
	SHARED_JOURNEY_ENDPOINT,
	toShortLid,
} from './db-api-request.js'
import { followLaterPages } from './journey-pages.js'
import { cachedWebRecon } from './first-class-fares-quotes.js'
import { withoutUnconfirmedFlixHeadlines } from './flix-db-fares.js'
import { uicFromLid } from './provider-network.js'
import { sharedJourneyId } from './share-import.js'
import type { Connection, DayFares, FareInterval, FareOptions, Station, Transport } from './types.js'

/** One request with the client's retry policy applied. */
export type DbCall = (url: string, method?: string, body?: string | null) => Promise<unknown>

const amountOf = (price: { betrag?: number } | null | undefined): number | null =>
	typeof price?.betrag === 'number' ? price.betrag : null

const stationOf = (result: RawLocation): Station => {
	// Read before toShortLid removes the marker it lives in.
	const uic = uicFromLid(result.id)
	return {
		id: toShortLid(result.id),
		extId: result.extId,
		name: result.name,
		lat: result.lat,
		lon: result.lon,
		products: result.products,
		...(uic ? { uic } : {}),
	}
}

const dayConnectionOf = (raw: RawConnection, options: FareOptions): Connection | null => parseJourney(
	raw.verbindung,
	amountOf(raw.abPreis),
	// DB's own answer where it gives one, the query otherwise. The
	// flag travels with the connection because a first-class row can
	// end up chosen inside a second-class search - and the booking
	// link then has to open the class the fare was quoted for.
	bookingFirstClass(raw.klasse, options.firstClass),
	raw.teilpreis === true,
	quotedClassOf(raw.klasse),
)

const intervalOf = (interval: RawInterval, options: FareOptions): FareInterval => ({
	from: interval.ab,
	to: interval.bis,
	price: amountOf(interval.preis),
	isBest: interval.bestpreis === true,
	partial: interval.teilpreis === true,
	connections: (interval.verbindungen ?? [])
		.map(raw => dayConnectionOf(raw, options))
		.filter((connection): connection is Connection => connection !== null),
})

// The LATEST planning end of the day, never the last connection's:
// `planningPeriodEnd` belongs to one service, and a regional train
// on a construction timetable ends its period weeks before the ICE
// beside it. Taken as the sales horizon, that day locked both date
// controls of the form (user report, Samsung, 2026-09-08).
const latestPlanningEnd = (intervals: FareInterval[]): string | null =>
	intervals
		.flatMap(interval => interval.connections)
		.reduce<string | null>((latest, connection) => {
			const end = connection.lastBookableDay
			if (!end) {
				return latest
			}
			return latest === null || end > latest ? end : latest
		}, null)

const journeyOf = (journey: RawJourney, options: FareOptions): Connection | null => {
	if (options.deutschlandTicketOnly && journey.angebotsPreisKlasse === 'KLASSENMIX') {
		return null
	}
	return parseJourney(
		journey,
		amountOf(journey.angebotsPreis),
		bookingFirstClass(journey.angebotsPreisKlasse, options.firstClass),
		false,
		quotedClassOf(journey.angebotsPreisKlasse),
	)
}

const journeysOf = (journeys: RawJourney[] | undefined, options: FareOptions): Connection[] =>
	(journeys ?? [])
		.map(journey => journeyOf(journey, options))
		.filter((connection): connection is Connection => connection !== null)

const reservationPriceOf = (
	journeys: RawJourney[] | undefined, connection: Connection, options: FareOptions,
): number | null => {
	const prices = (journeys ?? [])
		.map(journey => reservationFee(journey, connection, options.firstClass))
		.filter((price): price is number => price !== null)
	const unique = [...new Set(prices)]
	return unique.length === 1 ? unique[0] : null
}

const fetchStations = async (call: DbCall, query: string, limit: number): Promise<Station[]> => {
	// Hand-built rather than URLSearchParams: this module is also loaded
	// in the Background Runner, whose JS engine ships only a small subset
	// of Web APIs.
	const params = `suchbegriff=${encodeURIComponent(query)}&typ=ALL&limit=${encodeURIComponent(String(limit))}`
	const results = await call(`${LOCATIONS_ENDPOINT}?${params}`)
	// A bot check can answer 200 with something else; that is a failure,
	// not "no station", so the caller can try the other backend.
	if (!Array.isArray(results)) {
		throw new TypeError(`${LOCATIONS_ENDPOINT} -> no station list`)
	}
	return (results as RawLocation[]).map(stationOf)
}

const fetchDayFares = async (
	call: DbCall, from: string, to: string, isoDay: string, options: FareOptions,
): Promise<DayFares> => {
	const body = fareRequestBody(from, to, `${isoDay}T00:00:00`, options)
	const data = await call(BESTPRICE_ENDPOINT, 'POST', body) as {
		intervalle?: RawInterval[]
		nachrichten?: RawMessage[]
	}
	const intervals = withoutUnconfirmedFlixHeadlines((data.intervalle ?? []).map(interval => intervalOf(interval, options)))
	return { isoDay, messages: messagesOf(data.nachrichten), intervals, lastBookableDay: latestPlanningEnd(intervals) }
}

const fetchJourneyPage = async (
	call: DbCall, body: string, later: string | null, options: FareOptions,
): Promise<{ connections: Connection[], later: string | null }> => {
	const request = later === null
		? body
		: JSON.stringify({ ...JSON.parse(body), pagingReference: later })
	const data = await call(JOURNEYS_ENDPOINT, 'POST', request) as {
		verbindungen?: RawJourney[]
		verbindungReference?: { later?: string }
	}
	return {
		connections: journeysOf(data.verbindungen, options),
		later: data.verbindungReference?.later ?? null,
	}
}

const fetchRecon = async (call: DbCall, body: string): Promise<RawJourney[] | undefined> => {
	const data = await call(RECON_ENDPOINT, 'POST', body) as { verbindungen?: RawJourney[] }
	return data.verbindungen
}

const fetchReservationPrice = async (
	call: DbCall, connection: Connection, options: FareOptions,
): Promise<number | null> => {
	const body = reservationRequestBody(connection, options)
	if (!body) {
		return null
	}
	return reservationPriceOf(await fetchRecon(call, body), connection, options)
}

const fetchSharedJourney = async (
	call: DbCall, sharedText: string, options: FareOptions,
): Promise<Connection | null> => {
	const id = sharedJourneyId(sharedText)
	if (!id) {
		return null
	}
	const shared = await call(`${SHARED_JOURNEY_ENDPOINT}/${id}`) as {
		hinfahrtRecon?: string
		hinfahrtDatum?: string
	}
	if (!shared.hinfahrtRecon || !shared.hinfahrtDatum) {
		return null
	}
	const journeys = await fetchRecon(call, reconRequestBody(shared.hinfahrtRecon, shared.hinfahrtDatum, options))
	return journeysOf(journeys, options)[0] ?? null
}

export const createWebDbApi = (call: DbCall, transport: Transport): DbApi => ({
	locations: (query, { limit = 6 } = {}) => fetchStations(call, query, limit),
	bestPriceForDay: (from, to, isoDay, options) => fetchDayFares(call, from, to, isoDay, options),
	journeysAt: (from, to, isoDateTime, options, extras) => {
		const body = fareRequestBody(from, to, isoDateTime, options, extras)
		return followLaterPages(isoDateTime, later => fetchJourneyPage(call, body, later, options), extras)
	},
	fareLadder: async (refreshToken, isoDateTime, options) =>
		fareLadderOf(await quoteRecon(call, transport, refreshToken, isoDateTime, options), options),
	flixTicketQuote: async (token, at, options, expected) =>
		flixTicketQuoteOf(await quoteRecon(call, transport, token, at, options), at, options, expected),
	reservationPrice: (connection, options) => fetchReservationPrice(call, connection, options),
	journeyFromShare: (sharedText, options) => fetchSharedJourney(call, sharedText, options),
})

const quoteRecon = (
	call: DbCall, transport: Transport, token: string, at: string, options: FareOptions,
): Promise<RawJourney[]> => cachedWebRecon(transport, token, at, options, async () =>
	await fetchRecon(call, reconRequestBody(token, at, options)) ?? [])
