// Request bodies for int.bahn.de's fare endpoints. Split from db-api.ts, which
// re-exports the public builders.

import type { LaterPages } from './journey-pages.js'
import type { BahnCard, Connection, FareOptions, ProductKey, Traveller } from './types.js'

export const DB_ORIGIN = 'https://int.bahn.de'
export const LOCATIONS_ENDPOINT = `${DB_ORIGIN}/web/api/reiseloesung/orte`
export const BESTPRICE_ENDPOINT = `${DB_ORIGIN}/web/api/angebote/tagesbestpreis`
export const JOURNEYS_ENDPOINT = `${DB_ORIGIN}/web/api/angebote/fahrplan`

export const jsonHeaders = (): Record<string, string> => ({
	Accept: 'application/json',
	'Accept-Language': 'de',
	'Content-Type': 'application/json; charset=UTF-8',
})

// bahn.de sends the short location identifier, without the volatile "@p=<ts>"
// and "@i=<id>" markers the locations endpoints append. int.bahn.de appends both
// together as a suffix; the Vendo nearby endpoint appends "@i=" WITHOUT "@p=", so
// the two markers are stripped independently rather than as a fixed pair - the
// old anchored "@p=..@i=..@$" regex left the Vendo "@i=" in place, which then did
// not match the id int.bahn.de expects in a fare request (measured 2026-08-12).
export const toShortLid = (id: string): string =>
	id.replaceAll(/@p=\d+/g, '').replaceAll(/@i=[^@]*/g, '')

/** API discount code and the class the card was bought for (from DB stammdaten). */
const BAHNCARD_CODES: Record<BahnCard, { art: string, klasse: 'KLASSE_1' | 'KLASSE_2' | 'KLASSENLOS' }> = {
	BC25_2: { art: 'BAHNCARD25', klasse: 'KLASSE_2' },
	BC25_1: { art: 'BAHNCARD25', klasse: 'KLASSE_1' },
	BC50_2: { art: 'BAHNCARD50', klasse: 'KLASSE_2' },
	BC50_1: { art: 'BAHNCARD50', klasse: 'KLASSE_1' },
	BCB25_2: { art: 'BAHNCARDBUSINESS25', klasse: 'KLASSE_2' },
	BCB25_1: { art: 'BAHNCARDBUSINESS25', klasse: 'KLASSE_1' },
	BCB50_2: { art: 'BAHNCARDBUSINESS50', klasse: 'KLASSE_2' },
	BCB50_1: { art: 'BAHNCARDBUSINESS50', klasse: 'KLASSE_1' },
	VC_AT: { art: 'A-VORTEILSCARD', klasse: 'KLASSENLOS' },
	KTO_AT: { art: 'KLIMATICKET_OE', klasse: 'KLASSE_2' },
	HT_CH: { art: 'CH-HALBTAXABO_OHNE_RAILPLUS', klasse: 'KLASSENLOS' },
	GA_CH_2: { art: 'CH-GENERAL-ABONNEMENT', klasse: 'KLASSE_2' },
	GA_CH_1: { art: 'CH-GENERAL-ABONNEMENT', klasse: 'KLASSE_1' },
	NS40_NL: { art: 'NL-40_OHNE_RAILPLUS', klasse: 'KLASSENLOS' },
	NS100_NL: { art: 'NL-100', klasse: 'KLASSENLOS' },
}

interface RequestTraveller {
	typ: string
	ermaessigungen: Array<{ art: string, klasse: string }>
	alter: string[]
	anzahl: number
}

/**
 * Collapses one entry per person into DB's grouped `reisende` shape.
 *
 * bahn.de groups identical travellers with an `anzahl` count, and the API
 * prices a group of two adults as exactly twice one adult - so the grouping is
 * a faithful encoding, not an approximation.
 */
export const groupTravellers = (travellers: Traveller[]): RequestTraveller[] => {
	const order: string[] = []
	const groups: Record<string, RequestTraveller> = {}
	for (const traveller of travellers) {
		const key = `${traveller.type}|${traveller.bahncard ?? ''}`
		if (!groups[key]) {
			const card = traveller.bahncard ? BAHNCARD_CODES[traveller.bahncard] : null
			groups[key] = {
				typ: traveller.type === 'KIND' ? 'FAMILIENKIND' : traveller.type,
				ermaessigungen: [card
					? { art: card.art, klasse: card.klasse }
					: { art: 'KEINE_ERMAESSIGUNG', klasse: 'KLASSENLOS' }],
				alter: [],
				anzahl: 0,
			}
			order.push(key)
		}
		groups[key].anzahl++
	}
	return order.map(key => groups[key])
}

