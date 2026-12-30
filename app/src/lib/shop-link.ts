// Deep links into bahn.de's booking flow.
//
// Bahnsparer never sells a ticket, so this hand-off IS the booking story: the
// traveller has to land on the same journey, priced the same way, one click
// from DB's own checkout. A link that drops the departure time, a BahnCard or
// one of two travellers shows a different price than the grid did, which reads
// as the app lying.
//
// Every parameter below was read off bahn.de itself by performing the search in
// a browser and inspecting the resulting URL - none of it is guessed:
//
//   hd    departure as Berlin WALL-CLOCK time, not an instant and not UTC.
//   bp    false selects the chronological result list, which puts the requested
//         departure first. true selects the best-price overview for the day.
//   r     comma-separated travellers, each traveller:discount:class:count
//   soid  location id, already stripped of its volatile @p=..@i=..@ suffix.
//   vm    two-digit transport codes, in bahn.de's own order (ICE 00 .. 09).
//   d     only direct connections.
//   fm    bicycle carriage.
//   dlt   only Deutschlandticket connections - the "Nur D-Ticket-Verbindungen"
//         filter. ⛔ Re-measured 2026-08-20: bahn.de SWAPPED dlt and dltv at
//         some point after 2026-08-06. `dlt=true` now preselects that filter
//         and hides every uncovered train - a tester's chosen ICE 519 vanished
//         from its own booking link because ownership was still sent as `dlt`.
//   dltv  the traveller already holds a Deutschlandticket. Shows the D-Ticket
//         chip and prices the uncovered remainder. Dropping this is not
//         cosmetic: the day detail can show a Deutschlandticket price, and a
//         link without the flag lands on the full fare, which reads as a lie.
//   hz    intermediate stops, as JSON [[locationId, name, dwellMinutes]].
//   rd    return departure, same wall-clock rule as `hd`. Its presence is what
//         turns the link into DB's round-trip flow: Hinfahrt, then Rueckfahrt,
//         then one Gesamtpreis over both. Measured 2026-08-06 against bahn.de.
//         A bare day (T00:00:00) opens the return on the whole day; a real
//         minute opens it on the train the traveller chose, exactly as `hd`
//         does for the outbound.
//   rza   arrival/departure marker for the return leg, mirroring `hza`.
//   rz    the return leg's intermediate stops, mirroring `hz`.
//
// The `r` codes mirror the app's own API body (see fareRequestBody in
// db-api.ts), which is a good sign they are the same enumeration.

import { berlinOffsetMs } from './calendar.js'
import {
	ALL_PRODUCTS,
	type BahnCard, type FareOptions, type Traveller, type TravellerType,
} from './types.js'

const SHOP_URL = 'https://www.bahn.de/buchung/fahrplan/suche'

/**
 * Traveller type codes. Read off bahn.de's own URL after selecting each entry:
 * 13 "Person (27-64 Jahre)", 12 "Person (ab 65 Jahre)", 9 "Person (15-26
 * Jahre)", 11 "Kind (6-14 Jahre)".
 */
const TRAVELLER_CODES: Record<TravellerType, number> = {
	ERWACHSENER: 13,
	SENIOR: 12,
	JUGENDLICHER: 9,
	// bahn.de's own "Kind (6-14 Jahre)" entry emits 11 (FAMILIENKIND) rather
	// than 10 (KIND); both price identically, and 11 is what was observed.
	KIND: 11,
	KLEINKIND: 8,
	HUND: 14,
}

/** Discount codes from DB stammdaten (`ermaessigungsArten[].id`), verified against bahn.de's URL decoder. */
const NO_DISCOUNT = 16
const BAHNCARD_CODES: Record<BahnCard, { code: number, klasse: 'KLASSE_1' | 'KLASSE_2' | 'KLASSENLOS' }> = {
	BC25_2: { code: 17, klasse: 'KLASSE_2' },
	BC25_1: { code: 17, klasse: 'KLASSE_1' },
	BC50_2: { code: 23, klasse: 'KLASSE_2' },
	BC50_1: { code: 23, klasse: 'KLASSE_1' },
	BCB25_2: { code: 19, klasse: 'KLASSE_2' },
	BCB25_1: { code: 19, klasse: 'KLASSE_1' },
	BCB50_2: { code: 18, klasse: 'KLASSE_2' },
	BCB50_1: { code: 18, klasse: 'KLASSE_1' },
	VC_AT: { code: 20, klasse: 'KLASSENLOS' },
	KTO_AT: { code: 7, klasse: 'KLASSE_2' },
	HT_CH: { code: 21, klasse: 'KLASSENLOS' },
	GA_CH_2: { code: 1, klasse: 'KLASSE_2' },
	GA_CH_1: { code: 1, klasse: 'KLASSE_1' },
	NS40_NL: { code: 22, klasse: 'KLASSENLOS' },
	NS100_NL: { code: 34, klasse: 'KLASSENLOS' },
}

