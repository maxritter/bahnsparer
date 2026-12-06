import type { OperatorTrip } from '../lib/operators.js'
import type { CalendarCell } from '../lib/types.js'

/** Which fare a fare-grid day shows, and which days the grid draws at all. */

export const isBeforeMinDay = (isoDay: string, minDay: string | undefined): boolean =>
	minDay !== undefined && isoDay < minDay

export const isOutsideVisibleRange = (
	isoDay: string,
	visibleFrom: string | undefined,
	visibleUntil: string | undefined,
): boolean => (visibleFrom !== undefined && isoDay < visibleFrom) || (visibleUntil !== undefined && isoDay > visibleUntil)

/** The provider fare when it beats DB or covers a day DB did not fully price. */
export const winningProvider = (cell: CalendarCell, operatorFare: OperatorTrip | undefined): OperatorTrip | undefined => {
	if (operatorFare === undefined) {
		return undefined
	}
	if (typeof cell.price !== 'number' || cell.partial || operatorFare.price < cell.price) {
		return operatorFare
	}
	return undefined
}

const isUnusableDay = (cell: CalendarCell, minDay: string | undefined): boolean =>
	cell.past || cell.skipped === true || cell.blocked === true || isBeforeMinDay(cell.isoDay, minDay)

export const effectivePrice = (
	cell: CalendarCell,
	minDay: string | undefined,
	operatorFares: Record<string, OperatorTrip> | undefined,
): number | null => {
	if (isUnusableDay(cell, minDay)) {
		return null
	}
	const winner = winningProvider(cell, operatorFares?.[cell.isoDay])
	if (winner) {
		return winner.price
	}
	if (cell.partial) {
		return null
	}
	return typeof cell.price === 'number' ? cell.price : null
}

export const cheapestEffectivePrice = (
	cells: CalendarCell[],
	minDay: string | undefined,
	operatorFares: Record<string, OperatorTrip> | undefined,
): number | null => {
	const prices = cells
		.map(cell => effectivePrice(cell, minDay, operatorFares))
		.filter((price): price is number => typeof price === 'number')
	return prices.length > 0 ? Math.min(...prices) : null
}

export const chunkWeeks = (cells: CalendarCell[]): CalendarCell[][] => {
	const weeks: CalendarCell[][] = []
	for (let i = 0; i < cells.length; i += 7) {
		weeks.push(cells.slice(i, i + 7))
	}
	return weeks
}
