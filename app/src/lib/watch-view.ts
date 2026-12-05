// What the Preise area derives from a watch, in one place.
//
// Deliberately NOT in watch-history.ts: that module is bundled into the
// Background Runner, and none of this is needed there. Keeping the split means
// the runner never carries formatting code it cannot use.
//
// Everything here reads `observations` - the record of what the background run
// actually found. The card, the results table and the chart all render from
// these functions, so they cannot disagree about which day is cheapest or what
// the price did.

import { addDays, markCheapest, weekdayIndex } from './calendar.js'
import { MONTHS_SHORT } from './labels.js'
import { alertsOn, watchedDays } from './watch-check.js'
import { latestObservation, windowLowSeries, type WindowLowPoint } from './watch-history.js'
import { bookingGuidance, type BookingGuidance } from './booking-guidance.js'
import type { AltFare, CalendarCell, DayObservation, Watch, WatchConfig } from './types.js'

/**
 * One watched day, as the results table shows it.
 *
 * `observation === null` is NOT "no fare on this day". It means the rotating
 * cursor has not reached the day yet - a run prices six days, so a 28-day watch
 * needs about 75 minutes for a full pass. There is no stored state for "checked
 * and DB had nothing", so the table must never claim one.
 */
export interface WatchDayRow {
	isoDay: string
	observation: DayObservation | null
	/** The price before the current one, when this day has moved at least once. */
	previousPrice: number | null
	/** The cheapest priced day of the whole watch. Exactly one row carries it. */
	cheapest: boolean
	/**
	 * What a competing operator charged that day, when the run found one.
	 *
	 * Null covers both "not checked yet" and "nobody else runs this route" -
	 * deliberately the same, because a missing figure must never read as
	 * "nobody is cheaper".
	 */
	altFare: AltFare | null
	/** Useful context from this day alone, or null rather than a placeholder. */
	guidance: BookingGuidance | null
}

/**
 * Every day this watch covers, in travel order, with what is known about each.
 *
 * Built from `watchedDays`, the same function the background run uses to decide
 * what to price - so the table lists exactly the days that are checked, never a
 * day the run skips.
 */
export const watchDayRows = (watch: Watch, today: string, now = Date.now()): WatchDayRow[] => {
	const observations = watch.observations ?? {}
	const altFares = watch.altFares ?? {}
	const rows: WatchDayRow[] = watchedDays(watch, today).map(isoDay => {
		const points = observations[isoDay] ?? []
		const observation = latestObservation(observations, isoDay)
		return {
			isoDay,
			observation,
			previousPrice: points.length >= 2 ? points[points.length - 2].price : null,
			cheapest: false,
			altFare: altFares[isoDay] ?? null,
			guidance: bookingGuidance(watch, isoDay, now),
		}
	})

	let best: WatchDayRow | null = null
	for (const row of rows) {
		if (!row.observation) continue
		if (best === null || row.observation.price < (best.observation as DayObservation).price) best = row
	}
	if (best) best.cheapest = true
	return rows
}

/** The watch's own price line: the cheapest day of the window, as it moved. */
export const watchSeries = (watch: Watch, today: string): WindowLowPoint[] =>
	windowLowSeries(watch.observations, watchedDays(watch, today))

/**
 * The last time the watched low actually changed.
 *
 * Null while the watch has seen only one price - and that case is reported in
 * words ("noch keine Preisaenderung"), never as a delta of zero. A 0,00 reads
 * as a measured result; the truth is that nothing has been measured twice yet.
 */
export interface PriceMove {
	/** Negative when the fare fell, which is the news this app exists for. */
	delta: number
	/** The price it moved away from. */
	from: number
	/** When the new price was first seen. */
	at: number
}

export const lastMove = (series: WindowLowPoint[]): PriceMove | null => {
	if (series.length < 2) return null
	const now = series[series.length - 1]
	const before = series[series.length - 2]
	return { delta: now.price - before.price, from: before.price, at: now.at }
}

/**
 * The three reference points a price line is read against.
 *
 * `average` is weighted by how long each price HELD, not by how many points
 * were stored: a fare that sat at 39,99 for a week and spiked for an hour
 * averages near 39,99, while a plain mean of the points would put the two
 * equal. The series is a step function, so time-weighting is the only average
 * that describes it.
 */
export interface HistoryStats {
	low: number
	average: number
	high: number
	current: number
	/** How long the series spans, in whole days. */
	spanDays: number
}

export const historyStats = (series: WindowLowPoint[], now: number): HistoryStats | null => {
	if (series.length === 0) return null
	const current = series[series.length - 1].price
	let low = current
	let high = current
	let weighted = 0
	let span = 0
	for (let i = 0; i < series.length; i++) {
		const point = series[i]
		if (point.price < low) low = point.price
		if (point.price > high) high = point.price
		const until = i + 1 < series.length ? series[i + 1].at : now
		const held = Math.max(0, until - point.at)
		weighted += point.price * held
		span += held
	}
	return {
		low,
		high,
		current,
		average: span > 0 ? weighted / span : current,
		spanDays: Math.max(0, Math.round((now - series[0].at) / 86400_000)),
	}
}

/** How many of the watched days have been priced at least once. */
export const coverage = (rows: WatchDayRow[]): { priced: number, total: number } => ({
	priced: rows.filter(row => row.observation !== null).length,
	total: rows.length,
})

