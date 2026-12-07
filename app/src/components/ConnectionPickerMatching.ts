import { FLIX_ID } from '../lib/flix-train-match.js'
import type { OperatorProvider, OperatorTrip } from '../lib/operators.js'
import { LONG_DISTANCE_PRODUCTS, type Connection, type Leg, type Station } from '../lib/types.js'

/** Identity of one competing departure, stable across re-renders. */
export const tripKey = (trip: OperatorTrip): string => `${trip.providerId}:${trip.id}`

/** One physical provider departure that DB also lists under the operator's name. */
const comparableStationName = (value: string): string => value
	.toLowerCase()
	.replaceAll('\u00e4', 'ae')
	.replaceAll('\u00f6', 'oe')
	.replaceAll('\u00fc', 'ue')
	.replaceAll('\u00df', 'ss')
	.normalize('NFKD')
	.replaceAll(/[\u0300-\u036f]/g, '')
	.replaceAll(/[^a-z0-9]+/g, ' ')
	.trim()

const sameInstant = (left: string, right: string): boolean =>
	new Date(left).getTime() === new Date(right).getTime()

const sameStation = (left: string | undefined, right: string): boolean =>
	comparableStationName(left ?? '') === comparableStationName(right)

/** A journey seller's trip is the DB journey with the same ends, times and changes. */
const sellerTripMatchesConnection = (trip: OperatorTrip, connection: Connection): boolean => {
	const rail = connection.legs.filter(leg => leg.product !== 'WALK')
	const first = rail[0]
	const last = rail.at(-1)
	if (!first || !last || connection.changes !== trip.changes) {
		return false
	}
	return sameStation(first.from, trip.departureStation) && sameStation(last.to, trip.arrivalStation)
}

export const providerTripMatchesConnection = (
	trip: OperatorTrip,
	provider: OperatorProvider,
	connection: Connection,
): boolean => {
	if (provider.id === FLIX_ID) {
		// Flix matching is a one-to-one join before the filter, not a row-by-row
		// guess based on equal times. An ambiguous join leaves both rows visible.
		return false
	}
	if (!sameInstant(connection.departure, trip.departure) || !sameInstant(connection.arrival, trip.arrival)) {
		return false
	}
	if (provider.role === 'journey-seller') {
		return sellerTripMatchesConnection(trip, connection)
	}
	return provider.matchesLeg !== undefined &&
		connection.legs.some(leg => provider.matchesLeg?.(leg) === true)
}

/** Whether a provider trip and a DB row are the same physical journey. */
export const tripMatchesConnection = (
	operators: OperatorProvider[],
	trip: OperatorTrip,
	connection: Connection,
): boolean => {
	const provider = operators.find(candidate => candidate.id === trip.providerId)
	return provider !== undefined && providerTripMatchesConnection(trip, provider, connection)
}

/** A DB row at least as cheap as the provider trip, with a complete fare. */
const dbRowAsCheap = (connection: Connection, trip: OperatorTrip): boolean =>
	connection.hasPartialPrice === false && connection.price !== null && connection.price <= trip.price + 0.005

/** Whether a provider trip earns its own row next to the DB rows of the day. */
export const keepsOperatorTrip = (
	trip: OperatorTrip,
	provider: OperatorProvider | undefined,
	dbRows: Connection[],
): boolean => {
	if (!provider) {
		return true
	}
	const matchingDbConnections = dbRows.filter(connection =>
		providerTripMatchesConnection(trip, provider, connection))
	// A railway shop can rediscover the same physical DB row. Keep the DB row
	// in the journey list and offer that shop later as an optional cheaper
	// seller; otherwise one connection appears twice and the DB choice vanishes.
	if (provider.role === 'journey-seller') {
		return matchingDbConnections.length === 0
	}
	// Keep only one row for the physical train, but keep the source with the
	// cheapest COMPLETE price. DB may mirror a Flix departure with a dearer or
	// partial fare; suppressing the direct provider in that case defeats the
	// comparison the provider integration exists to make.
	return !provider.matchesLeg || !matchingDbConnections.some(connection => dbRowAsCheap(connection, trip))
}

/**
 * The second station, and which end of the journey it is.
 *
 * An outbound varies its DESTINATION and a return varies its ORIGIN, because
 * a round trip's two legs are the same pair reversed.
 */
export const secondStation = (
	alternative: { origin: Station, destination: Station },
	destination: Station,
): Station => (alternative.destination.id === destination.id ? alternative.origin : alternative.destination)

/** Whether a choice was made between the same two stations. */
export const sameEndpoints = (
	endpoints: { origin: Station, destination: Station },
	other: { origin: Station, destination: Station },
): boolean => endpoints.origin.id === other.origin.id && endpoints.destination.id === other.destination.id

const LONG_DISTANCE = new Set<string>(LONG_DISTANCE_PRODUCTS)

/** Whether any leg rides an ICE, IC/EC or IR. */
export const usesLongDistanceTrain = (connection: Connection): boolean =>
	connection.legs.some((leg: Leg) => LONG_DISTANCE.has(leg.product))
