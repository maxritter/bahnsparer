import { useEffect, type RefObject } from 'react'
import { saveAppState, syncRunnerLocale, type AppState } from './lib/storage.js'
import type { CalendarCell, FareFilters } from './lib/types.js'
import type { Direction } from './App-search.js'
import type { SearchState } from './App-search-state.js'

// Persisting on every keystroke would thrash Preferences; a short debounce
// keeps the write off the interaction path without risking a lost change.
export const useAutosave = (
	state: AppState, ready: boolean, cloudAppFingerprint: RefObject<string>, runICloudSync: () => Promise<void>,
): void => {
	useEffect(() => {
		if (!ready) {
			return
		}
		syncRunnerLocale(state.settings.language)
		const timer = setTimeout(() => {
			void saveAppState(state)
			const nextFingerprint = JSON.stringify({ settings: state.settings, routes: state.routes })
			if (nextFingerprint !== cloudAppFingerprint.current) {
				cloudAppFingerprint.current = nextFingerprint
				void runICloudSync()
			}
		}, 400)
		return () => clearTimeout(timer)
	}, [state, ready, runICloudSync, cloudAppFingerprint])
}

// Changing a filter recomputes from data already fetched - never a new scan.
export const useFilterRecompute = (
	search: SearchState,
	applyVisibleFilters: (cells: CalendarCell[], activeFilters: FareFilters, firstClass: boolean) => CalendarCell[],
): void => {
	const { filters, options, setOutbound, setInbound } = search
	useEffect(() => {
		const recompute = (direction: Direction): Direction => (direction.cells.some(cell => cell.intervals)
			? { ...direction, cells: applyVisibleFilters(direction.cells, filters, options.firstClass) }
			: direction)
		setOutbound(recompute)
		setInbound(recompute)
	}, [filters, options.firstClass, applyVisibleFilters, setOutbound, setInbound])
}

// Each destination starts at its own top. Assigning the scroll positions
// directly also works in the test DOM, whose `window.scrollTo` is a stub.
export const useScrollTopOn = (tab: string): void => {
	useEffect(() => {
		document.documentElement.scrollTop = 0
		document.body.scrollTop = 0
	}, [tab])
}
