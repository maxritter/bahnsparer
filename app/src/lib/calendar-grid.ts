import { addDays, todayInBerlin, weekdayIndex } from './calendar-dates.js'
import type { CalendarCell } from './types.js'

/** Before today, or today itself unless today's remaining departures are fetched. */
const beforeBookable = (isoDay: string, today: string, includeToday: boolean): boolean =>
	isoDay < today || (!includeToday && isoDay === today)

/** Before the window's first day or after its last one. */
const outsideWindow = (isoDay: string, from: string, until: string | null): boolean =>
	isoDay < from || (until !== null && isoDay > until)

/**
 * Days the search does not cover are marked `past` and never fetched.
 *
 * "Past" is the grid's word for "no request will be spent here": the days before
 * the window, the days after it, and TODAY. Today is included because DB's
 * tagesbestpreis returns zero intervals for the current day on every route
 * measured - Sparpreise are not sold for same-day travel. Fetching today spends
 * one request per scan that can never return a fare, and then shows up as "26
 * von 27 Tagen mit Preis", which reads as a failure rather than as how the
 * tariff works.
 */
export const buildGrid = (
	weeks: number,
	from: string = todayInBerlin(),
	{ until = null, today = todayInBerlin(), weekdays = null, includeToday = false }: {
		until?: string | null
		today?: string
		/** Today is fetchable only through the remaining-connections path. */
		includeToday?: boolean
		/**
		 * Weekdays the traveller can actually travel on, or null for all of them.
		 * Everything else is marked `skipped` - shown, never fetched.
		 */
		weekdays?: readonly number[] | null
	} = {},
): CalendarCell[] => {
	const start = addDays(from, -weekdayIndex(from))
	const wanted = weekdays === null ? null : new Set(weekdays)
	return Array.from({ length: weeks * 7 }, (_, i) => {
		const isoDay = addDays(start, i)
		const past = beforeBookable(isoDay, today, includeToday) || outsideWindow(isoDay, from, until)
		// A day already outside the window is not "excluded by choice": claiming
		// both would tell the traveller they ruled out a day DB never sold.
		const skipped = !past && wanted !== null && !wanted.has(weekdayIndex(isoDay))
		return skipped ? { isoDay, past, skipped } : { isoDay, past }
	})
}

/**
 * The next `count` bookable days - what a watch monitors. Starts tomorrow for
 * the same reason buildGrid skips today.
 */
export const upcomingDays = (count: number, from: string = todayInBerlin()): string[] =>
	Array.from({ length: count }, (_, i) => addDays(from, i + 1))

/** Every ISO day from `from` to `to` inclusive, or none if the range is empty. */
export const daysInRange = (from: string, to: string): string[] => {
	const days: string[] = []
	for (let day = from; day <= to; day = addDays(day, 1)) {
		days.push(day)
	}
	return days
}
