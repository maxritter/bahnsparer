// The traveller-facing sentences the Preise area derives from a watch.
//
// Split out of watch-view.ts, which re-exports every name here, so callers keep
// importing from one place.

import { addDays } from './calendar.js'
import { euroCents } from './filters-format.js'
import { MONTHS_SHORT } from './labels.js'
import { alertsOn } from './watch-check.js'
import type { BookingGuidance } from './booking-guidance.js'
import type { WatchConfig } from './types.js'
import type { WatchDayRow } from './watch-view.js'

const UNDER_LIMIT = 'Meldung unter deinem Limit.'
const RISE_NOTE = ' Auch ab 20 % Preisanstieg.'
const SINCE_YESTERDAY = 'seit gestern'

/** "EZB-Kurs von gestern": where a foreign fare's euro figure comes from. */
export const rateLabel = (observedOn: string, today: string): string => {
	if (observedOn === today) {
		return 'EZB-Kurs von heute'
	}
	if (observedOn === addDays(today, -1)) {
		return 'EZB-Kurs von gestern'
	}
	const date = new Date(`${observedOn}T12:00:00Z`)
	return `EZB-Kurs vom ${date.getUTCDate()}. ${MONTHS_SHORT[date.getUTCMonth()]}.`
}

const elapsed = (at: number, now: number): { unit: 'min' | 'h' | 'Tag', count: number } => {
	const minutes = Math.round((now - at) / 60000)
	if (minutes < 60) {
		return { unit: 'min', count: Math.max(1, minutes) }
	}
	if (minutes < 24 * 60) {
		return { unit: 'h', count: Math.round(minutes / 60) }
	}
	return { unit: 'Tag', count: Math.max(1, Math.round(minutes / 1440)) }
}

const daysLabel = (count: number): string => (count === 1 ? SINCE_YESTERDAY : `seit ${count} Tagen`)

/** "vor 12 min", "seit gestern", "seit 3 Tagen": when a price last moved. */
export const sinceLabel = (at: number, now: number): string => {
	const { unit, count } = elapsed(at, now)
	if (unit !== 'Tag') {
		return `vor ${count} ${unit}`
	}
	return daysLabel(count)
}

/** "seit 12 min", "seit gestern", "seit 3 Tagen": how long the price has held. */
export const heldLabel = (at: number, now: number): string => {
	const { unit, count } = elapsed(at, now)
	if (unit !== 'Tag') {
		return `seit ${count} ${unit}`
	}
	return daysLabel(count)
}

/**
 * What the checks will report, in the traveller's words.
 *
 * Derived the way `alertsOn` derives it, so no surface can promise a message
 * the run never sends: a limit means "under the limit", no limit means every
 * new low, and only exact dates or a weekday rule also report a rise.
 */
export const alertSentence = (dated: boolean): string =>
	UNDER_LIMIT + (dated ? RISE_NOTE : '')

/** How often the checks run - said only where they run at all. */
export const scheduleSentence = (native: boolean): string => native
	? 'Automatische Pr\u00fcfungen im Hintergrund.'
	: 'Automatische Pr\u00fcfungen nur auf Android und iOS.'

const triggerSentence = (watch: WatchConfig, everyLow: boolean): string => {
	if (!everyLow) {
		return UNDER_LIMIT
	}
	return watch.repeat ? 'Je Termin bei neuem Tiefstpreis.' : 'Meldung bei neuem Tiefstpreis.'
}

/** The caption under one watch: its trigger, its rise rule, and the schedule. */
export const alertPromise = (watch: WatchConfig, _native: boolean): string => {
	const on = alertsOn(watch)
	const rise = on.rises ? RISE_NOTE : ''
	return `${triggerSentence(watch, on.everyLow)}${rise}`
}

/**
 * The line a tapped notification lands on (P4): what the price did, and how
 * far under the limit it sits. Null while the day carries no price.
 */
export interface AlertFound {
	lead: string
	price: number
	previousPrice: number | null
	limitNote: string | null
}

const LEADS: Record<BookingGuidance['kind'], string> = {
	'returned-low': 'Wieder am Tiefstpreis',
	'above-prior-low': 'Preis gefallen',
}

const limitNoteFor = (threshold: number | null, price: number): string | null => {
	if (threshold === null) {
		return null
	}
	const underCents = euroCents(threshold) - euroCents(price)
	if (underCents > 0) {
		return `${(underCents / 100).toFixed(2).replace('.', ',')} \u20ac unter deinem Limit.`
	}
	return underCents === 0 ? 'genau dein Limit.' : null
}

export const alertFound = (watch: WatchConfig, row: WatchDayRow): AlertFound | null => {
	const observation = row.observation
	if (!observation) {
		return null
	}
	return {
		lead: row.guidance ? LEADS[row.guidance.kind] : 'Neuer Tiefstpreis',
		price: observation.price,
		previousPrice: row.previousPrice,
		limitNote: limitNoteFor(watch.threshold, observation.price),
	}
}
