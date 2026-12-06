// Deutschlandticket awareness.
//
// Two distinct things, both measured against int.bahn.de on 2026-08-05:
//
//   nurDeutschlandTicketVerbindungen  restricts results to journeys a
//                                     Deutschlandticket covers end to end.
//                                     Works on both fare endpoints.
//   deutschlandTicketVorhanden        prices only the part the ticket does not
//                                     already cover, and sets hasTeilpreis.
//                                     Bad Toelz -> Hamburg fell from 108.92 to
//                                     89.99 EUR with it. Works on the journeys
//                                     endpoint ONLY - tagesbestpreis answers an
//                                     empty interval list plus a message saying
//                                     best-price search is not possible with
//                                     these settings.
//
// That asymmetry is why this is a day-detail feature rather than a calendar
// one: the month grid cannot carry a Deutschlandticket price, so claiming one
// there would be a lie. Here it costs exactly one request, on request.

import type { DbApi } from './db-api.js'
import { canConfirmDeutschlandTicketCoverage, deutschlandTicketCanCover } from './dticket-coverage.js'
import {
	canHoldTicket, holdsTicket, priceParty, withTicketsForAll, type PartyQuote,
} from './dticket-party.js'
import type { Connection, FareOptions } from './types.js'
import type { RequestPool } from './throttle.js'

export {
	canConfirmDeutschlandTicketCoverage,
	canRetainDeutschlandTicketCoverage,
	deutschlandTicketCanCover,
	leavesGermany,
	mixesDeutschlandTicketLegs,
	samePhysicalConnection,
	staysInGermany,
} from './dticket-coverage.js'

/**
 * Regular monthly price since 1 January 2026.
 * Checked 2026-08-18: https://www.bahn.de/faq/deutschlandticket-neuer-preis
 */
export const DEUTSCHLANDTICKET_MONTHLY_PRICE = 63

export interface DTicketPurchase {
	ticketsNeeded: number
	purchaseCost: number
	fareAfterPurchase: number
	total: number
	saving: number | null
	/**
	 * How many such trips in one month make the tickets cheaper than paying the
	 * regular fare each time; 1 means this trip alone. Null when the ticket
	 * saves nothing on this trip, so no number of trips pays it off.
	 */
	tripsToPayOff: number | null
}

/** Purchase figures for `missing` new tickets against the regular fare. */
const purchaseOf = (reference: number | null, fareAfterPurchase: number, missing: number): DTicketPurchase => {
	const purchaseCost = missing * DEUTSCHLANDTICKET_MONTHLY_PRICE
	const total = Number((fareAfterPurchase + purchaseCost).toFixed(2))
	const perTrip = reference === null ? 0 : Number((reference - fareAfterPurchase).toFixed(2))
	return {
		ticketsNeeded: missing,
		purchaseCost,
		fareAfterPurchase,
		total,
		saving: reference === null ? null : Number((reference - total).toFixed(2)),
		tripsToPayOff: perTrip > 0.01 ? Math.ceil(purchaseCost / perTrip - 1e-9) : null,
	}
}

export interface DTicketOffer {
	/** Cheapest journey once the ticket's own legs are deducted. */
	connection: Connection
	price: number
	/** What the same day costs without the ticket, for the comparison. */
	reference: number | null
	saving: number | null
	/** True when DB itself flagged the fare as covering only part of the trip. */
	partial: boolean
	/** True when the selected connection is covered end to end for every holder. */
	covered: boolean
	/**
	 * What buying tickets for the travellers still without one would cost for
	 * this trip. Only ever set for a party in which somebody already holds one.
	 */
	purchase: DTicketPurchase | null
}

/** The reference fare without the ticket: DB's own D-Ticket reference when it sent one. */
const referencePriceOf = (selected: Connection): number | null => {
	if (selected.deutschlandTicketReferencePrice === undefined) {
		return selected.price
	}
	return selected.deutschlandTicketReferencePrice
}

/** One selected connection between two stations, priced for the party in `options`. */
export interface DTicketConnectionRequest {
	api: DbApi
	from: string
	to: string
	selected: Connection
	options: FareOptions
	/** The session pool every foreground DB request goes through, when the caller holds one. */
	pool?: RequestPool
}

const partyQuoteOf = (
	{ api, pool, from, to, selected }: DTicketConnectionRequest, options: FareOptions,
): PartyQuote => ({ api, pool, from, to, selected, options })

