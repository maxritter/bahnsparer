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
import { uicCountry } from './provider-network.js'
import { REGIONAL_PRODUCTS, type Connection, type FareOptions, type Leg, type ProductKey } from './types.js'
import type { RequestPool } from './throttle.js'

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

const sameInstant = (left: string, right: string): boolean =>
	left === right || new Date(left).getTime() === new Date(right).getTime()

const COVERED_PRODUCTS = new Set<string>([
	...REGIONAL_PRODUCTS,
	// DB returns this response category for rail-replacement buses even though
	// the request-side product switch is BUS.
	'ERSATZVERKEHR',
])

const POSSIBLE_ALIAS_PRODUCTS = new Set<string>([
	...COVERED_PRODUCTS,
	// Some explicitly approved long-distance trains are exposed twice by DB,
	// e.g. as IC 1184 and RE 51184. ICE requires the verified section below.
	'EC_IC',
	'IR',
])

// All IC/ICE on this section accept the D-Ticket in second class. Checked
// 2026-10-01: https://www.bahn.de/service/informationen-buchung/nahverkehrsfreigabe
// EVA ids and the four stops were read from the actual Navigator response for
// ICE 1532 on 2026-10-09. A through leg beyond this section is NOT covered.
const COASTAL_SECTION = new Set(['8010304', '8012763', '8010355', '8010338'])
const withinCoastalSection = (from: string | null, to: string | null): boolean =>
	from !== null && to !== null && from !== to &&
	COASTAL_SECTION.has(from) && COASTAL_SECTION.has(to)

const releasedLongDistanceLeg = (leg: Leg): boolean =>
	(leg.product === 'ICE' || leg.product === 'EC_IC') &&
	withinCoastalSection(leg.fromExtId, leg.toExtId)

const stationId = (location: string | undefined): string | null =>
	location?.match(/(?:^|@)L=(\d{7})(?:@|$)/)?.[1] ??
	(location && /^\d{7}$/.test(location) ? location : null)

/**
 * The connection mixes trains the ticket covers with ones it does not - the
 * RE to the ICE. DB then prices only the uncovered part, and the summary can
 * say so instead of "deckt diese Zuege nicht" (2026-09-06).
 */
export const mixesDeutschlandTicketLegs = (connection: Connection): boolean => {
	const trains = connection.legs.filter(leg => leg.product !== 'WALK')
	return trains.some(leg => COVERED_PRODUCTS.has(leg.product)) &&
		trains.some(leg => !COVERED_PRODUCTS.has(leg.product))
}

/**
 * Whether a restricted request can possibly come back with covered journeys.
 *
 * DB IGNORES `nurDeutschlandTicketVerbindungen` when the product selection
 * excludes every normally covered category outside a verified release. Measured 2026-08-20, Muenchen Hbf
 * -> Duesseldorf Hbf with `produktgattungen: ['ICE']`, `maxUmstiege: 0` and the
 * flag set: twenty ICE journeys came back, every `abPreis` null, alongside
 * "Fuer Ihre Anfrage kann an dieser Stelle kein Preis angezeigt werden".
 *
 * Before 1.3.0 the merge trusted that response and relabelled every one of
 * those ICEs as covered at 0,00 EUR - the exact screenshot a traveller sent on
 * 2026-08-19, "nur ICE, nur direkt, mit D-Ticket". The leg check in
 * `canConfirmDeutschlandTicketCoverage` now rejects all of them, which is the
 * correctness fix; this is the other half, because a request whose every answer
 * is rejected in advance is a guaranteed-empty round trip against a
 * rate-limited API - one per opened day.
 *
 * An empty selection resolves to ICE, exactly as `fareRequestBody` resolves it.
 */
export const deutschlandTicketCanCover = (products: ProductKey[], from?: string, to?: string): boolean =>
	products.length > 0 && (
		products.some(product => COVERED_PRODUCTS.has(product)) ||
		(products.some(product => product === 'ICE' || product === 'EC_IC') &&
			withinCoastalSection(stationId(from), stationId(to)))
	)

const productsAre = (connection: Connection, allowed: Set<string>): boolean => {
	const legs = connection.legs.filter(leg => leg.product !== 'WALK')
	return legs.length > 0 && legs.every(leg => allowed.has(leg.product) || releasedLongDistanceLeg(leg))
}

const GERMANY = 'DE'

/**
 * The country of one leg end, or null when DB named no code for that stop.
 *
 * Two independent codes say the same thing, and either will do: the nine-digit
 * international code, and DB's own seven-digit station id, whose first two
 * digits ARE the UIC country. Measured 2026-09-08 on int.bahn.de: Herrenberg is
 * 8002785 / 008029394 and Praha hl.n. is 5400014 / 005457076, so 80 and 54 fall
 * out of both. The Vendo fare path sends no international code at all, which is
 * why the station id is read as well rather than instead.
 */
