import { useCallback } from 'react'
import { markCheapest } from './lib/calendar.js'
import { cheapestUnderFilters } from './lib/filters.js'
import { filterHiddenOperatorIntervals, type createOperators } from './lib/operator-registry.js'
import { noFilters, type CalendarCell, type FareFilters } from './lib/types.js'

type Operators = ReturnType<typeof createOperators>

/** A cell restored from the stored day summary; see `visibleCell`. */
const visibleCachedCell = (
	cell: CalendarCell, intervals: NonNullable<CalendarCell['intervals']>, activeFilters: FareFilters, firstClass: boolean,
): CalendarCell => {
	if (activeFilters.hiddenOperators.length > 0) {
		return { ...cell, price: null }
	}
	if (cell.price !== null) {
		return cell
	}
	const restored = cheapestUnderFilters(intervals, noFilters(), firstClass)
	return { ...cell, price: restored?.price ?? null, partial: restored?.partial === true }
}

/**
 * Applies every local filter while keeping the unfiltered DB intervals.
 *
 * Keeping the source intervals is what lets a provider be switched back on
 * without another request. Cached cells are different: their summaries have
 * no legs, so a hidden-provider question cannot be answered from them and the
 * price fails closed until a fresh scan supplies the connections.
 */
export const visibleCell = (
	operators: Operators, cell: CalendarCell, activeFilters: FareFilters, firstClass: boolean,
): CalendarCell => {
	if (!cell.intervals) {
		return cell
	}
	if (cell.fromCache) {
		return visibleCachedCell(cell, cell.intervals, activeFilters, firstClass)
	}
	const intervals = filterHiddenOperatorIntervals(
		cell.intervals, operators, activeFilters.hiddenOperators,
	)
	const best = cheapestUnderFilters(intervals, activeFilters, firstClass)
	return {
		...cell,
		price: best?.price ?? null,
		durationMs: best?.durationMs ?? null,
		changes: best?.changes ?? null,
		partial: best?.partial === true,
		occupancy: best?.occupancy ?? null,
		disruption: best?.disruption ?? null,
	}
}

/** The two filter appliers the grid and the scan share, bound to the active operators. */
export const useVisibleCells = (operators: Operators) => {
	const applyVisibleCell = useCallback((
		cell: CalendarCell, activeFilters: FareFilters, firstClass: boolean,
	): CalendarCell => visibleCell(operators, cell, activeFilters, firstClass), [operators])
	const applyVisibleFilters = useCallback((
		cells: CalendarCell[], activeFilters: FareFilters, firstClass: boolean,
	): CalendarCell[] => {
		const visible = cells.map(cell => applyVisibleCell(cell, activeFilters, firstClass))
		markCheapest(visible)
		return visible
	}, [applyVisibleCell])
	return { applyVisibleCell, applyVisibleFilters }
}
