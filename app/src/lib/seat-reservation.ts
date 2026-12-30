import type { ReservationRequest } from './reservation-providers.js'
import type { Connection, FareOffer, Leg } from './types.js'
import { sellerExplicitInstant } from './seller-request.js'

const RESERVABLE_CATEGORIES = new Set(['ICE', 'IC', 'EC', 'RJ', 'RJX'])

const SEAT_INCLUDED_CONDITION = /sitzplatz(?:reservierung)?\s+inkl|inkl\.?\s+sitzplatz/i

/** True when a DB fare already includes a seat reservation (e.g. 1st-class Flexpreis). */
export const fareIncludesSeat = (
	offer: Pick<FareOffer, 'name' | 'firstClass' | 'conditions' | 'reservationIncluded'>,
): boolean => {
	if (offer.reservationIncluded === true) {
		return true
	}
	if (offer.conditions.some(text => SEAT_INCLUDED_CONDITION.test(text))) {
		return true
	}
	return offer.firstClass && /\bflexpreis\b/i.test(offer.name)
}

const isReservableTrain = (train: Leg): boolean =>
	train.product !== 'WALK' && Boolean(train.number) &&
	RESERVABLE_CATEGORIES.has(train.category ?? '')

const hasStationIds = (train: Leg): boolean => Boolean(train.fromExtId) && Boolean(train.toExtId)

const requestFor = (train: Leg, firstClass: boolean): ReservationRequest | null => {
	const departure = sellerExplicitInstant(train.departure)
	const arrival = sellerExplicitInstant(train.arrival)
	if (!isReservableTrain(train) || !hasStationIds(train) || !departure || !arrival) {
		return null
	}
	return { train: { ...train, departure, arrival }, firstClass, seats: 1 }
}

/**
 * One exact request per reservable train of the connection, in travel order.
 *
 * Providers reserve per train, so a journey with a transfer is two requests;
 * regional legs and walks carry no reservation and are skipped rather than
 * blocking the long-distance leg beside them (Max, 2026-09-05: the ICE of
 * RE 71 -> RB 13 -> ICE 1000 must still be checked).
 */
export const seatReservationRequests = (
	connection: Connection | null,
	firstClass: boolean,
	options?: { seatIncluded?: boolean },
): ReservationRequest[] => {
	if (!connection || connection.cancelled || options?.seatIncluded === true) {
		return []
	}
	const requests: ReservationRequest[] = []
	for (const train of connection.legs) {
		const request = requestFor(train, firstClass)
		if (request) {
			requests.push(request)
		}
	}
	return requests
}

/** The single request of a direct connection, for callers that compare one train. */
export const seatReservationRequest = (
	connection: Connection | null,
	firstClass: boolean,
): ReservationRequest | null => {
	if (connection?.changes !== 0) {
		return null
	}
	const trains = connection.legs.filter(part => part.product !== 'WALK')
	if (trains.length !== 1) {
		return null
	}
	return seatReservationRequests(connection, firstClass)[0] ?? null
}
