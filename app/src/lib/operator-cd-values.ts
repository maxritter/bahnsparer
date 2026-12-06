// Readers for the CD (\u010cD) mobile API's untyped JSON and its local-time dates.

import { berlinOffsetMs } from './calendar.js'

/** Stable registry id shared with the exact-itinerary \u010cD seller. */
export const CD_OPERATOR_ID = 'cd'

const CD_DATE = /^\/Date\((-?\d+)(?:([+-])(\d{2})(\d{2}))?\)\/$/
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
/** The two offsets Central European wall time can carry, in minutes. */
const CENTRAL_EUROPEAN_OFFSETS = [60, 120]

/** An error message the registry classifies by its `<kind>:<detail>` tail. */
export const cdError = (detail: string): Error => new Error(`\u010cD -> ${detail}`)

export const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

export const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

export const integer = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

/** Whether every pair holds the same value. */
export const allEqual = (pairs: ReadonlyArray<readonly [unknown, unknown]>): boolean =>
	pairs.every(([left, right]) => left === right)

export const validDay = (isoDay: string): boolean => {
	if (!ISO_DAY.test(isoDay)) {
		return false
	}
	const parsed = Date.parse(`${isoDay}T12:00:00Z`)
	return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === isoDay
}

const validHour = (hour: number): boolean => Number.isInteger(hour) && hour >= 0 && hour <= 23

/** The wall clock of `isoDay` at `hour`, as CD's UTC-shaped milliseconds. */
export const wallTime = (isoDay: string, hour: number): number | null => {
	if (!validDay(isoDay) || !validHour(hour)) {
		return null
	}
	const [year, month, day] = isoDay.split('-').map(Number)
	const milliseconds = Date.UTC(year, month - 1, day, hour)
	return Number.isSafeInteger(milliseconds) ? milliseconds : null
}

const isBerlinOffset = (wallMs: number, offsetMinutes: number): boolean =>
	berlinOffsetMs(new Date(wallMs - offsetMinutes * 60_000)) === offsetMinutes * 60_000

const localOffsetMinutes = (wallMs: number, match: RegExpExecArray): number | null => {
	const [, , sign, hours, minutes] = match
	if (!sign || !hours || !minutes) {
		const candidates = CENTRAL_EUROPEAN_OFFSETS.filter(offset => isBerlinOffset(wallMs, offset))
		return candidates.length === 1 ? candidates[0] : null
	}
	const explicit = Number(hours) * 60 + Number(minutes)
	const valid = sign === '+' && CENTRAL_EUROPEAN_OFFSETS.includes(explicit) && isBerlinOffset(wallMs, explicit)
	return valid ? explicit : null
}

const formattedOffset = (offsetMinutes: number): string => {
	const sign = offsetMinutes >= 0 ? '+' : '-'
	const absolute = Math.abs(offsetMinutes)
	return `${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`
}

/** A CD `/Date(ms+hhmm)/` wall time as an ISO instant with its Berlin offset, or null. */
export const localInstant = (value: unknown): string | null => {
	const raw = stringValue(value)
	const match = raw ? CD_DATE.exec(raw) : null
	const wallMs = match?.[1] ? Number(match[1]) : Number.NaN
	if (!match || !Number.isSafeInteger(wallMs)) {
		return null
	}
	const offset = localOffsetMinutes(wallMs, match)
	const wall = new Date(wallMs)
	if (offset === null || !Number.isFinite(wall.getTime())) {
		return null
	}
	return `${wall.toISOString().slice(0, 19)}${formattedOffset(offset)}`
}

/** The CD station id inside a seller identity list, or null. */
export const providerId = (identifiers: readonly string[]): string | null =>
	identifiers.find(identifier => identifier.startsWith(`${CD_OPERATOR_ID}:`))
		?.slice(`${CD_OPERATOR_ID}:`.length).trim() ?? null

export const normalizedTrain = (value: string): string => value.toLowerCase().replaceAll(/[^a-z0-9]/g, '')
