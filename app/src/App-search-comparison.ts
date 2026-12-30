import { useMemo, type Dispatch, type SetStateAction } from 'react'
import { useDayComparison } from './components/useDayComparison.js'
import { priceStats, weekdayIndex } from './lib/calendar.js'
import { createDbApi } from './lib/db-api.js'
import { completeComparisonCells, maskComparisonCells } from './lib/day-view.js'
import { CACHE_MINUTES, pruneCache, writeCache, type FareCache } from './lib/history.js'
import type { createOperators } from './lib/operator-registry.js'
import type { OperatorTrip } from './lib/operators.js'
import type { AppState } from './lib/storage.js'
import type { CalendarCell, FareFilters } from './lib/types.js'
import { onBlocked, onVendoBlocked, transport } from './App-platform.js'
import { cacheableDays, withOperatorFares } from './App-search.js'
import type { OperatorFares, SearchedQuery, SearchState } from './App-search-state.js'

const cellsWithOperatorFares = (
	cells: CalendarCell[],
	fares: Record<string, OperatorTrip>,
): CalendarCell[] => cells.map(cell => {
	const provider = fares[cell.isoDay]
	return provider && !cell.past && !cell.skipped &&
		(cell.partial || typeof cell.price !== 'number' || provider.price < cell.price) ? {
		...cell,
		price: provider.price,
		partial: false,
		durationMs: provider.durationMs,
		changes: provider.changes,
	} : cell
})

/** One leg's provider fares on the weekdays the comparison shows. */
const faresOnWeekdays = (fares: Record<string, OperatorTrip>, weekdays: readonly number[]): Record<string, OperatorTrip> =>
	Object.fromEntries(Object.entries(fares).filter(([day]) => weekdays.includes(weekdayIndex(day))))

/** The spread a leg's price limit is anchored on. */
const legStats = (cells: CalendarCell[], fares: Record<string, OperatorTrip>) =>
	priceStats(completeComparisonCells(cellsWithOperatorFares(cells, fares)))

const cacheComparisonDays = (
	setAppState: Dispatch<SetStateAction<AppState>>,
	searched: SearchedQuery | null,
	key: string, cells: CalendarCell[], at: number,
): void => {
	const days = cacheableDays(cells, searched?.options.firstClass ?? false)
	if (Object.keys(days).length) {
		setAppState(previous => ({ ...previous,
			cache: writeCache(pruneCache(previous.cache, at, CACHE_MINUTES), key, days, at),
		}))
	}
}

interface ComparisonOptions {
	search: SearchState
	operators: ReturnType<typeof createOperators>
	cache: FareCache
	setAppState: Dispatch<SetStateAction<AppState>>
	applyVisibleCell: (cell: CalendarCell, activeFilters: FareFilters, firstClass: boolean) => CalendarCell
}

/** The search's per-day comparison and the cells, fares and spreads it leaves visible. */
export const useSearchComparison = ({ search, operators, cache, setAppState, applyVisibleCell }: ComparisonOptions) => {
	const { searched, outbound, inbound, horizon, filters, shownOperatorFares } = search
	const comparisonApi = useMemo(() => createDbApi({ transport, retries: 0, onBlocked, onVendoBlocked }), [])
	const comparison = useDayComparison({
		query: searched, directions: { outbound, inbound },
		setDirection: { outbound: search.setOutbound, inbound: search.setInbound },
		api: comparisonApi, operators, filters, cache, horizon,
		applyCell: (cell, firstClass) => applyVisibleCell(cell, search.filtersRef.current, firstClass),
		onCache: (key, cells, at) => cacheComparisonDays(setAppState, searched, key, cells, at),
		onProvider: (leg, day, trips, providerId) => search.setOperatorFares(withOperatorFares(leg, day, trips, providerId)),
	})
	const comparisonCells = useMemo(() => ({
		outbound: maskComparisonCells(outbound.cells, comparison.weekdays.outbound),
		inbound: maskComparisonCells(inbound.cells, comparison.weekdays.inbound),
	}), [outbound.cells, inbound.cells, comparison.weekdays])
	const comparisonFares = useMemo((): OperatorFares => ({
		outbound: faresOnWeekdays(shownOperatorFares.outbound, comparison.weekdays.outbound),
		inbound: faresOnWeekdays(shownOperatorFares.inbound, comparison.weekdays.inbound),
	}), [shownOperatorFares, comparison.weekdays])
	/** The outbound leg's spread, which the price limit is anchored on. */
	const outboundStats = useMemo(
		() => legStats(comparisonCells.outbound, comparisonFares.outbound),
		[comparisonCells.outbound, comparisonFares.outbound],
	)
	const inboundStats = useMemo(
		() => legStats(comparisonCells.inbound, comparisonFares.inbound),
		[comparisonCells.inbound, comparisonFares.inbound],
	)
	return { comparison, comparisonCells, comparisonFares, outboundStats, inboundStats }
}

export type SearchComparison = ReturnType<typeof useSearchComparison>
