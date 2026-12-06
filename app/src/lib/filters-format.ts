// Connection measures and their display formats: Berlin clock times, waits,
// durations, occupancy labels and euro amounts. Split from filters.ts, which
// re-exports every name here, so the filters read apart from the formatting.

import { berlinOffsetMs } from './calendar.js'
import type { Connection, Occupancy } from './types.js'

export const MINUTE_MS = 60_000

/** Minutes after local Berlin midnight for an ISO timestamp. */
export const minutesIntoDay = (iso: string): number => {
	const instant = new Date(iso)
	const local = new Date(instant.getTime() + berlinOffsetMs(instant))
	return local.getUTCHours() * 60 + local.getUTCMinutes()
}

/** Local Berlin calendar day for an ISO timestamp, as "YYYY-MM-DD". */
const berlinDay = (iso: string): string => {
	const instant = new Date(iso)
	return new Date(instant.getTime() + berlinOffsetMs(instant)).toISOString().slice(0, 10)
}

/**
 * Whether the journey is still running at midnight.
 *
 * Compared as Berlin calendar days rather than as elapsed hours: a 23:40 to
 * 00:20 hop is twenty minutes long and unmistakably a night trip, while an
 * eight-hour daytime run is not.
 */
export const isOvernight = (connection: Connection): boolean =>
	berlinDay(connection.arrival) > berlinDay(connection.departure)

/**
 * Minutes spent standing on platforms, summed over every change.
 *
 * Walking sections count as riding, not waiting - the traveller is moving and
 * has no choice about it. What this measures is the dead time a list of
 * departure and arrival times hides: "9 h 01 min, 1 Umstieg" says nothing about
 * the 84 of those minutes spent in Augsburg.
 */
export const transferWaitMinutes = (connection: Connection): number => {
	let total = 0
	for (let index = 1; index < connection.legs.length; index++) {
		const gap = transferMinutes(connection.legs[index - 1].arrival, connection.legs[index].departure)
		if (gap !== null && gap > 0) {
			total += gap
		}
	}
	return total
}

/** Parses "9", "9:30" or "09:30" into minutes after midnight. Null if invalid. */
export const parseTimeOfDay = (value: string): number | null => {
	const trimmed = value.trim()
	if (!trimmed) {
		return null
	}
	const match = /^(\d{1,2})(?::(\d{2}))?$/.exec(trimmed)
	if (!match) {
		return null
	}
	const hours = Number(match[1])
	const minutes = match[2] === undefined ? 0 : Number(match[2])
	if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
		return null
	}
	return hours * 60 + minutes
}

/**
 * One of DB's six time-of-day windows, as a range.
 *
 * The strip used to print the window's START time, so "00:00" over a fare read
 * as a departure at midnight rather than as "sometime before seven" - the
 * single most misread thing on the day screen. A range cannot be read that way.
 *
 * The last window ends at 00:00 on the FOLLOWING day, which formatted naively
 * gives "19-00". Midnight at the end of a range is 24.
 */
export const windowLabel = (from: string, to: string): string => {
	// Berlin hours, the same clock the departure filter reads: DB's bounds carry
	// no zone, so the raw UTC hour named a summer window "22-05" that DB calls
	// 00-07 (found while wiring the filter sheet to the bands, 2026-09-05).
	const startHour = Math.floor(minutesIntoDay(from) / 60)
	const endHour = Math.floor(minutesIntoDay(to) / 60)
	const pad = (hour: number): string => String(hour).padStart(2, '0')
	return `${pad(startHour)}\u2013${endHour === 0 ? '24' : pad(endHour)}`
}

