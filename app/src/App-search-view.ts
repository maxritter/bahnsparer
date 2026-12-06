import type { SearchedLeg } from './App-search.js'
import type { SearchWindow } from './lib/calendar.js'
import { completeComparisonCells } from './lib/day-view.js'
import type { OperatorTrip } from './lib/operators.js'
import type { CalendarCell } from './lib/types.js'

/** The two legs of a completed search, which is all the Suche layout reads from it. */
interface SearchedLegs {
	outbound: SearchedLeg
	inbound: SearchedLeg | null
}

/** Every leg of this search names a travel day rather than a range. */
const namesEveryDay = (searched: SearchedLegs | null): boolean =>
	searched?.outbound.day !== undefined && (searched.inbound === null || searched.inbound.day !== undefined)

/** Which of the Suche tab's three states is on screen: form, live scan or results. */
export interface SearchView {
	scanView: boolean
	scanWindow: SearchWindow | undefined
	scanShowsCalendar: boolean
	formOpen: boolean
	resultsAvailable: boolean
}

export const searchViewFor = ({ searched, scanning, scanningInbound, editingSearch, stale }: {
	searched: SearchedLegs | null
	scanning: boolean
	scanningInbound: boolean
	editingSearch: boolean
	stale: boolean
}): SearchView => {
	/*
	 * A range becomes a live calendar while it scans. A fixed date keeps the
	 * populated editor as the stable context until its trains are ready; moving
	 * to a summary plus empty Zug step made the page look cleared mid-action.
	 */
	const fixedDayScan = scanning && namesEveryDay(searched)
	const scanView = scanning && searched !== null && !fixedDayScan
	const scanWindow = scanningInbound ? searched?.inbound?.window : searched?.outbound.window
	const formWanted = editingSearch || scanning || stale || searched === null
	return {
		scanView,
		scanWindow,
		scanShowsCalendar: scanView && scanWindow?.kind === 'range',
		formOpen: !scanView && formWanted,
		resultsAvailable: searched !== null && !scanning && !stale,
	}
}

/** Whether the open form still asks a flexible question, which the Tag stage answers. */
export const formAsksForDay = (outbound: SearchWindow, returnTrip: boolean, inbound: SearchWindow): boolean =>
	outbound.kind !== 'day' || (returnTrip && inbound.kind !== 'day')

/**
 * A filter cannot be applied to a day restored from the stored summary - the
 * summary kept no connections to filter on. Rather than blanking those days,
 * the grid keeps their unfiltered price and says how many they are.
 */
export const unfilterableDays = (filtersActive: boolean, cells: CalendarCell[]): number =>
	filtersActive ? cells.filter(cell => cell.fromCache && typeof cell.price === 'number').length : 0

/** A day with a complete price or a provider fare: something a watch could follow. */
export const hasComparablePrice = (cells: CalendarCell[], providerFares: Record<string, OperatorTrip>): boolean =>
	completeComparisonCells(cells).length > 0 || Object.keys(providerFares).length > 0
