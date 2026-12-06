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
	if (range.until >= cap) {
		return []
	}
	const next = addDays(range.until, MAX_RANGE_DAYS)
	const nextUntil = next < cap ? next : cap
	const month = new Date(`${range.from}T12:00:00Z`)
	const monthEnd = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0, 12)).toISOString().slice(0, 10)
	const choices: ComparisonExtension[] = []
	if (nextUntil !== monthEnd) {
		choices.push({ kind: 'next', until: nextUntil })
	}
	if (monthEnd > range.until && monthEnd <= cap) {
		choices.push({ kind: 'month', until: monthEnd })
	}
	return choices
}

/** Restore only actual prior search days: old grid padding is not a loaded result. */
export const prepareComparisonCells = (
	previous: CalendarCell[], range: ComparisonRange, today: string,
): CalendarCell[] => {
	const known = new Map(previous.filter(cell => !cell.past).map(cell => [cell.isoDay, cell]))
	const weeks = Math.ceil((weekdayIndex(range.from) + daysBetween(range.from, range.until) + 1) / 7)
	return buildGrid(weeks, range.from, { until: range.until, today, includeToday: range.from === today })
		.map(cell => {
			const prior = cell.past ? undefined : known.get(cell.isoDay)
			return prior ? { ...prior, skipped: false } : cell
		})
}

const isOutsideWindow = (isoDay: string, today: string, horizon: string | null, minDay?: string): boolean =>
	isoDay < today || (horizon !== null && isoDay > horizon) || (minDay !== undefined && isoDay < minDay)

const hasLoadedFare = (cell: CalendarCell): boolean =>
	Boolean(cell.resolved || cell.fromCache || typeof cell.price === 'number' || cell.intervals)

const needsComparisonFetch = (cell: CalendarCell | undefined): boolean => {
	if (!cell || cell.past || cell.failed) {
		return true
	}
	return !cell.pending && !hasLoadedFare(cell)
}

export type ComparisonWindow = { today: string, horizon?: string | null, minDay?: string }

export const missingComparisonDays = (
	cells: CalendarCell[], range: ComparisonRange, weekdays: readonly number[], window: ComparisonWindow,
): string[] => {
	const { today, horizon = null, minDay } = window
	const known = new Map(cells.map(cell => [cell.isoDay, cell]))
	return daysInRange(range.from, range.until).filter(isoDay => {
		if (isOutsideWindow(isoDay, today, horizon, minDay) || !weekdays.includes(weekdayIndex(isoDay))) {
			return false
		}
		return needsComparisonFetch(known.get(isoDay))
	})
}

/** Weekday selection is presentation state. Never mutate or discard the source fares. */
export const maskComparisonCells = (cells: CalendarCell[], weekdays: readonly number[]): CalendarCell[] =>
	cells.map(cell => cell.past || weekdays.includes(weekdayIndex(cell.isoDay))
		? cell
		: { ...cell, skipped: true, price: undefined, intervals: [], isCheapest: false, priceTier: undefined })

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
		cells: daysInRange(beginning, end).map(isoDay => {
			if (isoDay < from || isoDay > until) {
				return { isoDay, past: true }
			}
			return indexed.get(isoDay) ?? { isoDay, past: false }
		}),
	}
}

const isComparableCell = (cell: CalendarCell): boolean =>
	!cell.past && !cell.skipped && !cell.partial && typeof cell.price === 'number'

/** Comparisons may never crown a partial, deselected, past or unpriced day. */
export const completeComparisonCells = (cells: CalendarCell[], minDay?: string): CalendarCell[] =>
	cells.filter(cell => isComparableCell(cell) && (minDay === undefined || cell.isoDay >= minDay))