export const formatTimeOfDay = (minutes: number | null): string => {
	if (minutes === null) {
		return ''
	}
	return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

/** Highest expected occupancy across both classes, or 0 when unknown. */
export const occupancyLevel = (occupancy: Occupancy | null, firstClass: boolean): number => {
	if (!occupancy) {
		return 0
	}
	return firstClass ? occupancy.first : occupancy.second
}

export const OCCUPANCY_LABELS = ['', 'gering', 'mittel', 'hoch', 'sehr hoch']

/** Attributive form, for "... Auslastung erwartet". German declines; "mittele" does not exist. */
export const OCCUPANCY_ATTRIBUTIVE = ['', 'geringe', 'mittlere', 'hohe', 'sehr hohe']

export const formatOccupancy = (level: number): string => OCCUPANCY_LABELS[level] ?? ''

export const formatDuration = (ms: number | null | undefined): string => {
	if (!ms) {
		return ''
	}
	const totalMinutes = Math.round(ms / MINUTE_MS)
	const hours = Math.floor(totalMinutes / 60)
	const minutes = totalMinutes % 60
	return hours ? `${hours} h ${String(minutes).padStart(2, '0')} min` : `${minutes} min`
}

/**
 * The duration as a row anchor: "3 h 58" beside a clock that already says the
 * unit, "45 min" under the hour (2026-08 design). `formatDuration` keeps the
 * full "3 h 58 min" for running text.
 */
export const formatDurationCompact = (ms: number | null | undefined): string => {
	if (!ms) {
		return ''
	}
	const totalMinutes = Math.round(ms / MINUTE_MS)
	const hours = Math.floor(totalMinutes / 60)
	const minutes = totalMinutes % 60
	return hours ? `${hours} h ${String(minutes).padStart(2, '0')}` : `${minutes} min`
}

/**
 * A delay stated in minutes, said in hours once it passes one.
 *
 * "73 min Verspaetung" makes the reader convert; a tester asked for hours and
 * minutes (2026-08-20). Below the hour the plain minutes stay - they carry the
 * number as it is felt on the platform. Unlike formatDuration this pads
 * nothing: a duration column aligns "1 h 08 min" against its neighbours, but a
 * delay stands inline in a sentence, where "1 h 8 min" reads and "1 h 08 min"
 * stutters - as does "2 h 00 min" against a plain "2 h".
 */
export const delayLabel = (minutes: number): string => {
	if (minutes < 60) {
		return `${minutes} min`
	}
	const hours = Math.floor(minutes / 60)
	const rest = minutes % 60
	return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

/**
 * Duration for the calendar cell, which is one seventh of the screen - about
 * 50px on a phone. "7 h 18 min" is wider than that and wrapped onto two lines
 * in every cell of the grid; "7:18 h" fits on one.
 */
export const formatDurationShort = (ms: number | null | undefined): string => {
	if (!ms) {
		return ''
	}
	const totalMinutes = Math.round(ms / MINUTE_MS)
	const hours = Math.floor(totalMinutes / 60)
	const minutes = totalMinutes % 60
	return hours ? `${hours}:${String(minutes).padStart(2, '0')} h` : `${minutes} min`
}

/**
 * The duration a calendar cell can hold: whole hours from ten hours on
 * ("12 h"), because "11:37 h" is seven characters for a 46 px column and was
 * cut to "11:37…" on the Pixel (Max, 2026-09-08). The exact time stands on
 * the Zug step, one tap away.
 */
export const formatDurationCell = (ms: number | null | undefined): string => {
	if (!ms) {
		return ''
	}
	const totalMinutes = Math.round(ms / MINUTE_MS)
	return totalMinutes >= 600 ? `${Math.round(totalMinutes / 60)} h` : formatDurationShort(ms)
}

export const formatClock = (iso: string): string => {
	const instant = new Date(iso)
	const local = new Date(instant.getTime() + berlinOffsetMs(instant))
	return `${String(local.getUTCHours()).padStart(2, '0')}:${String(local.getUTCMinutes()).padStart(2, '0')}`
}

/**
 * Waiting time between two consecutive legs, in minutes. Returns null when
 * either timestamp is missing, which happens for walking sections DB does not
 * timestamp.
 */
export const transferMinutes = (arrival: string, departure: string): number | null => {
	if (!arrival || !departure) {
		return null
	}
	const gap = new Date(departure).getTime() - new Date(arrival).getTime()
	if (!Number.isFinite(gap) || gap < 0) {
		return null
	}
	return Math.round(gap / MINUTE_MS)
}

/** Euro amount with a German decimal comma, without the currency symbol. */
export const formatEuro = (value: number): string => value.toFixed(2).replace('.', ',')
