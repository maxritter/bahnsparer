import type { SellerStationIdentity } from './seller-match.js'
import type { OperatorTrip } from './operators.js'
import type { Connection, Leg, Stopover } from './types.js'

const stationExtId = (station: SellerStationIdentity | null): string | null => {
	if (!station) {
		return null
	}
	for (const prefix of ['eva:', 'db:']) {
		const value = station.identifiers.find(identifier => identifier.startsWith(prefix))
			?.slice(prefix.length)
		if (value && /^\d{5,12}$/.test(value)) {
			return value
		}
	}
	return null
}

const stationName = (station: SellerStationIdentity | null, fallback: string): string =>
	station?.displayName?.trim() || fallback

const legFrom = (
	trip: OperatorTrip,
	value: NonNullable<OperatorTrip['itinerary']>['legs'][number],
	index: number,
	total: number,
): Leg | null => {
	if (value.mode !== 'rail' || !value.departure || !value.arrival) {
		return null
	}
	if (!Number.isFinite(Date.parse(value.departure)) || !Number.isFinite(Date.parse(value.arrival)) ||
		Date.parse(value.arrival) <= Date.parse(value.departure)) {
		return null
	}
	const category = value.trainCategory?.trim() || null
	const number = value.trainNumber?.trim() || null
	const fallbackFrom = index === 0 ? trip.departureStation : `Halt ${index + 1}`
	const fallbackTo = index === total - 1 ? trip.arrivalStation : `Halt ${index + 2}`
	return {
		line: [category, number].filter(Boolean).join(' ') || trip.operator,
		product: category || 'EC_IC',
		category,
		number,
		from: stationName(value.origin, fallbackFrom),
		to: stationName(value.destination, fallbackTo),
		fromExtId: stationExtId(value.origin),
		toExtId: stationExtId(value.destination),
		fromUic: null,
		toUic: null,
		departure: value.departure,
		arrival: value.arrival,
		fromPlatform: null,
		toPlatform: null,
		fromPlatformActual: null,
		toPlatformActual: null,
		departureRealtime: null,
		arrivalRealtime: null,
		samePlatformAfter: false,
		direction: null,
		amenities: [],
		operator: trip.operator,
		occupancy: null,
		cancelled: false,
	}
}

/** Convert a provider itinerary into the same trackable scheduled shape DB journeys use. */
export const operatorTripConnection = (trip: OperatorTrip): Connection | null => {
	const itinerary = trip.itinerary
	let legs: Leg[]
	if (itinerary) {
		const rail = itinerary.legs.filter(value => value.mode === 'rail')
		legs = rail.map((value, index) => legFrom(trip, value, index, rail.length))
			.filter((value): value is Leg => value !== null)
		if (legs.length !== rail.length || legs.length === 0) {
			return null
		}
	} else {
		if (trip.changes !== 0) {
			return null
		}
		legs = [{
			line: trip.operator,
			product: 'EC_IC',
			category: null,
			number: null,
			from: trip.departureStation,
			to: trip.arrivalStation,
			fromExtId: trip.departureStopId || null,
			toExtId: trip.arrivalStopId || null,
			fromUic: null,
			toUic: null,
			departure: trip.departure,
			arrival: trip.arrival,
			fromPlatform: null,
			toPlatform: null,
			fromPlatformActual: null,
			toPlatformActual: null,
			departureRealtime: null,
			arrivalRealtime: null,
			samePlatformAfter: false,
			direction: null,
			amenities: [],
			operator: trip.operator,
			occupancy: null,
			cancelled: false,
		}]
	}

	const stopovers: Stopover[] = legs.slice(0, -1).map((leg, index) => ({
		id: leg.toExtId ?? `${trip.providerId}:${index}`,
		extId: leg.toExtId ?? '',
		name: leg.to,
		arrival: leg.arrival,
		departure: legs[index + 1]?.departure ?? null,
	}))
	const firstLeg = legs[0]
	const lastLeg = legs.at(-1)
	if (!firstLeg || !lastLeg) {
		return null
	}
	return {
		departure: firstLeg.departure,
		arrival: lastLeg.arrival,
		durationMs: Date.parse(lastLeg.arrival) - Date.parse(firstLeg.departure),
		changes: Math.max(0, legs.length - 1),
		// A converted display amount is not what the traveller paid. Keep it out
		// of compensation and history until the actual charged EUR amount is known.
		price: trip.priceApproximation ? null : trip.price,
		legs,
		stopovers,
		occupancy: null,
		departureRealtime: null,
		arrivalRealtime: null,
		runsOn: null,
		disruption: null,
		notices: [],
		hasPartialPrice: false,
		cancelled: false,
	}
}
