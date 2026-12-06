import type {
	EuropeanSleeperSearchRequest, EuropeanSleeperStationRecord,
} from './seller-european-sleeper.js'
import type { SellerItineraryLeg } from './seller-match.js'

export const STATION_ID = /^\d{7}$/
const ISO_INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
export const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/

export const MAX_FARE_EUR = 10_000

export const SEAT_SECOND_CLASS = 'seat-second-class'
export const EASY_NIGHT = 'easy-night'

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