const endpointCountry = (uic: string | null, extId: string | null): string | null => {
	if (uic && /^\d{9}$/.test(uic)) return uicCountry(uic)
	return extId && /^\d{7}$/.test(extId) ? uicCountry(`00${extId}`) : null
}

const germanEnd = (uic: string | null, extId: string | null): boolean =>
	endpointCountry(uic, extId) === GERMANY

const notForeignEnd = (uic: string | null, extId: string | null): boolean => {
	const country = endpointCountry(uic, extId)
	return country === null || country === GERMANY
}

const trains = (connection: Connection): Leg[] =>
	connection.legs.filter(leg => leg.product !== 'WALK')

/**
 * Whether the whole journey runs inside Germany.
 *
 * A Deutschlandticket stops at the border, and the train products do not: a
 * Dresden - Praha run is REGIONAL on both sides of it. Reported through a Play
 * review of 1.15.0, where Berlin -> Prag was shown as covered at 0,00 EUR and
 * bahn.de then charged the full fare.
 *
 * The two ends the traveller searched for must be positively German. An
 * INTERMEDIATE stop that names no country does not veto: a covered journey is
 * made of exactly the trams and buses whose stops do not all carry a station
 * id, and treating those as suspect would drop the feature's own main case.
 * Anything positively outside Germany does veto, wherever it sits.
 */
export const staysInGermany = (connection: Connection): boolean => {
	const legs = trains(connection)
	const first = legs[0]
	const last = legs[legs.length - 1]
	if (!first || !last) return false
	if (!germanEnd(first.fromUic, first.fromExtId) || !germanEnd(last.toUic, last.toExtId)) return false
	return legs.every(leg =>
		notForeignEnd(leg.fromUic, leg.fromExtId) && notForeignEnd(leg.toUic, leg.toExtId))
}

/**
 * A journey that starts in Germany and leaves it - the D-Ticket case the
 * border guard denies as a whole, where DB then prices only the foreign rest
 * (`deutschlandTicketVorhanden`). The summary names that rest as "bis zur
 * Grenze", never as a covered journey (tariftagebuch, 2026-08-21).
 */
export const leavesGermany = (connection: Connection): boolean => {
	const legs = trains(connection)
	const first = legs[0]
	if (!first || !germanEnd(first.fromUic, first.fromExtId)) return false
	return !staysInGermany(connection)
}

/**
 * The same physical journey, independent of DB's product label.
 *
 * On Nahverkehrsfreigaben DB can return one train twice, for example as both
 * IC 2388 and RE 52388. Comparing the labels would miss the confirmed covered
 * journey even though departure, arrival and every physical leg are identical.
 */
export const samePhysicalConnection = (left: Connection, right: Connection): boolean => {
	if (!sameInstant(left.departure, right.departure) ||
		!sameInstant(left.arrival, right.arrival) || left.changes !== right.changes) return false
	const leftLegs = left.legs.filter(leg => leg.product !== 'WALK')
	const rightLegs = right.legs.filter(leg => leg.product !== 'WALK')
	if (leftLegs.length !== rightLegs.length) return false
	return leftLegs.every((leg, index) => {
		const other = rightLegs[index]
		return other !== undefined && leg.from === other.from && leg.to === other.to &&
			sameInstant(leg.departure, other.departure) && sameInstant(leg.arrival, other.arrival)
	})
}

/**
 * Whether a restricted DB result is strong enough evidence for zero fare.
 *
 * This is deliberately fail-closed. The endpoint flag alone is not trusted:
 * every returned leg must itself be a covered product, and a matching ordinary
 * journey may only differ through DB's known IC/RE product alias. In particular,
 * ICE is accepted only within the officially verified Rostock-Stralsund section.
 * Other ICE or unknown legs invalidate the connection, as do foreign endpoints.
 */
export const canConfirmDeutschlandTicketCoverage = (
	restricted: Connection,
	ordinary: Connection | null,
): boolean =>
	restricted.firstClass !== true && !restricted.hasPartialPrice &&
	productsAre(restricted, COVERED_PRODUCTS) &&
	staysInGermany(restricted) &&
	(ordinary === null || (
		samePhysicalConnection(restricted, ordinary) &&
		productsAre(ordinary, POSSIBLE_ALIAS_PRODUCTS)
	))

/** Whether a previously confirmed row can be retained while its probe reloads. */
export const canRetainDeutschlandTicketCoverage = (connection: Connection): boolean =>
	productsAre(connection, POSSIBLE_ALIAS_PRODUCTS) && staysInGermany(connection)

const exact = (journeys: Connection[], selected: Connection): Connection | null =>
	journeys.find(journey => samePhysicalConnection(journey, selected)) ?? null

const request = <T>(pool: RequestPool | undefined, task: () => Promise<T>): Promise<T> =>
	pool ? pool.run(task) : task()

