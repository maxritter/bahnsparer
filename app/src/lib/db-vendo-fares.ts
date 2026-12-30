// Fare fallback for DB Navigator's native Vendo API.
//
// The normal bahn.de web API remains the primary source. Akamai can reject its
// POST fare endpoints for an otherwise ordinary foreign network while the
// DB-Navigator host answers the equivalent request. This module keeps that
// fallback local-first: the device still talks directly to DB, with no
// Bahnsparer proxy or account.
import type { Meter } from './throttle.js'
import type { DbApi } from './db-api.js'
import { requestJson, retryOnceUnblocked, retryRateLimited, type JsonClient } from './db-api-call.js'
import { sameJourney, quoteRank } from './db-api-flix-quote.js'
import { objectOf, objectsOf, numberOf, textOf, type JsonObject } from './db-vendo-fares-json.js'
import { connectionOf, lastOf, locationOf, messageTexts } from './db-vendo-fares-journey.js'
import { fareOffersOf, vendoFlixFareOffersOf, vendoFlixTicketQuotesOf } from './db-vendo-fares-offers.js'
import { headersFor, reconBody, requestBody } from './db-vendo-fares-request.js'
import { followLaterPages } from './journey-pages.js'
import type { FlixTicketQuote } from './flix-ticket-quote.js'
import type { Connection, DayFares, FareInterval, FareOffer, FareOptions, Transport, TransportResponse } from './types.js'
import { fareQuoteItinerary } from './types.js'
import { hasFlixLeg, withoutUnconfirmedFlixHeadlines } from './flix-db-fares.js'
import { requestedBahnCardLabel } from './fare-bahncard.js'

const VENDO_BASE = 'https://app.services-bahn.de/mob'
const JOURNEY_MEDIA = 'application/x.db.vendo.mob.verbindungssuche.v9+json'
const LOCATION_MEDIA = 'application/x.db.vendo.mob.location.v3+json'
const SHARE_MEDIA = 'application/x.db.vendo.mob.verbindungteilen.v1+json'

const sharedId = (input: string): string | null => {
	const param = /vbid=([0-9a-fA-F-]{8,})/.exec(input)
	if (param?.[1]) {
		return param[1]
	}
	return (/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/.exec(input))?.[0] ?? null
}

type VendoCall = (path: string, media: string, method?: string, body?: string | null) => Promise<unknown>

const vendoBlocked = (response: TransportResponse): boolean =>
	response.status === 452 || response.body.includes('OPS_BLOCKED')

const intervalOf = (raw: JsonObject, firstClass: boolean): FareInterval => ({
	from: textOf(raw.intervallAb) ?? '',
	to: textOf(raw.intervallBis) ?? '',
	price: numberOf(objectOf(raw.angebotsPreis)?.betrag),
	isBest: raw.istBestpreis === true,
	partial: raw.istTeilpreis === true,
	connections: objectsOf(raw.verbindungen)
		.map(connection => connectionOf(connection, firstClass, { forcedPartial: raw.istTeilpreis === true }))
		.filter((connection): connection is Connection => connection !== null),
})

const dayFaresOf = (data: unknown, isoDay: string, firstClass: boolean): DayFares => {
	const root = objectOf(data) ?? {}
	const intervals = withoutUnconfirmedFlixHeadlines(
		objectsOf(root.tagesbestPreisIntervalle).map(raw => intervalOf(raw, firstClass)),
	)
	const bookableDays = intervals.flatMap(interval => interval.connections)
		.map(connection => connection.lastBookableDay)
		.filter((day): day is string => Boolean(day))
	return { isoDay, intervals, messages: messageTexts(root), lastBookableDay: lastOf(bookableDays) ?? null }
}

const withPagingContext = (body: string, later: string): string => {
	const parsed = JSON.parse(body) as { reiseHin: { wunsch: Record<string, unknown> } }
	parsed.reiseHin.wunsch.context = later
	return JSON.stringify(parsed)
}

const fareLadderOf = (data: unknown, options: FareOptions): FareOffer[] => {
	const root = objectOf(data)
	const connection = connectionOf(root, options.firstClass)
	if (connection?.cancelled) {
		return []
	}
	if (connection && hasFlixLeg(connection)) {
		return vendoFlixFareOffersOf(root, connection, options)
	}
	const itinerary = fareQuoteItinerary(connection)
	return fareOffersOf(root?.angebote).map(offer => ({
		...offer,
		...(offer.isBahnCardOffer || offer.bahncardSaving === null ? {} : {
			bahncardRequirement: requestedBahnCardLabel(options, offer.firstClass),
		}),
		regionalEvidence: offer.regionalEvidence ? {
			...offer.regionalEvidence, itinerary, partyKey: JSON.stringify(options.travellers),
		} : undefined,
	}))
}

const quoteMatchesClass = (quote: FlixTicketQuote, firstClass: boolean): boolean =>
	firstClass
		? quote.parts.some(part => part.firstClass)
		: !quote.mixedClass && quote.parts.every(part => !part.firstClass)