export interface FareRequestExtras {
	/**
	 * Price only the part a Deutschlandticket does not already cover. Verified
	 * to work on the journeys endpoint only - tagesbestpreis answers an empty
	 * interval list plus an explanatory message.
	 */
	deutschlandTicketOwned?: boolean
}

/** Options for `journeysAt`: request extras plus today's later pages. */
export type JourneyRequestExtras = FareRequestExtras & LaterPages

/** Shared request body for both fare endpoints, so they cannot drift apart. */
export const fareRequestBody = (
	from: string,
	to: string,
	isoDateTime: string,
	options: FareOptions,
	extras: FareRequestExtras = {},
): string => {
	const travelClass = options.firstClass ? 'KLASSE_1' : 'KLASSE_2'
	const products: ProductKey[] = options.products.length ? options.products : ['ICE']

	const body: Record<string, unknown> = {
		abfahrtsHalt: from,
		anfrageZeitpunkt: isoDateTime,
		ankunftsHalt: to,
		ankunftSuche: options.arriveBy ? 'ANKUNFT' : 'ABFAHRT',
		klasse: travelClass,
		produktgattungen: products,
		reisende: groupTravellers(options.travellers),
		schnelleVerbindungen: true,
		autonomeReservierungOnly: false,
		bikeCarriage: options.bikeCarriage,
		reservierungsKontingenteVorhanden: false,
		nurDeutschlandTicketVerbindungen: options.deutschlandTicketOnly,
		deutschlandTicketVorhanden: extras.deutschlandTicketOwned === true,
	}

	// Only sent when set: DB treats an absent key as "no constraint", and
	// sending an explicit null is not the same thing. An empty `zwischenhalte`
	// array in particular must never be sent - bahn.de's own mapper returns
	// undefined for an empty via list.
	if (options.maxTransfers !== null) {
		body.maxUmstiege = options.maxTransfers
	}
	if (options.minTransferMinutes !== null) {
		body.minUmstiegszeit = options.minTransferMinutes
	}
	if (options.via.length > 0) {
		body.zwischenhalte = options.via.map(stop => (stop.dwellMinutes === null
			? { id: stop.id }
			: { id: stop.id, aufenthaltsdauer: stop.dwellMinutes }))
	}

	return JSON.stringify(body)
}

export const RECON_ENDPOINT = `${DB_ORIGIN}/web/api/angebote/recon`
export const SHARED_JOURNEY_ENDPOINT = `${DB_ORIGIN}/web/api/angebote/verbindung`

export const reconRequestBody = (refreshToken: string, isoDateTime: string, options: FareOptions): string =>
	JSON.stringify({
		ctxRecon: refreshToken,
		klasse: options.firstClass ? 'KLASSE_1' : 'KLASSE_2',
		reisende: groupTravellers(options.travellers),
		anfrageZeitpunkt: isoDateTime,
		reservierungsKontingenteVorhanden: false,
		deutschlandTicketVorhanden: false,
		nurDeutschlandTicketVerbindungen: false,
		autonomeReservierungOnly: false,
	})

export const reservationRequestBody = (connection: Connection, options: FareOptions): string | null => {
	if (!connection.refreshToken) {
		return null
	}
	return JSON.stringify({
		ctxRecon: connection.refreshToken,
		klasse: options.firstClass ? 'KLASSE_1' : 'KLASSE_2',
		// The provider comparison is explicitly per seat. Sending the search
		// party here would compare DB's group total with one provider seat.
		reisende: groupTravellers([{ type: 'ERWACHSENER', bahncard: null }]),
		anfrageZeitpunkt: connection.departure,
		reservierungsKontingenteVorhanden: true,
		deutschlandTicketVorhanden: false,
		nurDeutschlandTicketVerbindungen: false,
		autonomeReservierungOnly: true,
	})
}
