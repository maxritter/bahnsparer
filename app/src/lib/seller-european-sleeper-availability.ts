import {
	booleanValue, EASY_NIGHT, finiteNumber, LOCAL_DATE_TIME, matchingString, MAX_FARE_EUR, objectValue,
	onlyOne, SEAT_SECOND_CLASS, stringValue, type ParsedTrip, type PreparedRequest,
} from './seller-european-sleeper-shared.js'

interface AvailabilityRecord {
	availability: Record<string, unknown>
	priceClasses: unknown[]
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

const easyNightAmount = (
	fare: Record<string, unknown>,
	priceClass: Record<string, unknown>,
): number | null => {
	const amount = eurPrice(fare.prices)
	const seats = finiteNumber(fare.availableSeats)
	if (booleanValue(fare.bookable) !== true || seats === null || seats < 1) {
		return null
	}
	return plausibleFare(amount) && eurPrice(priceClass.prices) === amount ? amount : null
}

/** The bookable Easy Night seat price for exactly the parsed trip, or null. */
export const availabilityFare = (
	data: unknown,
	prepared: PreparedRequest,
	trip: ParsedTrip,
): number | null => {
	const record = availabilityRecord(data)
	if (!record || !availabilityMatchesTrip(record.availability, prepared, trip)) {
		return null
	}
	const priceClass = singleEntry(record.priceClasses, 'placeTypeKey', SEAT_SECOND_CLASS)
	if (!priceClass || booleanValue(priceClass.bookable) !== true || !Array.isArray(priceClass.fareTypes)) {
		return null
	}
	const fare = singleEntry(priceClass.fareTypes, 'id', EASY_NIGHT)
	const amount = fare && easyNightAmount(fare, priceClass)
	return amount === null ? null : Number(amount.toFixed(2))
}