/** The station fields a shop link needs. `id` must be a short location id. */
export interface ShopStation {
	name: string
	id: string
}

export { parseShopLink, type ParsedShopLink } from './shop-link-parse.js'

const OFFSETLESS_WALL_CLOCK = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2}))?(?:\.\d+)?$/

/**
 * `YYYY-MM-DDTHH:MM:SS` in Berlin wall-clock time.
 *
 * bahn.de reads `hd` as local German time. Offsetless DB timetable strings are
 * already Berlin wall-clock and must not be re-parsed in the device's own time
 * zone; offset-qualified instants are converted to Berlin time.
 */
export const berlinWallClock = (iso: string): string => {
	const local = OFFSETLESS_WALL_CLOCK.exec(iso.trim())
	if (local) {
		return `${local[1]}:${local[2] ?? '00'}`
	}
	const instant = new Date(iso)
	return new Date(instant.getTime() + berlinOffsetMs(instant)).toISOString().slice(0, 19)
}

/**
 * With no BahnCard the class field is KLASSENLOS, exactly as the fare API
 * expects - a discount that does not exist has no class.
 */
const discountParam = (card: string): string => {
	if (!card) {
		return `${NO_DISCOUNT}:KLASSENLOS`
	}
	const { code, klasse } = BAHNCARD_CODES[card as BahnCard]
	return `${code}:${klasse}`
}

/** `r` value: one group per distinct traveller/discount pair, comma separated. */
export const travellerParam = (travellers: Traveller[]): string => {
	const order: string[] = []
	const counts: Record<string, number> = {}
	for (const traveller of travellers) {
		const key = `${traveller.type}|${traveller.bahncard ?? ''}`
		if (counts[key] === undefined) {
			counts[key] = 0
			order.push(key)
		}
		counts[key]++
	}
	if (order.length === 0) {
		return `${TRAVELLER_CODES.ERWACHSENER}:${NO_DISCOUNT}:KLASSENLOS:1`
	}

	return order.map(key => {
		const [type, card] = key.split('|') as [TravellerType, string]
		return `${TRAVELLER_CODES[type]}:${discountParam(card)}:${counts[key]}`
	}).join(',')
}

/** `vm` value: two-digit index into bahn.de's transport list. */
export const productParam = (options: FareOptions): string =>
	ALL_PRODUCTS
		.map((product, index) => (options.products.includes(product) ? String(index).padStart(2, '0') : null))
		.filter((code): code is string => code !== null)
		.join(',')

/** `hz` value: bahn.de encodes vias as a JSON array of [id, name, minutes]. */
export const viaParam = (options: FareOptions): string =>
	JSON.stringify(options.via.map(stop => [stop.id, stop.name, stop.dwellMinutes ?? 0]))

/**
 * `rz` value: the same stops in reverse.
 *
 * A via is stated in travel order, so replaying the outbound list on the return
 * would route Berlin -> Leipzig -> Munich backwards through Leipzig LAST. Nobody
 * means that by "ueber Leipzig", and an empty return list would quietly drop a
 * stop the traveller asked for.
 */
export const returnViaParam = (options: FareOptions): string =>
	JSON.stringify([...options.via].reverse().map(stop => [stop.id, stop.name, stop.dwellMinutes ?? 0]))

export interface LinkContext {
	/** Show DB's best-price overview for the whole day rather than a list. */
	bestPrice: boolean
	/** Restrict the result list to direct connections. */
	direct: boolean
	/** Pass the traveller's Deutschlandticket through, so the price matches. */
	ownsDeutschlandTicket: boolean
	/**
	 * Return departure as Berlin wall-clock, for a round trip in ONE link.
	 *
	 * Undefined books a single leg. With it, bahn.de runs its own two-step flow
	 * and totals both tickets - so the traveller books the trip Bahnsparer
	 * priced, rather than two links they have to keep in sync themselves.
	 */
	returnWallClock?: string
}

const returnParams = (options: FareOptions, returnWallClock: string | undefined): string[] => {
	if (!returnWallClock) {
		return []
	}
	return [
		`rd=${returnWallClock}`,
		'rza=D',
		`rz=${encodeURIComponent(returnViaParam(options))}`,
	]
}

