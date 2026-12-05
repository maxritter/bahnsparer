import { addDays, buildGrid, daysBetween, daysInRange, MAX_RANGE_DAYS, weekdayIndex } from './calendar.js'
import type { CalendarCell } from './types.js'

/** Explicit additions in Tag; this never widens the initial search or runner budget. */
export const MAX_COMPARISON_DAYS = 31

export interface ComparisonRange {
	from: string
	until: string
}

export interface ComparisonExtension {
	kind: 'next' | 'month'
	until: string
}

export const comparisonExtensions = (range: ComparisonRange, horizon: string | null): ComparisonExtension[] => {
	const ceiling = addDays(range.from, MAX_COMPARISON_DAYS - 1)
	const cap = horizon !== null && horizon < ceiling ? horizon : ceiling
	if (range.until >= cap) return []
	const next = addDays(range.until, MAX_RANGE_DAYS)
	const nextUntil = next < cap ? next : cap
	const month = new Date(`${range.from}T12:00:00Z`)
	const monthEnd = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0, 12)).toISOString().slice(0, 10)
	const choices: ComparisonExtension[] = []
	if (nextUntil !== monthEnd) choices.push({ kind: 'next', until: nextUntil })
	if (monthEnd > range.until && monthEnd <= cap) choices.push({ kind: 'month', until: monthEnd })
	return choices
}

/** Restore only actual prior search days: old grid padding is not a loaded result. */
export const prepareComparisonCells = (
	previous: CalendarCell[], range: ComparisonRange, today: string,
): CalendarCell[] => {
	const known = new Map(previous.filter(cell => !cell.past).map(cell => [cell.isoDay, cell]))
	const weeks = Math.ceil((weekdayIndex(range.from) + daysBetween(range.from, range.until) + 1) / 7)
	return buildGrid(weeks, range.from, { until: range.until, today, includeToday: range.from === today })
		.map(cell => !cell.past && known.has(cell.isoDay) ? { ...known.get(cell.isoDay)!, skipped: false } : cell)
}

export const missingComparisonDays = (
	cells: CalendarCell[], range: ComparisonRange, weekdays: readonly number[], today: string,
	horizon: string | null = null, minDay?: string,
): string[] => {
	const known = new Map(cells.map(cell => [cell.isoDay, cell]))
	return daysInRange(range.from, range.until).filter(isoDay => {
		if (isoDay < today || (horizon !== null && isoDay > horizon) ||
			(minDay !== undefined && isoDay < minDay) || !weekdays.includes(weekdayIndex(isoDay))) return false
		const cell = known.get(isoDay)
		if (!cell || cell.past || cell.failed) return true
		return !cell.pending && !(cell.resolved || cell.fromCache || typeof cell.price === 'number' || cell.intervals)
	})
}

/** Weekday selection is presentation state. Never mutate or discard the source fares. */
export const maskComparisonCells = (cells: CalendarCell[], weekdays: readonly number[]): CalendarCell[] =>
	cells.map(cell => !cell.past && !weekdays.includes(weekdayIndex(cell.isoDay))
		? { ...cell, skipped: true, price: undefined, intervals: [], isCheapest: false, priceTier: undefined }
		: cell)

export const comparisonPage = (
	cells: CalendarCell[], range: ComparisonRange, anchor: string,
): ComparisonRange & { cells: CalendarCell[] } => {
	const page = Math.max(0, Math.min(
		Math.floor(daysBetween(range.from, anchor) / MAX_RANGE_DAYS),
		Math.floor(daysBetween(range.from, range.until) / MAX_RANGE_DAYS),
	))
	const from = addDays(range.from, page * MAX_RANGE_DAYS)
	const last = addDays(from, MAX_RANGE_DAYS - 1)
	const until = last < range.until ? last : range.until
	const beginning = addDays(from, -weekdayIndex(from))
	const end = addDays(until, 6 - weekdayIndex(until))
	const indexed = new Map(cells.map(cell => [cell.isoDay, cell]))
	return {
		from, until,
		cells: daysInRange(beginning, end).map(isoDay => isoDay < from || isoDay > until
			? { isoDay, past: true }
			: indexed.get(isoDay) ?? { isoDay, past: false }),
	}
}

/** Comparisons may never crown a partial, deselected, past or unpriced day. */
export const completeComparisonCells = (cells: CalendarCell[], minDay?: string): CalendarCell[] =>
	cells.filter(cell => !cell.past && !cell.skipped && !cell.partial &&
		(minDay === undefined || cell.isoDay >= minDay) && typeof cell.price === 'number')