/**
 * The watched days as the search calendar draws them (2026-08 design, P3):
 * whole weeks from the Monday before the first day, the same tercile bands.
 *
 * A day the watch does not cover is `skipped` - shown, never asked - unless it
 * is already over, and a watched day the run has not reached is `pending`, so
 * the cell shows an ellipsis and not a dash that would claim "no fare".
 */
export const watchGridCells = (
	rows: WatchDayRow[],
	today: string,
	{ recurring = false }: { recurring?: boolean } = {},
): CalendarCell[] => {
	if (rows.length === 0) return []
	const byDay = new Map(rows.map(row => [row.isoDay, row]))
	const first = rows[0].isoDay
	const last = rows[rows.length - 1].isoDay
	const start = addDays(first, -weekdayIndex(first))
	const end = addDays(last, 6 - weekdayIndex(last))
	const cells: CalendarCell[] = []
	for (let isoDay = start; isoDay <= end; isoDay = addDays(isoDay, 1)) {
		const row = byDay.get(isoDay)
		if (!row) {
			// A weekday rule really did rule this day out; a fixed range simply
			// never included it, and only the first deserves the deselected-day hatch.
			cells.push(isoDay <= today
				? { isoDay, past: true }
				: recurring ? { isoDay, past: false, skipped: true } : { isoDay, past: false, blocked: true })
			continue
		}
		const observation = row.observation
		if (!observation) {
			cells.push({ isoDay, past: false, pending: true })
			continue
		}
		const connection = observation.connection
		cells.push({
			isoDay,
			past: false,
			resolved: true,
			price: observation.price,
			durationMs: connection?.durationMs ?? null,
			changes: connection?.changes ?? null,
			occupancy: connection?.occupancy ?? undefined,
			disruption: connection?.disruption ?? undefined,
		})
	}
	markCheapest(cells)
	return cells
}

/** "EZB-Kurs von gestern": where a foreign fare's euro figure comes from. */
export const rateLabel = (observedOn: string, today: string): string => {
	if (observedOn === today) return 'EZB-Kurs von heute'
	if (observedOn === addDays(today, -1)) return 'EZB-Kurs von gestern'
	const date = new Date(`${observedOn}T12:00:00Z`)
	return `EZB-Kurs vom ${date.getUTCDate()}. ${MONTHS_SHORT[date.getUTCMonth()]}.`
}

const elapsed = (at: number, now: number): { unit: 'min' | 'h' | 'Tag', count: number } => {
	const minutes = Math.round((now - at) / 60000)
	if (minutes < 60) return { unit: 'min', count: Math.max(1, minutes) }
	if (minutes < 24 * 60) return { unit: 'h', count: Math.round(minutes / 60) }
	return { unit: 'Tag', count: Math.max(1, Math.round(minutes / 1440)) }
}

/** "vor 12 min", "seit gestern", "seit 3 Tagen": when a price last moved. */
export const sinceLabel = (at: number, now: number): string => {
	const { unit, count } = elapsed(at, now)
	if (unit !== 'Tag') return `vor ${count} ${unit}`
	return count === 1 ? 'seit gestern' : `seit ${count} Tagen`
}

/** "seit 12 min", "seit gestern", "seit 3 Tagen": how long the price has held. */
export const heldLabel = (at: number, now: number): string => {
	const { unit, count } = elapsed(at, now)
	if (unit !== 'Tag') return `seit ${count} ${unit}`
	return count === 1 ? 'seit gestern' : `seit ${count} Tagen`
}

/**
 * What the checks will report, in the traveller's words.
 *
 * Derived the way `alertsOn` derives it, so no surface can promise a message
 * the run never sends: a limit means "under the limit", no limit means every
 * new low, and only exact dates or a weekday rule also report a rise.
 */
export const alertSentence = (dated: boolean): string =>
	'Meldung unter deinem Limit.' + (dated ? ' Auch ab 20 % Preisanstieg.' : '')

/** How often the checks run - said only where they run at all. */
export const scheduleSentence = (native: boolean): string => native
	? 'Automatische Pr\u00fcfungen im Hintergrund.'
	: 'Automatische Pr\u00fcfungen nur auf Android und iOS.'

/** The caption under one watch: its trigger, its rise rule, and the schedule. */
export const alertPromise = (watch: WatchConfig, _native: boolean): string => {
	const on = alertsOn(watch)
	const trigger = !on.everyLow
		? 'Meldung unter deinem Limit.'
		: watch.repeat
			? 'Je Termin bei neuem Tiefstpreis.'
			: 'Meldung bei neuem Tiefstpreis.'
	const rise = on.rises
		? ' Auch ab 20 % Preisanstieg.'
		: ''
	return `${trigger}${rise}`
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

export const alertFound = (watch: WatchConfig, row: WatchDayRow): AlertFound | null => {
	const observation = row.observation
	if (!observation) return null
	const lead = row.guidance?.kind === 'returned-low'
		? 'Wieder am Tiefstpreis'
		: row.guidance?.kind === 'above-prior-low' ? 'Preis gefallen' : 'Neuer Tiefstpreis'
	let limitNote: string | null = null
	if (watch.threshold !== null) {
		const under = Math.round((watch.threshold - observation.price) * 100) / 100
		if (under > 0) limitNote = `${under.toFixed(2).replace('.', ',')} \u20ac unter deinem Limit.`
		else if (under === 0) limitNote = 'genau dein Limit.'
	}
	return { lead, price: observation.price, previousPrice: row.previousPrice, limitNote }
}
