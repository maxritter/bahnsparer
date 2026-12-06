// Validity windows for regional ticket offers, read from DB's dated condition
// texts in German wall-clock time (`regional-ticket-recommendations.ts`).

import { addDays, berlinOffsetMs } from './calendar.js'
import type { RegionalTicketProduct } from './regional-ticket-catalog.js'
import { clockAt, dayAt, validDay } from './regional-ticket-recommendations-clock.js'
import type { FareOffer } from './types.js'

/** Validity as [from, until] epoch milliseconds. */
export type ValidityWindow = [number, number]

const HOUR_MS = 3_600_000

/** German wall-clock boundaries, with the app's existing DST rules. */
export const wallInstant = (day: string, hours: number, minutes = 0): number => {
	const wall = new Date(`${day}T${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:00Z`).getTime()
	let instant = wall - berlinOffsetMs(new Date(wall))
	instant = wall - berlinOffsetMs(new Date(instant))
	return instant
}

export const scheduledInstant = (value: string): number => {
	// Unzoned web-API times are German wall-clock times, not the device timezone.
	const local = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value)
	if (!local) {
		return new Date(value).getTime()
	}
	const day = local[1]
	const clock = clockAt(local, 2)
	const seconds = Number(local[4] ?? '0')
	if (day === undefined || !validDay(day)) {
		return Number.NaN
	}
	if (!clock || seconds >= 60) {
		return Number.NaN
	}
	return wallInstant(day, clock.hours, clock.minutes) + seconds * 1000
}

export const sameInstant = (a: string, b: string): boolean => {
	const left = scheduledInstant(a)
	return Number.isFinite(left) && left === scheduledInstant(b)
}

const MONTHS: Record<string, string> = {
	jan: '01', januar: '01', feb: '02', februar: '02', m\u00e4r: '03', m\u00e4rz: '03', mrz: '03',
	apr: '04', april: '04', mai: '05', jun: '06', juni: '06', jul: '07', juli: '07',
	aug: '08', august: '08', sep: '09', sept: '09', september: '09', okt: '10', oktober: '10',
	nov: '11', november: '11', dez: '12', dezember: '12',
}
const datedText = (text: string): string => text.toLowerCase().replaceAll(
	/(\d{1,2})\.\s*([a-z\u00e4]+)\.?\s+(\d{4})/g,
	(all, day: string, month: string, year: string) => MONTHS[month]
		? `${day.padStart(2, '0')}.${MONTHS[month]}.${year}` : all,
)
export const providerText = (offer: FareOffer): string => datedText(
	(offer.regionalEvidence?.conditions ?? []).map(c => `${c.shortText} ${c.longText}`).join(' '),
)

const DATED_RANGE = /(?:am|vom)\s+(\d{2})\.(\d{2})\.(\d{4}).{0,30}?(?:ab|von)\s+(\d{1,2}):(\d{2})\s*(?:-|\u2013|bis)\s*(\d{1,2}):(\d{2})/
const VALID_FROM = /(?:g\u00fcltig\s+)?ab\s+(\d{2})\.(\d{2})\.(\d{4}),?\s*(\d{1,2}):(\d{2})/
const VALID_UNTIL = /(?:g\u00fcltig\s+)?bis\s+(\d{2})\.(\d{2})\.(\d{4}),?\s*(\d{1,2}):(\d{2})/
const VALIDITY_DATE = /(?:am|ab|vom)\s*(?::\s*)?(\d{2})\.(\d{2})\.(\d{4})/

/** A provider range "am DD.MM.YYYY ... ab HH:MM - HH:MM", ending the next day when it wraps. */
const datedRangeWindow = (range: RegExpExecArray, text: string): ValidityWindow | null => {
	const day = dayAt(range, 1)
	const start = clockAt(range, 4)
	const end = clockAt(range, 6)
	if (day === null || !start || !end) {
		return null
	}
	const startsAt = start.hours * 60 + start.minutes
	const endsAt = end.hours * 60 + end.minutes
	const endsNextDay = /folgetag|n\u00e4chsten tag/.test(text) || endsAt <= startsAt
	const untilDay = endsNextDay ? addDays(day, 1) : day
	return [
		wallInstant(day, start.hours, start.minutes),
		wallInstant(untilDay, end.hours, end.minutes),
	]
}

/**
 * A "gueltig ab/bis DD.MM.YYYY, HH:MM" stamp as an instant: undefined when the
 * text has no such stamp (absent stamps pass), null when it is invalid.
 */
const stampInstant = (pattern: RegExp, text: string): number | null | undefined => {
	const stamp = pattern.exec(text)
	if (!stamp) {
		return undefined
	}
	const day = dayAt(stamp, 1)
	const clock = clockAt(stamp, 4)
	return day !== null && clock ? wallInstant(day, clock.hours, clock.minutes) : null
}

const isWeekend = (day: string): boolean => {
	const weekday = new Date(`${day}T12:00:00Z`).getUTCDay()
	return weekday === 0 || weekday === 6
}

const startsAtMidnight = (product: RegionalTicketProduct, day: string, text: string): boolean =>
	product.time === 'all-day' || isWeekend(day) || /ganzt\u00e4gig|ab 0(?:0)?[: ]/.test(text)

/** The product's fixed daily window on the one date the provider names. */
const dailyWindow = (product: RegionalTicketProduct, text: string): ValidityWindow | null => {
	// A dated validity sentence is required even when the rule is a fixed daily window.
	const date = VALIDITY_DATE.exec(text)
	if (!date || /ab sofort/.test(text)) {
		return null
	}
	const day = dayAt(date, 1)
	if (day === null) {
		return null
	}
	if (product.time === 'night') {
		return [wallInstant(day, 18), wallInstant(addDays(day, 1), 7)]
	}
	// Bayern's 06/07 boundary has holiday exceptions: without an explicit range do not guess.
	if (product.time === 'bayern-night') {
		return null
	}
	const from = startsAtMidnight(product, day, text) ? 0 : 9
	return [wallInstant(day, from), wallInstant(addDays(day, 1), product.time === 'hessen' ? 5 : 3)]
}

export const validity = (product: RegionalTicketProduct, offer: FareOffer): ValidityWindow | null => {
	const text = providerText(offer)
	// The dated provider range wins over generic weekday/holiday assumptions.
	const range = DATED_RANGE.exec(text)
	if (range) {
		return datedRangeWindow(range, text)
	}
	const start = stampInstant(VALID_FROM, text)
	const end = stampInstant(VALID_UNTIL, text)
	if (start === null || end === null) {
		return null
	}
	if (start !== undefined && end !== undefined) {
		return [start, end + 60_000]
	}
	if (product.time === 'rolling') {
		return start === undefined ? null : [start, start + 24 * HOUR_MS]
	}
	return dailyWindow(product, text)
}
