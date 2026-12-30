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
import { watchedDays } from './watch-check.js'
import { latestObservation, windowLowSeries, type WindowLowPoint } from './watch-history.js'
import { bookingGuidance, type BookingGuidance } from './booking-guidance.js'
import { hasDeutschlandTicket, type AltFare, type CalendarCell, type DayObservation, type Watch } from './types.js'

export {
	alertFound,
	alertPromise,
	alertSentence,
	heldLabel,
	rateLabel,
	scheduleSentence,
	sinceLabel,
	type AlertFound,
} from './watch-view-labels.js'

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

/** Flags the one cheapest priced row; the earliest wins a tie. */
const markCheapestRow = (rows: WatchDayRow[]): void => {
	let best: { row: WatchDayRow, price: number } | null = null
	for (const row of rows) {
		if (row.observation && (best === null || row.observation.price < best.price)) {
			best = { row, price: row.observation.price }
		}
	}
	if (best) {
		best.row.cheapest = true
	}
}

/**
 * Every day this watch covers, in travel order, with what is known about each.
 *
 * Built from `watchedDays`, the same function the background run uses to decide
 * what to price - so the table lists exactly the days that are checked, never a
 * day the run skips.
 */
/** Whether this watch's options allow competing-operator alternatives at all. */
const allowsAltFares = (watch: Watch): boolean => {
	if (watch.options.deutschlandTicketOnly || hasDeutschlandTicket(watch.options.travellers)) {
		return false
	}
	const products = watch.options.products.length > 0 ? watch.options.products : ['ICE']
	return products.includes('EC_IC') || products.includes('IR')
}

export const watchDayRows = (watch: Watch, today: string, now = Date.now()): WatchDayRow[] => {
	const observations = watch.observations ?? {}
	const hidden = watch.filters?.hiddenOperators ?? []
	const altFares = allowsAltFares(watch) ? (watch.altFares ?? {}) : {}
	const rows: WatchDayRow[] = watchedDays(watch, today).map(isoDay => {
		const points = observations[isoDay] ?? []
		const observation = latestObservation(observations, isoDay)
		const storedAlt = altFares[isoDay] ?? null
		const altFare = storedAlt && (!storedAlt.providerId || !hidden.includes(storedAlt.providerId))
			? storedAlt
			: null
		return {
			isoDay,
			observation,
			previousPrice: points.at(-2)?.price ?? null,
			cheapest: false,
			altFare,
			guidance: bookingGuidance(watch, isoDay, now),
		}
	})

	markCheapestRow(rows)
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
	if (series.length < 2) {
		return null
	}
	const now = series.at(-1)
	const before = series.at(-2)
	if (!now || !before) {
		return null
	}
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

/** The mean price weighted by how long each price held, or null over no time. */
const timeWeightedAverage = (series: WindowLowPoint[], now: number): number | null => {
	let weighted = 0
	let span = 0
	for (const [index, point] of series.entries()) {
		const until = series[index + 1]?.at ?? now
		const held = Math.max(0, until - point.at)
		weighted += point.price * held
		span += held
	}
	return span > 0 ? weighted / span : null
}

export const historyStats = (series: WindowLowPoint[], now: number): HistoryStats | null => {
	const latest = series.at(-1)
	const first = series[0]
	if (!latest || !first) {
		return null
	}
	const current = latest.price
	const prices = series.map(point => point.price)
	return {
		low: Math.min(...prices),
		high: Math.max(...prices),
		current,
		average: timeWeightedAverage(series, now) ?? current,
		spanDays: Math.max(0, Math.round((now - first.at) / 86_400_000)),
	}
}

/** How many of the watched days have been priced at least once. */
export const coverage = (rows: WatchDayRow[]): { priced: number, total: number } => ({
	priced: rows.filter(row => row.observation !== null).length,
	total: rows.length,
})

/** A calendar day the watch does not cover. */
const uncoveredCell = (isoDay: string, today: string, recurring: boolean): CalendarCell => {
	if (isoDay <= today) {
		return { isoDay, past: true }
	}
	// A weekday rule really did rule this day out; a fixed range simply
	// never included it, and only the first deserves the deselected-day hatch.
	return recurring ? { isoDay, past: false, skipped: true } : { isoDay, past: false, blocked: true }
}

/** A watched day: pending until the run has priced it. */
const watchedCell = (isoDay: string, observation: DayObservation | null): CalendarCell => {
	if (!observation) {
		return { isoDay, past: false, pending: true }
	}
	const connection = observation.connection
	return {
		isoDay,
		past: false,
		resolved: true,
		price: observation.price,
		durationMs: connection?.durationMs ?? null,
		changes: connection?.changes ?? null,
		occupancy: connection?.occupancy ?? undefined,
		disruption: connection?.disruption ?? undefined,
	}
}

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
	const firstRow = rows[0]
	const lastRow = rows.at(-1)
	if (!firstRow || !lastRow) {
		return []
	}
	const byDay = new Map(rows.map(row => [row.isoDay, row]))
	const first = firstRow.isoDay
	const last = lastRow.isoDay
	const start = addDays(first, -weekdayIndex(first))
	const end = addDays(last, 6 - weekdayIndex(last))
	const cells: CalendarCell[] = []
	for (let isoDay = start; isoDay <= end; isoDay = addDays(isoDay, 1)) {
		const row = byDay.get(isoDay)
		cells.push(row ? watchedCell(isoDay, row.observation) : uncoveredCell(isoDay, today, recurring))
	}
	markCheapest(cells)
	return cells
}
