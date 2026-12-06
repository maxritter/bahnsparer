// Whether a Deutschlandticket covers a connection: the product, border and
// same-journey checks behind every zero-fare claim. Split from dticket.ts,
// which re-exports the public checks, so pricing and coverage read separately.

import { uicCountry } from './provider-network.js'
import { REGIONAL_PRODUCTS, type Connection, type Leg, type ProductKey } from './types.js'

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
const withinCoastalSection = (from: string | null, to: string | null): boolean => {
	if (from === null || to === null || from === to) {
		return false
	}
	return COASTAL_SECTION.has(from) && COASTAL_SECTION.has(to)
}

/** Whether DB's product group is one a Deutschlandticket always covers. */
export const isCoveredProduct = (product: string): boolean => COVERED_PRODUCTS.has(product)

/** Whether both ends lie on the coastal section whose IC/ICE accept the Deutschlandticket. */
export const withinDeutschlandTicketRelease = (from: string | null, to: string | null): boolean =>
	withinCoastalSection(from, to)

const releasableLongDistanceProduct = (product: string): boolean =>
	product === 'ICE' || product === 'EC_IC'

const releasedLongDistanceLeg = (leg: Leg): boolean =>
	releasableLongDistanceProduct(leg.product) &&
	withinCoastalSection(leg.fromExtId, leg.toExtId)

const EMBEDDED_STATION_ID = /(?:^|@)L=(\d{7})(?:@|$)/
const PLAIN_STATION_ID = /^\d{7}$/

const stationId = (location: string | undefined): string | null => {
	if (!location) {
		return null
	}
	const embedded = EMBEDDED_STATION_ID.exec(location)?.[1]
	if (embedded) {
		return embedded
	}
	return PLAIN_STATION_ID.test(location) ? location : null
}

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
export const deutschlandTicketCanCover = (products: ProductKey[], from?: string, to?: string): boolean => {
	if (products.length === 0) {
		return false
	}
	if (products.some(product => COVERED_PRODUCTS.has(product))) {
		return true
	}
	return products.some(releasableLongDistanceProduct) &&
		withinCoastalSection(stationId(from), stationId(to))
}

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
	if (uic && /^\d{9}$/.test(uic)) {
		return uicCountry(uic)
	}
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
	const last = legs.at(-1)
	if (!first || !last) {
		return false
	}
	if (!germanEnd(first.fromUic, first.fromExtId) || !germanEnd(last.toUic, last.toExtId)) {
		return false
	}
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
	if (!first || !germanEnd(first.fromUic, first.fromExtId)) {
		return false
	}
	return !staysInGermany(connection)
}

const sameLegStops = (left: Leg, right: Leg): boolean =>
	left.from === right.from && left.to === right.to

const sameLegTimes = (left: Leg, right: Leg): boolean =>
	sameInstant(left.departure, right.departure) && sameInstant(left.arrival, right.arrival)

const sameLegMovement = (left: Leg, right: Leg | undefined): boolean => {
	if (!right) {
		return false
	}
	return sameLegStops(left, right) && sameLegTimes(left, right)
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
		!sameInstant(left.arrival, right.arrival) || left.changes !== right.changes) {
		return false
	}
	const leftLegs = left.legs.filter(leg => leg.product !== 'WALK')
	const rightLegs = right.legs.filter(leg => leg.product !== 'WALK')
	if (leftLegs.length !== rightLegs.length) {
		return false
	}
	return leftLegs.every((leg, index) => sameLegMovement(leg, rightLegs[index]))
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
): boolean => {
	if (restricted.firstClass === true || restricted.hasPartialPrice) {
		return false
	}
	if (!productsAre(restricted, COVERED_PRODUCTS) || !staysInGermany(restricted)) {
		return false
	}
	if (ordinary === null) {
		return true
	}
	return samePhysicalConnection(restricted, ordinary) &&
		productsAre(ordinary, POSSIBLE_ALIAS_PRODUCTS)
}

/** Whether a previously confirmed row can be retained while its probe reloads. */
export const canRetainDeutschlandTicketCoverage = (connection: Connection): boolean =>
	productsAre(connection, POSSIBLE_ALIAS_PRODUCTS) && staysInGermany(connection)
