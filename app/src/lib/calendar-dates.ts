// Europe/Berlin is computed by hand rather than with Intl.DateTimeFormat,
// because the Background Runner's JS engine does not implement Intl at all -
// touching it throws "'Intl' is not defined" and kills the whole runner.
//
// Germany follows the EU rule exactly: summer time runs from 01:00 UTC on the
// last Sunday in March to 01:00 UTC on the last Sunday in October.

const HOUR_MS = 3_600_000

/** UTC day-of-month of the last Sunday in the given (0-indexed) month. */
const lastSundayOfMonth = (year: number, month: number): number => {
	const lastDay = new Date(Date.UTC(year, month + 1, 0))
	return lastDay.getUTCDate() - lastDay.getUTCDay()
}

/** +1h (CET) or +2h (CEST) for the given instant. */
export const berlinOffsetMs = (instant: Date): number => {
	const year = instant.getUTCFullYear()
	const summerStart = Date.UTC(year, 2, lastSundayOfMonth(year, 2), 1)
	const summerEnd = Date.UTC(year, 9, lastSundayOfMonth(year, 9), 1)
	const time = instant.getTime()
	return time >= summerStart && time < summerEnd ? 2 * HOUR_MS : HOUR_MS
}

/** Today in Europe/Berlin as YYYY-MM-DD, regardless of device timezone. */
export const todayInBerlin = (now: Date = new Date()): string =>
	new Date(now.getTime() + berlinOffsetMs(now)).toISOString().slice(0, 10)

export const addDays = (isoDay: string, days: number): string => {
	const date = new Date(`${isoDay}T12:00:00Z`)
	date.setUTCDate(date.getUTCDate() + days)
	return date.toISOString().slice(0, 10)
}

/** Whole days between two ISO days, `to` minus `from`. */
export const daysBetween = (from: string, to: string): number =>
	Math.round((new Date(`${to}T12:00:00Z`).getTime() - new Date(`${from}T12:00:00Z`).getTime()) / (24 * HOUR_MS))

/** Monday-first weekday index (Mon = 0 .. Sun = 6). */
export const weekdayIndex = (isoDay: string): number => (new Date(`${isoDay}T12:00:00Z`).getUTCDay() + 6) % 7