const matchesFlixQuoteTarget = (
	connection: Connection | null,
	at: string,
	expected: Connection | undefined,
): connection is Connection => {
	if (!connection || connection.cancelled || !hasFlixLeg(connection)) {
		return false
	}
	if (connection.departure.slice(0, 10) !== at.slice(0, 10)) {
		return false
	}
	return expected === undefined || sameJourney(expected, connection)
}

const vendoFlixQuoteOf = (
	data: unknown,
	at: string,
	options: FareOptions,
	expected?: Connection,
): FlixTicketQuote | null => {
	if (options.travellers.length === 0) {
		return null
	}
	const root = objectOf(data)
	const connection = connectionOf(root, options.firstClass)
	if (!matchesFlixQuoteTarget(connection, at, expected)) {
		return null
	}
	const quotes = vendoFlixTicketQuotesOf(root, connection)
		.filter(quote => quote.parts.some(part => part.issuer === 'FlixTrain') && quoteMatchesClass(quote, options.firstClass))
		.sort((left, right) => quoteRank(left) - quoteRank(right) || left.price - right.price)
	return quotes[0] ?? null
}

interface VendoFareApiOptions {
	transport: Transport
	meter?: Meter
	retries?: number
	/** Same stored-block recovery `createDbApi` takes; clears Cronet/WebView cookies once. */
	onBlocked?: () => Promise<boolean>
	/** Called after a real Vendo HTTP request returns a parsed 200/201 response. */
	onSuccess?: () => void
}

/** Create the runner-safe DB-Navigator fare client used after a web-API block. */
export const createVendoFareApi = ({
	transport,
	meter,
	retries = 3,
	onBlocked,
	onSuccess,
}: VendoFareApiOptions): DbApi => {
	const client: JsonClient = { transport, meter, isBlocked: vendoBlocked }
	const callOnce = async (
		path: string, media: string, method = 'GET', body: string | null = null,
	): Promise<unknown> => {
		const data = await requestJson(client, { url: `${VENDO_BASE}${path}`, method, headers: headersFor(media), body })
		onSuccess?.()
		return data
	}
	const call: VendoCall = (path, media, method, body) => retryRateLimited(
		() => retryOnceUnblocked(() => callOnce(path, media, method, body), onBlocked),
		retries,
		800,
	)

	return {
		async locations (query, { limit = 6 } = {}) {
			const result = await call(
				'/location/search',
				LOCATION_MEDIA,
				'POST',
				JSON.stringify({ locationTypes: ['ALL'], searchTerm: query }),
			)
			return objectsOf(result).slice(0, limit).map(locationOf)
		},

		async bestPriceForDay (from, to, isoDay, options) {
			const data = await call(
				'/angebote/tagesbestpreis',
				JOURNEY_MEDIA,
				'POST',
				requestBody(from, to, `${isoDay}T00:00:00`, options),
			)
			return dayFaresOf(data, isoDay, options.firstClass)
		},

		async journeysAt (from, to, isoDateTime, options, extras) {
			const body = requestBody(from, to, isoDateTime, options, extras)
			return followLaterPages(isoDateTime, async later => {
				// Vendo pages through `reiseHin.wunsch.context`, the value its own
				// answer names `spaeterContext` (measured 2026-09-29: 12:07-12:43,
				// then 13:08-13:41).
				const request = later === null ? body : withPagingContext(body, later)
				const root = objectOf(await call('/angebote/fahrplan', JOURNEY_MEDIA, 'POST', request))
				return {
					connections: objectsOf(root?.verbindungen)
						.map(connection => connectionOf(connection, options.firstClass, {
							deutschlandTicketOnly: options.deutschlandTicketOnly,
						}))
						.filter((connection): connection is Connection => connection !== null),
					later: textOf(root?.spaeterContext) ?? null,
				}
			}, extras)
		},

		async fareLadder (refreshToken, _isoDateTime, options) {
			const data = await call(
				'/angebote/recon',
				JOURNEY_MEDIA,
				'POST',
				reconBody(refreshToken, options),
			)
			return fareLadderOf(data, options)
		},

		async flixTicketQuote (refreshToken, isoDateTime, options, expected) {
			if (options.travellers.length === 0) {
				return null
			}
			const data = await call(
				'/angebote/recon',
				JOURNEY_MEDIA,
				'POST',
				reconBody(refreshToken, options),
			)
			return vendoFlixQuoteOf(data, isoDateTime, options, expected)
		},

		async reservationPrice () {
			// Vendo embeds reservation options inside every fare product. Returning
			// null is the fail-closed answer until its reservation-only request shape
			// is measured; a bundled/included seat must not become the comparison fee.
			return null
		},

		async journeyFromShare (sharedText, options) {
			const id = sharedId(sharedText)
			if (!id) {
				return null
			}
			const shared = objectOf(await call(
				`/angebote/verbindung/${encodeURIComponent(id)}`,
				SHARE_MEDIA,
			))
			const refreshToken = textOf(shared?.GH)
			if (!refreshToken) {
				return null
			}
			const data = await call(
				'/angebote/recon',
				JOURNEY_MEDIA,
				'POST',
				reconBody(refreshToken, options),
			)
			return connectionOf(data, options.firstClass)
		},
	}
}
