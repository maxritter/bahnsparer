import { connectionShopLink, dayShopLink } from '../lib/shop-link.js'
import type { FareOptions } from '../lib/types.js'
import { connectionFareOptions, withFirstClass, type SummaryLeg } from './TripSummaryShared.js'

const returnPart = (returnLeg?: SummaryLeg) => {
	if (!returnLeg) {
		return {}
	}
	return returnLeg.connection
		? { returnDeparture: returnLeg.connection.departure }
		: { returnDay: returnLeg.isoDay }
}

/**
 * The link that books one leg: the exact train when one was chosen, otherwise
 * DB's best-price overview for that day.
 *
 * `d` is one flag for the WHOLE link, outbound and return alike, so on a
 * combined link it may only be set when both chosen trains are direct. A direct
 * outbound paired with a one-change return would otherwise filter the return
 * the traveller picked out of its own booking link.
 *
 * `kl` behaves the same way, and now has to: a second-class search can end with
 * a first-class connection chosen from the comparison row, so the class comes
 * from the CONNECTIONS rather than from the search. On a combined link it may
 * only say first class when every leg it covers is one - the leg-by-leg links
 * beside it are what a mixed trip books through, and `mixedBookingClass` below
 * is what puts that in words.
 */
export const legHref = (
	leg: SummaryLeg,
	options: FareOptions,
	ownsDeutschlandTicket: boolean,
	returnLeg?: SummaryLeg,
): string => {
	const both = returnPart(returnLeg)
	const direct = leg.connection?.changes === 0 &&
		(returnLeg === undefined || returnLeg.connection?.changes === 0)
	const legOptions = connectionFareOptions(options, leg.connection)
	const firstClass = returnLeg === undefined
		? legOptions.firstClass
		: legOptions.firstClass && connectionFareOptions(options, returnLeg.connection).firstClass
	const booked = withFirstClass(legOptions, firstClass)
	return leg.connection
		? connectionShopLink(leg.origin, leg.destination, leg.connection.departure, booked, {
			direct,
			ownsDeutschlandTicket,
			...both,
		})
		: dayShopLink(leg.origin, leg.destination, leg.isoDay, booked, { ownsDeutschlandTicket, ...both })
}

/**
 * The two directions use different stations, so no single link books both.
 *
 * Only possible when the search named a SECOND station and the day's list
 * offered its cheapest connection. `so`/`zo` are one pair for the whole
 * combined link, exactly like `d` and `kl` above, so the round-trip link would
 * quietly send the return to the station the outbound arrived at - which is the
 * one place the traveller is not.
 *
 * The away station is the outbound's destination and the return's origin,
 * because a round trip is the same pair reversed.
 */
export const mixedBookingStations = (legs: SummaryLeg[]): boolean => {
	const [out, back] = legs
	if (!out || !back) {
		return false
	}
	return out.destination.id !== back.origin.id
}

/**
 * The two legs were chosen in different classes, so no single link books both.
 *
 * Only possible in a second-class search, where the first-class comparison row
 * offers exactly one connection per day. Silence here would leave the combined
 * link quietly booking second class for a first-class choice.
 */
export const mixedBookingClass = (legs: SummaryLeg[]): boolean => {
	const chosen = legs.filter(leg => leg.connection)
	if (chosen.length < 2) {
		return false
	}
	const first = chosen[0].connection?.firstClass === true
	return chosen.some(leg => (leg.connection?.firstClass === true) !== first)
}

/**
 * When a same-day return leaves before the outbound has arrived.
 *
 * Both legs were chosen on their own screens, so nothing else compares the two
 * timestamps - and the day rule one step earlier ("not before the outbound
 * leaves") cannot see it, because both trains run on the same date.
 */
export const returnsTooEarly = (legs: SummaryLeg[]): boolean => {
	const [out, back] = legs
	if (!out?.connection || !back?.connection) {
		return false
	}
	// Parsed, not compared as text: DB stamps these with a Berlin offset, and two
	// instants either side of a DST change do not sort lexicographically in the
	// order they happen.
	return new Date(back.connection.departure).getTime() < new Date(out.connection.arrival).getTime()
}