const build = (
	origin: ShopStation,
	destination: ShopStation,
	wallClock: string,
	options: FareOptions,
	context: LinkContext,
): string => {
	// Hand-built rather than URLSearchParams: this module is shared with the
	// Background Runner, whose JS engine has no URL or URLSearchParams.
	const params = [
		'sts=true',
		`so=${encodeURIComponent(origin.name)}`,
		`zo=${encodeURIComponent(destination.name)}`,
		`kl=${options.firstClass ? 1 : 2}`,
		`r=${encodeURIComponent(travellerParam(options.travellers))}`,
		`soid=${encodeURIComponent(origin.id)}`,
		`zoid=${encodeURIComponent(destination.id)}`,
		`hd=${wallClock}`,
		'hza=D',
		`hz=${encodeURIComponent(viaParam(options))}`,
		...returnParams(options, context.returnWallClock),
		`vm=${productParam(options)}`,
		`d=${context.direct}`,
		`fm=${options.bikeCarriage}`,
		`dlt=${options.deutschlandTicketOnly}`,
		`dltv=${context.ownsDeutschlandTicket}`,
		`bp=${context.bestPrice}`,
	]

	return `${SHOP_URL}#${params.join('&')}`
}

/** The return part of a link context: a chosen train wins over a bare day. */
const returnLeg = (returnDeparture?: string, returnDay?: string): Pick<LinkContext, 'returnWallClock'> => {
	if (returnDeparture) {
		return { returnWallClock: berlinWallClock(returnDeparture) }
	}
	return returnDay ? { returnWallClock: `${returnDay}T00:00:00` } : {}
}

/**
 * Booking link for one specific connection. `departure` is an instant, and the
 * results page opens chronologically at that minute, so the connection the
 * traveller tapped is the first row with a "Weiter" button.
 *
 * `direct` follows the connection itself rather than the search option: a
 * direct train found without a transfer cap still deserves the flag that ranks
 * it first, and a one-change connection must never be filtered out of its own
 * booking link.
 */
export const connectionShopLink = (
	origin: ShopStation,
	destination: ShopStation,
	departure: string,
	options: FareOptions,
	{ direct = false, ownsDeutschlandTicket = false, returnDay, returnDeparture }: {
		direct?: boolean
		ownsDeutschlandTicket?: boolean
		/** Travel day of the return leg, to book both tickets through one link. */
		returnDay?: string
		/**
		 * Departure INSTANT of the chosen return train, when there is one.
		 *
		 * Wins over `returnDay`, and is the difference between landing on the
		 * return's whole-day list and landing on the train the traveller picked in
		 * step two. Both legs of the link then open at a real minute.
		 */
		returnDeparture?: string
	} = {},
): string => build(origin, destination, berlinWallClock(departure), options, {
	bestPrice: false,
	direct,
	ownsDeutschlandTicket,
	...returnLeg(returnDeparture, returnDay),
})

/**
 * DB's seat-only flow for one selected connection.
 *
 * `ar` is bahn.de's current `AUTONOME_RESERVIERUNG` fragment parameter. It was
 * re-read from the official production bundle on 2026-08-25; without it the
 * same otherwise exact link opens an ordinary ticket search instead of the
 * flow that later offers DB's seat map.
 */
export const seatReservationShopLink = (
	origin: ShopStation,
	destination: ShopStation,
	departure: string,
	options: FareOptions,
	context: { direct?: boolean } = {},
): string => `${connectionShopLink(origin, destination, departure, options, {
	direct: context.direct === true,
})}&ar=true`

/**
 * Link for a whole day, opening DB's best-price overview. `isoDay` is a plain
 * `YYYY-MM-DD`, which is already wall-clock - converting it would shift the day.
 */
export const dayShopLink = (
	origin: ShopStation,
	destination: ShopStation,
	isoDay: string,
	options: FareOptions,
	{ ownsDeutschlandTicket = false, returnDay, returnDeparture }: {
		ownsDeutschlandTicket?: boolean
		/** Travel day of the return leg, to book both tickets through one link. */
		returnDay?: string
		/** Departure instant of the chosen return train. Wins over `returnDay`. */
		returnDeparture?: string
	} = {},
): string => build(origin, destination, `${isoDay}T00:00:00`, options, {
	bestPrice: true,
	direct: options.maxTransfers === 0,
	ownsDeutschlandTicket,
	...returnLeg(returnDeparture, returnDay),
})

/**
 * One link for both legs, opening DB's best-price overview on each.
 *
 * This is the whole answer to "can we book Hin- und Rueckfahrt together": DB's
 * own round-trip flow does the pairing, prices both tickets and shows a
 * Gesamtpreis, so the traveller never has to hold two links open and hope the
 * second one is still the fare they saw.
 */
export const roundTripShopLink = (
	{ origin, destination }: { origin: ShopStation, destination: ShopStation },
	outboundDay: string,
	returnDay: string,
	options: FareOptions,
	{ ownsDeutschlandTicket = false }: { ownsDeutschlandTicket?: boolean } = {},
): string => dayShopLink(origin, destination, outboundDay, options, { ownsDeutschlandTicket, returnDay })
