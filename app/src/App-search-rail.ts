import { useCallback, useEffect, useMemo, useRef } from 'react'
import { flowStepsOf, stageOfStep, type FlowStepRef } from './components/TripFlow.js'
import type { TripStage } from './components/TripSteps.js'
import { hasActiveFilters, type FareOptions } from './lib/types.js'
import type { SearchComparison } from './App-search-comparison.js'
import type { SearchState } from './App-search-state.js'
import { formAsksForDay, hasComparablePrice, searchViewFor, unfilterableDays, type SearchView } from './App-search-view.js'

/** Every field of `FareOptions` changes what DB answers, so any change is stale. */
const sameOptions = (a: FareOptions, b: FareOptions): boolean => JSON.stringify(a) === JSON.stringify(b)

/** The flow step a rail stage lands on, preferring the leg already on screen. */
const stepForStage = (target: 1 | 2, steps: FlowStepRef[], current: FlowStepRef): number => {
	const kind = target === 1 ? 'day' : 'zug'
	const sameLeg = steps.findIndex(ref => ref.kind === kind && ref.legIndex === current.legIndex)
	const anyLeg = steps.findIndex(ref => ref.kind === kind)
	return sameLeg >= 0 ? sameLeg : Math.max(0, anyLeg)
}

/** Whether the last answer still matches the form, and what it may show. */
const resultsState = (search: SearchState, results: SearchComparison) => {
	const { searched, options, editingSearch, scanning, outbound, inbound, filters } = search
	const stale = searched !== null && !sameOptions(searched.options, options)
	const showResults = searched !== null && !editingSearch && !scanning && !stale
	// A filter cannot be applied to a day restored from the stored summary - the
	// summary kept no connections to filter on. Rather than blanking those days,
	// the grid keeps their unfiltered price and says which ones they are.
	const searchedCells = searched?.inbound ? [...outbound.cells, ...inbound.cells] : outbound.cells
	return {
		stale,
		showResults,
		unfilterable: unfilterableDays(hasActiveFilters(filters), searchedCells),
		canWatch: showResults && hasComparablePrice(results.comparisonCells.outbound, results.comparisonFares.outbound),
	}
}

/** The flow steps a completed search walks, from its legs and their named days. */
const flowStepsFor = (searched: SearchState['searched']): FlowStepRef[] => flowStepsOf(
	Math.max(1, searched?.inbound ? 2 : 1),
	[
		searched?.outbound.day !== undefined,
		searched?.inbound?.day !== undefined,
	],
)

/** The rail's stage, how far it reaches and whether it shows Tag. */
const railState = (search: SearchState, view: SearchView, steps: FlowStepRef[], current: FlowStepRef) => {
	const railReachable: TripStage = view.resultsAvailable ? stageOfStep(current) : 0
	const railStage: TripStage = view.formOpen ? 0 : railReachable
	return {
		railReachable,
		railStage,
		railShowsDay: view.formOpen
			? formAsksForDay(search.outboundWindow, search.returnTrip, search.inboundWindow)
			: steps.some(ref => ref.kind === 'day'),
	}
}

/**
 * The Suche tab's layout state: form, scan or results, and the rail over it.
 *
 * Fixed dates omit the Tag question the form already answered; flexible
 * searches retain all four stages. The rail maps onto the flow's finer steps -
 * a round trip walks Tag and Zug once per direction - so the mapping lives
 * here, beside the two states it bridges: the collapsed form and the flow step
 * the app owns for Android's hardware Back.
 */
export const useSearchRail = (search: SearchState, results: SearchComparison) => {
	const { searched, scanning, progress, editingSearch, flowStep, setFlowStep, setEditingSearch } = search
	const { stale, showResults, unfilterable, canWatch } = resultsState(search, results)

	// Every completed step starts at the top of the flow - its own head names
	// direction, route and date (2026-09-05 audit, 1b) - so a step change
	// scrolls there rather than leaving the traveller mid-list.
	const previousFlowStepRef = useRef(flowStep)
	const flowSectionRef = useRef<HTMLElement>(null)
	useEffect(() => {
		const changed = previousFlowStepRef.current !== flowStep
		previousFlowStepRef.current = flowStep
		if (!changed || !showResults) {
			return
		}
		flowSectionRef.current?.scrollIntoView?.({ behavior: 'auto', block: 'start' })
	}, [flowStep, showResults])

	// While the return leg scans, the scan view shows that leg's head and cells.
	const scanningInbound = progress?.leg === 'inbound'
	const view = searchViewFor({ searched, scanning, scanningInbound, editingSearch, stale })
	const flowStepList = useMemo(() => flowStepsFor(searched), [searched?.inbound, searched?.outbound.day])
	const flowRef = flowStepList[Math.min(flowStep, flowStepList.length - 1)]
	const rail = railState(search, view, flowStepList, flowRef)
	const railGo = useCallback((target: TripStage): void => {
		setEditingSearch(target === 0)
		if (target === 0) {
			return
		}
		setFlowStep(target === 3 ? flowStepList.length - 1 : stepForStage(target, flowStepList, flowRef))
	}, [flowRef, flowStepList, setEditingSearch, setFlowStep])

	return {
		...view, ...rail, stale, showResults, unfilterable, canWatch, flowSectionRef, railGo,
	}
}

export type SearchRail = ReturnType<typeof useSearchRail>