/** The exact selected connection priced for each traveller's own D-Ticket state. */
export const deutschlandTicketOfferForConnection = async (
	request: DTicketConnectionRequest,
	{ includePurchase = false }: { includePurchase?: boolean } = {},
): Promise<DTicketOffer | null> => {
	const { selected, options } = request
	const hasHolder = options.travellers.some(holdsTicket)
	const actual = !hasHolder && typeof selected.price === 'number' && !selected.hasPartialPrice
		? { price: selected.price, covered: false }
		: await priceParty(partyQuoteOf(request, options))
	if (!actual) {
		return null
	}
	const reference = referencePriceOf(selected)
	const missing = options.travellers.filter(traveller =>
		canHoldTicket(traveller) && !holdsTicket(traveller)).length
	let purchase: DTicketPurchase | null = null
	// The purchase hint completes a party that already holds a ticket. A party
	// with every box unticked did not ask about the Deutschlandticket at all, and
	// answering anyway put "D-Ticket kaufen ... lohnt sich nicht" first on a
	// summary nobody wanted it on (report, 2026-08-27).
	if (includePurchase && hasHolder && missing > 0) {
		const hypothetical = await priceParty(partyQuoteOf(request, withTicketsForAll(options)))
		if (hypothetical) {
			purchase = purchaseOf(reference, hypothetical.price, missing)
		}
	}
	return {
		connection: selected,
		price: actual.price,
		reference,
		saving: reference === null ? null : Number((reference - actual.price).toFixed(2)),
		partial: false,
		covered: actual.covered,
		purchase,
	}
}

/**
 * Whether buying Deutschlandtickets would pay off for a party that holds none
 * (Entwurf 1a, 2026-09-29): a traveller from Luxembourg asked to see at once
 * whether a monthly ticket beats paying this fare. Asked only on the
 * traveller's tap, never with the summary - an unasked "lohnt sich nicht" at
 * the top of the summary was the 2026-08-27 complaint. Null when the selected
 * fare is incomplete or the ticket price cannot be established.
 */
export const deutschlandTicketPurchaseForConnection = async (
	request: DTicketConnectionRequest,
): Promise<DTicketPurchase | null> => {
	const { selected, options } = request
	if (typeof selected.price !== 'number' || selected.hasPartialPrice) {
		return null
	}
	const missing = options.travellers.filter(traveller => canHoldTicket(traveller) && !holdsTicket(traveller)).length
	if (missing === 0) {
		return null
	}
	const hypothetical = await priceParty(partyQuoteOf(request, withTicketsForAll(options)))
	if (!hypothetical) {
		return null
	}
	const reference = selected.deutschlandTicketReferencePrice ?? selected.price
	return purchaseOf(reference, hypothetical.price, missing)
}

/** One day between two stations, with the regular fare the caller already scanned. */
export interface DTicketDayRequest {
	from: string
	to: string
	isoDateTime: string
	options: FareOptions
	reference: number | null
}

/**
 * The price a Deutschlandticket holder actually pays for one day.
 *
 * `reference` is passed in rather than fetched: the caller already scanned the
 * day, and spending a second request to re-learn a number we hold would break
 * the budget rule for no gain.
 */
export const deutschlandTicketOffer = async (
	api: DbApi,
	{ from, to, isoDateTime, options, reference }: DTicketDayRequest,
): Promise<DTicketOffer | null> => {
	const journeys = await api.journeysAt(from, to, isoDateTime, options, { deutschlandTicketOwned: true })
	const priced = journeys.filter((journey): journey is Connection & { price: number } =>
		typeof journey.price === 'number')
	if (priced.length === 0) {
		return null
	}

	const best = priced.reduce((a, b) => (a.price <= b.price ? a : b), priced[0])
	const price = best.price
	return {
		connection: best,
		price,
		reference,
		saving: reference === null ? null : Number((reference - price).toFixed(2)),
		partial: best.hasPartialPrice,
		covered: false,
		purchase: null,
	}
}

/**
 * The cheapest journey a Deutschlandticket covers outright, i.e. the "no extra
 * fare at all" option. `price` on the returned connection is what someone
 * WITHOUT the ticket would pay for the same regional journey, which is exactly
 * the number that makes the ticket look worth its monthly fee.
 */
export const coveredByDeutschlandTicket = async (
	api: DbApi,
	from: string,
	to: string,
	isoDateTime: string,
	options: FareOptions,
): Promise<Connection | null> => {
	if (!deutschlandTicketCanCover(options.products, from, to)) {
		return null
	}
	const journeys = await api.journeysAt(from, to, isoDateTime, {
		...options,
		deutschlandTicketOnly: true,
	})
	const confirmed = journeys.filter(journey =>
		canConfirmDeutschlandTicketCoverage(journey, null))
	if (confirmed.length === 0) {
		return null
	}
	// Fastest, not cheapest: every one of these costs the holder nothing, so the
	// only axis left to optimise is time.
	return confirmed.reduce((a, b) => (a.durationMs <= b.durationMs ? a : b), confirmed[0])
}
