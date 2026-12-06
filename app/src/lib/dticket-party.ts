// Prices one selected connection for a mixed party: travellers who hold a
// Deutschlandticket pay only what it does not cover, the others the ordinary
// fare. Split from dticket.ts, which builds the offers on top of it.

import type { DbApi } from './db-api.js'
import {
	canConfirmDeutschlandTicketCoverage,
	canRetainDeutschlandTicketCoverage,
	deutschlandTicketCanCover,
	samePhysicalConnection,
} from './dticket-coverage.js'
import type { Connection, FareOptions, Traveller } from './types.js'
import type { RequestPool } from './throttle.js'

const exact = (journeys: Connection[], selected: Connection): Connection | null =>
	journeys.find(journey => samePhysicalConnection(journey, selected)) ?? null

const request = <T>(pool: RequestPool | undefined, task: () => Promise<T>): Promise<T> =>
	pool ? pool.run(task) : task()

export interface PartyQuote {
	api: DbApi
	pool: RequestPool | undefined
	from: string
	to: string
	selected: Connection
	options: FareOptions
}

export const holdsTicket = (traveller: Traveller): boolean => traveller.deutschlandTicket === true

/**
 * What the travellers who hold a Deutschlandticket pay: zero when DB confirms
 * coverage, otherwise DB's exact remainder price. Null when no remainder price
 * could be established.
 */
const priceHolders = async (
	{ api, pool, from, to, selected, options }: PartyQuote,
	holders: Traveller[],
): Promise<{ price: number, covered: boolean } | null> => {
	// A Deutschlandticket is the second-class base fare even when the selected
	// connection is first class. Only the restricted coverage probe lowers the
	// class; if it does not cover the journey, the remainder must still be priced
	// in the class the traveller selected.
	const holderOptions = {
		...options,
		travellers: holders,
		firstClass: false,
		deutschlandTicketOnly: true,
	}
	// Not asked at all when the product selection rules coverage out; the
	// answer would be rejected whatever came back. The selected journey must be
	// capable of coverage too: an unreleased ICE, unknown product or foreign endpoint
	// settles that it cannot be free end to end, so go straight to DB's exact
	// remainder price. IC/IR stay eligible because DB can expose an approved
	// long-distance train again as a covered RE alias. Apart from saving one
	// request, this keeps a failed redundant coverage probe from hiding the
	// Teilstreckenpreis the following request can still return.
	const restricted = canRetainDeutschlandTicketCoverage(selected) &&
		deutschlandTicketCanCover(options.products, from, to)
		? await request(pool, () => api.journeysAt(from, to, selected.departure, holderOptions))
		: []
	const restrictedMatch = exact(restricted, selected)
	const baseCovered = restrictedMatch !== null &&
		canConfirmDeutschlandTicketCoverage(restrictedMatch, selected)
	// First class is never included in the Deutschlandticket. Even when the
	// restricted response proves that its second-class base is covered, price the
	// selected first-class remainder with `deutschlandTicketVorhanden`.
	if (baseCovered && !options.firstClass) {
		return { price: 0, covered: true }
	}
	const remainder = exact(await request(pool, () => api.journeysAt(
		from, to, selected.departure,
		{ ...options, travellers: holders, deutschlandTicketOnly: false },
		{ deutschlandTicketOwned: true },
	)), selected)
	if (typeof remainder?.price !== 'number') {
		return null
	}
	return { price: remainder.price, covered: false }
}

/** What the travellers without a Deutschlandticket pay; null without a complete fare. */
const priceOthers = async (
	{ api, pool, from, to, selected, options }: PartyQuote,
	others: Traveller[],
): Promise<number | null> => {
	const ordinary = exact(await request(pool, () => api.journeysAt(
		from, to, selected.departure,
		{ ...options, travellers: others, deutschlandTicketOnly: false },
	)), selected)
	if (typeof ordinary?.price !== 'number' || ordinary.hasPartialPrice) {
		return null
	}
	return ordinary.price
}

export const priceParty = async (quote: PartyQuote): Promise<{ price: number, covered: boolean } | null> => {
	const { travellers } = quote.options
	const holders = travellers.filter(holdsTicket)
	const others = travellers.filter(traveller => !holdsTicket(traveller))
	let total = 0
	let covered = false

	if (holders.length > 0) {
		const holderPrice = await priceHolders(quote, holders)
		if (!holderPrice) {
			return null
		}
		total += holderPrice.price
		covered = holderPrice.covered
	}

	if (others.length > 0) {
		const othersPrice = await priceOthers(quote, others)
		if (othersPrice === null) {
			return null
		}
		total += othersPrice
	}

	return { price: Number(total.toFixed(2)), covered }
}

/** Every traveller who can hold a Deutschlandticket; dogs and infants cannot. */
export const canHoldTicket = (traveller: Traveller): boolean =>
	traveller.type !== 'HUND' && traveller.type !== 'KLEINKIND'

/** The same party with a Deutschlandticket for everyone who can hold one. */
export const withTicketsForAll = (options: FareOptions): FareOptions => ({
	...options,
	travellers: options.travellers.map(traveller => ({ ...traveller, deutschlandTicket: canHoldTicket(traveller) })),
})
