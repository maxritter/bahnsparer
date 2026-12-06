import type { PoolResult } from './throttle.js'
import { cheapestUnderFilters } from './filters.js'
import type { CachedDay } from './history.js'
import type { CalendarCell, DayFares, FareFilters } from './types.js'
import { daysBetween } from './calendar-dates.js'

type CellListener = ((cell: CalendarCell) => void) | undefined

/** A day DB answered, priced under the current filters. */
export const resolvedCell = (cell: CalendarCell, day: DayFares, filters: FareFilters, firstClass: boolean): CalendarCell => {
	const { intervals } = day
	const best = cheapestUnderFilters(intervals, filters, firstClass)
	return {
		...cell,
		pending: false,
		failed: false,
		resolved: true,
		fromNow: day.fromNow === true,
		laterPending: day.laterPending === true,
		firstClassFareChecked: day.firstClassFareChecked,
		fareUnavailable: day.fareUnavailable,
		// Kept so filter changes and the day detail view need no further request.
		intervals,
		price: best?.price ?? null,
		durationMs: best?.durationMs ?? null,
		changes: best?.changes ?? null,
		partial: best?.partial === true,
		occupancy: best?.occupancy ?? null,
		disruption: best?.disruption ?? null,
	}
}

/** Fills a cell from a stored summary. No connections, so no filtering. */
const restoredCell = (cell: CalendarCell, day: CachedDay): CalendarCell => ({
	...cell,
	pending: false,
	failed: false,
	resolved: true,
	fromCache: true,
	firstClassFareChecked: day.firstClassFareChecked,
	fareUnavailable: day.fareUnavailable,
	intervals: day.intervals.map(interval => ({ ...interval, connections: [] })),
	price: day.price,
	durationMs: day.durationMs,
	changes: day.changes,
	partial: day.partial,
	// A summary written before these existed carries neither, and the grid
	// must render that as unknown rather than as an all-clear.
	occupancy: day.occupancy ?? null,
	disruption: day.disruption ?? null,
})

/** A stored summary answers the day; in first class only once its fare was checked. */
const usableSummary = (hit: CachedDay | undefined, firstClass: boolean): hit is CachedDay =>
	hit !== undefined && (!firstClass || hit.firstClassFareChecked === true)

/**
 * Restores every cached day and marks the others worth a request as pending.
 * Returns the indexes of the pending cells, in grid order.
 */
export const queueDays = (
	cells: CalendarCell[],
	{ cached, firstClass, onlyDays, onCell }: {
		cached: Record<string, CachedDay> | undefined
		firstClass: boolean
		onlyDays: readonly string[] | undefined
		onCell: CellListener
	},
): number[] => {
	const pending: number[] = []
	const allowed = onlyDays === undefined ? null : new Set(onlyDays)
	for (let index = 0; index < cells.length; index++) {
		const cell = cells[index]
		// A de-selected weekday is skipped BEFORE the cache is consulted, so a day
		// still held from an earlier full-week search is not restored either. That
		// is deliberate rather than a missed free answer: a restored price makes
		// the cell priced, and a priced cell can win `markCheapest` and become the
		// day the grid highlights - a Tuesday the traveller has just said they
		// cannot travel on.
		if (cell.past || cell.skipped) {
			continue
		}
		const hit = cached?.[cell.isoDay]
		if (usableSummary(hit, firstClass)) {
			cells[index] = restoredCell(cell, hit)
			onCell?.(cells[index])
		} else if (allowed === null || allowed.has(cell.isoDay)) {
			cells[index] = { ...cell, pending: true }
			pending.push(index)
		}
	}
	return pending
}

/** Nearest to the named day first; equally near days keep grid order. */
export const byDistanceFrom = (cells: CalendarCell[], priorityDay: string) => (left: number, right: number): number => {
	const leftDistance = Math.abs(daysBetween(priorityDay, cells[left].isoDay))
	const rightDistance = Math.abs(daysBetween(priorityDay, cells[right].isoDay))
	return leftDistance - rightDistance || left - right
}

export const addNewMessages = (messages: string[], incoming: string[]): void => {
	for (const message of incoming) {
		if (!messages.includes(message)) {
			messages.push(message)
		}
	}
}

/** The later of two known last bookable days. */
export const laterBookableDay = (current: string | null, reported: string | null | undefined): string | null => {
	if (!reported) {
		return current
	}
	return current === null || reported > current ? reported : current
}

/**
 * A queued task cancelled before its request is still unknown. Only a
 * request that actually failed gets a retry state after pool retries end.
 */
export const settleUnfinished = (
	cells: CalendarCell[],
	pending: number[],
	started: Set<number>,
	results: Array<PoolResult<CalendarCell>>,
	onCell: CellListener,
): void => {
	for (let taskIndex = 0; taskIndex < pending.length; taskIndex++) {
		const index = pending[taskIndex]
		if (!cells[index].pending) {
			continue
		}
		const failed = started.has(index) && !results[taskIndex].ok
		cells[index] = { ...cells[index], pending: false, ...(failed ? { failed: true } : {}) }
		if (failed) {
			onCell?.(cells[index])
		}
	}
}
