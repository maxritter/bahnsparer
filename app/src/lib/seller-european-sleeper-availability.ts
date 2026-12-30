import {
	booleanValue, EASY_NIGHT, EUROPEAN_SLEEPER_PLACES, FALLBACK_PLACE_KEYS, finiteNumber,
	LOCAL_DATE_TIME, matchingString, MAX_FARE_EUR, objectValue, onlyOne, SEAT_SECOND_CLASS,
	stringValue, type EuropeanSleeperPlaceGroupKey, type EuropeanSleeperPlaceTypeKey,
	type ParsedTrip, type PreparedRequest,
} from './seller-european-sleeper-shared.js'

interface AvailabilityRecord {
	availability: Record<string, unknown>
	priceClasses: unknown[]
}

export interface AvailabilityOffer {
	placeTypeKey: EuropeanSleeperPlaceTypeKey
	placeTypeGroupKey: EuropeanSleeperPlaceGroupKey
	accommodationLabel: string
	checkoutLabel: string
	totalEur: number
}

const availabilityRecord = (data: unknown): AvailabilityRecord | null => {
	const result = objectValue(objectValue(data)?.availabilityResult)
	const availability = objectValue(result?.availability)
	if (!availability || !Array.isArray(availability.priceClasses) || !Array.isArray(availability.sections)) {
		return null
	}
	return { availability, priceClasses: availability.priceClasses }
}

const sameMinute = (value: string | null, expected: string): boolean =>
	value?.slice(0, 16) === expected.slice(0, 16)

const availabilityMatchesTrip = (
	availability: Record<string, unknown>,
	prepared: PreparedRequest,
	trip: ParsedTrip,
): boolean => {
	const requestedStationsMatch =
		stringValue(availability.requestedDepartureStationId) === prepared.origin.searchId &&
		stringValue(availability.requestedArrivalStationId) === prepared.destination.searchId
	const actualStationsMatch =
		stringValue(availability.departureStationId) === trip.actualFromLocationId &&
		stringValue(availability.arrivalStationId) === trip.actualToLocationId
	const timesMatch =
		sameMinute(matchingString(availability.departureTime, LOCAL_DATE_TIME), trip.departureTime) &&
		sameMinute(matchingString(availability.arrivalTime, LOCAL_DATE_TIME), trip.arrivalTime)
	return requestedStationsMatch && actualStationsMatch && timesMatch
}

/** The one entry whose key equals the expected id; any malformed entry fails closed. */
const singleEntry = (
	values: readonly unknown[],
	key: string,
	expected: string,
): Record<string, unknown> | null => {
	const entries = values.map(objectValue)
	if (entries.includes(null)) {
		return null
	}
	return onlyOne(entries.filter(value => stringValue(value?.[key]) === expected))
}

const eurPrice = (value: unknown): number | null =>
	finiteNumber(objectValue(value)?.eur)

const plausibleFare = (amount: number | null): amount is number =>
	amount !== null && amount > 0 && amount <= MAX_FARE_EUR

type ClassEvaluation =
	| { kind: 'offer', offer: AvailabilityOffer }
	| { kind: 'unavailable' }
	| { kind: 'invalid' }

const evaluatePriceClass = (
	priceClasses: readonly unknown[],
	placeTypeKey: EuropeanSleeperPlaceTypeKey,
	partySize: number,
): ClassEvaluation => {
	const priceClass = singleEntry(priceClasses, 'placeTypeKey', placeTypeKey)
	if (!priceClass) {
		return { kind: 'unavailable' }
	}
	if (booleanValue(priceClass.bookable) !== true) {
		return { kind: 'unavailable' }
	}
	const freeSeats = finiteNumber(priceClass.freeSeatsCount)
	if (freeSeats !== null && freeSeats < partySize) {
		return { kind: 'unavailable' }
	}
	if (!Array.isArray(priceClass.fareTypes)) {
		return { kind: 'invalid' }
	}
	const fare = singleEntry(priceClass.fareTypes, 'id', EASY_NIGHT)
	if (!fare || booleanValue(fare.bookable) !== true) {
		return { kind: 'unavailable' }
	}
	const seats = finiteNumber(fare.availableSeats)
	if (seats === null || seats < partySize) {
		return { kind: 'unavailable' }
	}
	const amount = eurPrice(fare.prices)
	if (!plausibleFare(amount) || eurPrice(priceClass.prices) !== amount) {
		return { kind: 'invalid' }
	}
	const spec = EUROPEAN_SLEEPER_PLACES[placeTypeKey]
	return {
		kind: 'offer',
		offer: {
			placeTypeKey,
			placeTypeGroupKey: spec.groupKey,
			accommodationLabel: spec.label,
			checkoutLabel: spec.checkoutLabel,
			totalEur: Number(amount.toFixed(2)),
		},
	}
}

/**
 * The bookable Easy Night offer for exactly the parsed trip, or null.
 * Prefers a 2nd-class seat; when seats are sold out, falls back honestly to the
 * cheapest bookable non-women-only couchette/comfort/berth accommodation.
 */
export const availabilityOffer = (
	data: unknown,
	prepared: PreparedRequest,
	trip: ParsedTrip,
): AvailabilityOffer | null => {
	const record = availabilityRecord(data)
	if (!record || !availabilityMatchesTrip(record.availability, prepared, trip)) {
		return null
	}
	const partySize = prepared.search.passengerTypes.length
	const seat = evaluatePriceClass(record.priceClasses, SEAT_SECOND_CLASS, partySize)
	if (seat.kind === 'offer') {
		return seat.offer
	}
	if (seat.kind === 'invalid') {
		return null
	}
	let bestFallback: AvailabilityOffer | null = null
	for (const key of FALLBACK_PLACE_KEYS) {
		const candidate = evaluatePriceClass(record.priceClasses, key, partySize)
		if (candidate.kind === 'invalid') {
			return null
		}
		if (candidate.kind === 'offer' && (bestFallback === null || candidate.offer.totalEur < bestFallback.totalEur)) {
			bestFallback = candidate.offer
		}
	}
	return bestFallback
}

/** The bookable Easy Night seat or fallback EUR total for the parsed trip, or null. */
export const availabilityFare = (
	data: unknown,
	prepared: PreparedRequest,
	trip: ParsedTrip,
): number | null => availabilityOffer(data, prepared, trip)?.totalEur ?? null