const priceParty = async (
	api: DbApi,
	pool: RequestPool | undefined,
	from: string,
	to: string,
	selected: Connection,
	options: FareOptions,
): Promise<{ price: number, covered: boolean } | null> => {
	const holders = options.travellers.filter(traveller => traveller.deutschlandTicket === true)
	const others = options.travellers.filter(traveller => traveller.deutschlandTicket !== true)
	let total = 0
	let covered = holders.length > 0

	if (holders.length > 0) {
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
		if (!baseCovered || options.firstClass) {
			covered = false
			const remainder = exact(await request(pool, () => api.journeysAt(
				from, to, selected.departure,
				{ ...options, travellers: holders, deutschlandTicketOnly: false },
				{ deutschlandTicketOwned: true },
			)), selected)
			if (typeof remainder?.price !== 'number') return null
			total += remainder.price
		}
	}

	if (others.length > 0) {
		const ordinary = exact(await request(pool, () => api.journeysAt(
			from, to, selected.departure,
			{ ...options, travellers: others, deutschlandTicketOnly: false },
		)), selected)
		if (typeof ordinary?.price !== 'number' || ordinary.hasPartialPrice) return null
		total += ordinary.price
	}

	return { price: Number(total.toFixed(2)), covered }
}

/** The exact selected connection priced for each traveller's own D-Ticket state. */
export const deutschlandTicketOfferForConnection = async (
	api: DbApi,
	from: string,
	to: string,
	selected: Connection,
	options: FareOptions,
	pool?: RequestPool,
	{ includePurchase = false }: { includePurchase?: boolean } = {},
): Promise<DTicketOffer | null> => {
	const hasHolder = options.travellers.some(traveller => traveller.deutschlandTicket === true)
	const actual = !hasHolder && typeof selected.price === 'number' && !selected.hasPartialPrice
		? { price: selected.price, covered: false }
		: await priceParty(api, pool, from, to, selected, options)
	if (!actual) return null
	const reference = selected.deutschlandTicketReferencePrice !== undefined
		? selected.deutschlandTicketReferencePrice
		: selected.price
	const missing = options.travellers.filter(traveller =>
		traveller.type !== 'HUND' && traveller.type !== 'KLEINKIND' &&
		traveller.deutschlandTicket !== true).length
	let purchase: DTicketPurchase | null = null
	// The purchase hint completes a party that already holds a ticket. A party
	// with every box unticked did not ask about the Deutschlandticket at all, and
	// answering anyway put "D-Ticket kaufen ... lohnt sich nicht" first on a
	// summary nobody wanted it on (report, 2026-08-27).
	if (includePurchase && hasHolder && missing > 0) {
		const withTickets: FareOptions = {
			...options,
			travellers: options.travellers.map(traveller => ({
				...traveller,
				deutschlandTicket: traveller.type === 'HUND' || traveller.type === 'KLEINKIND'
					? false
					: true,
			})),
		}
		const hypothetical = await priceParty(api, pool, from, to, selected, withTickets)
		if (hypothetical) purchase = purchaseOf(reference, hypothetical.price, missing)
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
	api: DbApi,
	from: string,
	to: string,
	selected: Connection,
	options: FareOptions,
	pool?: RequestPool,
): Promise<DTicketPurchase | null> => {
	if (typeof selected.price !== 'number' || selected.hasPartialPrice) return null
	const capable = (traveller: FareOptions['travellers'][number]): boolean =>
		traveller.type !== 'HUND' && traveller.type !== 'KLEINKIND'
	const missing = options.travellers.filter(traveller => capable(traveller) && traveller.deutschlandTicket !== true).length
	if (missing === 0) return null
	const withTickets: FareOptions = {
		...options,
		travellers: options.travellers.map(traveller => ({ ...traveller, deutschlandTicket: capable(traveller) })),
	}
	const hypothetical = await priceParty(api, pool, from, to, selected, withTickets)
	if (!hypothetical) return null
	const reference = selected.deutschlandTicketReferencePrice ?? selected.price
	return purchaseOf(reference, hypothetical.price, missing)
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
	from: string,
	to: string,
	isoDateTime: string,
	options: FareOptions,
	reference: number | null,
): Promise<DTicketOffer | null> => {
	const journeys = await api.journeysAt(from, to, isoDateTime, options, { deutschlandTicketOwned: true })
	const priced = journeys.filter(journey => typeof journey.price === 'number')
	if (priced.length === 0) return null

	const best = priced.reduce((a, b) => ((a.price as number) <= (b.price as number) ? a : b), priced[0])
	const price = best.price as number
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
	if (!deutschlandTicketCanCover(options.products, from, to)) return null
	const journeys = await api.journeysAt(from, to, isoDateTime, {
		...options,
		deutschlandTicketOnly: true,
	})
	const confirmed = journeys.filter(journey =>
		canConfirmDeutschlandTicketCoverage(journey, null))
	if (confirmed.length === 0) return null
	// Fastest, not cheapest: every one of these costs the holder nothing, so the
	// only axis left to optimise is time.
	return confirmed.reduce((a, b) => (a.durationMs <= b.durationMs ? a : b), confirmed[0])
}
