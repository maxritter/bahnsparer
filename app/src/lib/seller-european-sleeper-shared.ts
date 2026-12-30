import type {
	EuropeanSleeperSearchRequest, EuropeanSleeperStationRecord,
} from './seller-european-sleeper.js'
import type { SellerItineraryLeg } from './seller-match.js'
import type { Traveller } from './types.js'

export const STATION_ID = /^\d{7}$/
const ISO_INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
export const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/

export const MAX_FARE_EUR = 10_000
export const ADULT_PASSENGER_TYPE = 72
export const CHILD_PASSENGER_TYPE = 73
export const MAX_PASSENGERS = 5

export type EuropeanSleeperPassengerType = 72 | 73
export type EuropeanSleeperPlaceGroupKey = 'seat' | 'couchette' | 'berth'
export type EuropeanSleeperPlaceTypeKey =
	| 'seat-second-class'
	| 'couchette-5'
	| 'couchette-5-private'
	| 'comfort-triple'
	| 'comfort-double'
	| 'comfort-single'
	| 'berth-triple'
	| 'berth-double'
	| 'berth-single'

export interface EuropeanSleeperPlaceSpec {
	groupKey: EuropeanSleeperPlaceGroupKey
	label: string
	checkoutLabel: string
}

export const SEAT_SECOND_CLASS: EuropeanSleeperPlaceTypeKey = 'seat-second-class'
export const EASY_NIGHT = 'easy-night'

export const EUROPEAN_SLEEPER_PLACES: Readonly<Record<EuropeanSleeperPlaceTypeKey, EuropeanSleeperPlaceSpec>> = {
	'seat-second-class': { groupKey: 'seat', label: 'Sitzplatz', checkoutLabel: 'Seat' },
	'couchette-5': { groupKey: 'couchette', label: 'Liegewagen', checkoutLabel: 'Couchette' },
	'couchette-5-private': { groupKey: 'couchette', label: 'Liegewagen (Privatabteil)', checkoutLabel: 'Private Couchette' },
	'comfort-triple': { groupKey: 'berth', label: 'Liegewagen (Comfort)', checkoutLabel: 'Comfort' },
	'comfort-double': { groupKey: 'berth', label: 'Liegewagen (Comfort)', checkoutLabel: 'Comfort' },
	'comfort-single': { groupKey: 'berth', label: 'Liegewagen (Comfort)', checkoutLabel: 'Comfort' },
	'berth-triple': { groupKey: 'berth', label: 'Schlafwagen', checkoutLabel: 'Sleeper' },
	'berth-double': { groupKey: 'berth', label: 'Schlafwagen', checkoutLabel: 'Sleeper' },
	'berth-single': { groupKey: 'berth', label: 'Schlafwagen', checkoutLabel: 'Sleeper' },
}

export const FALLBACK_PLACE_KEYS: readonly EuropeanSleeperPlaceTypeKey[] = [
	'couchette-5',
	'couchette-5-private',
	'comfort-triple',
	'comfort-double',
	'comfort-single',
	'berth-triple',
	'berth-double',
	'berth-single',
]

export const isEuropeanSleeperPlaceTypeKey = (value: string): value is EuropeanSleeperPlaceTypeKey =>
	Object.prototype.hasOwnProperty.call(EUROPEAN_SLEEPER_PLACES, value)

const passengerTypeFor = (traveller: Traveller): EuropeanSleeperPassengerType | null => {
	const { type, age } = traveller
	if (type === 'ERWACHSENER') {
		return age === undefined || (Number.isInteger(age) && age >= 12 && age <= 99) ? ADULT_PASSENGER_TYPE : null
	}
	if (type === 'SENIOR') {
		return age === undefined || (Number.isInteger(age) && age >= 65 && age <= 99) ? ADULT_PASSENGER_TYPE : null
	}
	if (type === 'JUGENDLICHER') {
		return age === undefined || (Number.isInteger(age) && age >= 15 && age <= 26) ? ADULT_PASSENGER_TYPE : null
	}
	if (type === 'KIND' && age !== undefined && Number.isInteger(age)) {
		if (age >= 4 && age <= 11) {
			return CHILD_PASSENGER_TYPE
		}
		return age >= 12 && age <= 14 ? ADULT_PASSENGER_TYPE : null
	}
	if (type === 'KLEINKIND' && age !== undefined && Number.isInteger(age) && age >= 4 && age <= 5) {
		return CHILD_PASSENGER_TYPE
	}
	return null
}

/** Map a Bahnsparer party onto European Sleeper's exact passenger type IDs (72 = 12+, 73 = 4-11). */
export const europeanSleeperPassengerTypes = (
	travellers: readonly Traveller[],
	requireNoDiscounts: boolean,
): EuropeanSleeperPassengerType[] | null => {
	if (travellers.length === 0 || travellers.length > MAX_PASSENGERS) {
		return null
	}
	const mapped: EuropeanSleeperPassengerType[] = []
	for (const traveller of travellers) {
		if (requireNoDiscounts && (traveller.bahncard !== null || traveller.deutschlandTicket === true)) {
			return null
		}
		const code = passengerTypeFor(traveller)
		if (code === null) {
			return null
		}
		mapped.push(code)
	}
	return mapped.includes(ADULT_PASSENGER_TYPE) ? mapped : null
}

/** Whether the echoed API passengerTypes list matches the requested party as a multiset. */
export const samePassengerTypes = (actual: unknown, expected: readonly number[]): boolean => {
	if (!Array.isArray(actual) || actual.length !== expected.length) {
		return false
	}
	const actualNumbers = actual.filter((value): value is number => typeof value === 'number' && Number.isInteger(value))
	if (actualNumbers.length !== expected.length) {
		return false
	}
	const left = [...actualNumbers].sort((a, b) => a - b)
	const right = [...expected].sort((a, b) => a - b)
	return left.every((value, index) => value === right[index])
}

/** Resolved stations and the exact search body for one supported request. */
export interface PreparedRequest {
	origin: EuropeanSleeperStationRecord
	destination: EuropeanSleeperStationRecord
	search: EuropeanSleeperSearchRequest
}

/** The single search result that is exactly the selected train. */
export interface ParsedTrip {
	routeId: string
	trainNumber: string
	travelDate: string
	departureTime: string
	arrivalTime: string
	actualFromLocationId: string
	actualToLocationId: string
}

export const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

export const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

export const finiteNumber = (value: unknown): number | null =>
	typeof value === 'number' && Number.isFinite(value) ? value : null

export const booleanValue = (value: unknown): boolean | null =>
	typeof value === 'boolean' ? value : null

export const matchingString = (value: unknown, pattern: RegExp): string | null => {
	const text = stringValue(value)
	return text !== null && pattern.test(text) ? text : null
}

/** The only element of a one-element list; zero or several matches are ambiguous. */
export const onlyOne = <T>(values: readonly T[]): T | null =>
	values.length === 1 ? values[0] ?? null : null

export const validIsoDay = (value: string): boolean => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		return false
	}
	const parsed = Date.parse(`${value}T00:00:00Z`)
	return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

/** Train numbers match when equal after leading zeros are stripped. */
export const trainNumbersMatch = (trainNumber: string, leg: SellerItineraryLeg): boolean =>
	trainNumber.replace(/^0+/, '') === leg.trainNumber?.trim().replace(/^0+/, '')

export const validInstant = (value: string | null): value is string =>
	value !== null && ISO_INSTANT.test(value) && Number.isFinite(Date.parse(value))
