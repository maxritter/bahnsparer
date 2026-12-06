import { directionLabel } from './App-status.js'
import type { SearchedLeg } from './App-search.js'
import { DayHead } from './components/TripFlow.js'
import { FareDayList } from './components/FareDayList.js'
import { FareGrid } from './components/FareGrid.js'
import { ScanProgress, cheapestOf, type SearchProgress } from './components/SearchForm.js'
import { windowLabel } from './components/SearchWhen.js'
import type { SearchWindow } from './lib/calendar.js'
import type { DayViewPreference } from './lib/settings.js'
import type { CalendarCell, FareOptions, Station } from './lib/types.js'

/** The parts of the running search the scan view names. */
export interface ScanQuery {
	origin: Station
	destination: Station
	altDestination: Station | null
	options: FareOptions
	returnTrip: boolean
	dayView: DayViewPreference
	outbound: SearchedLeg
	inbound: SearchedLeg | null
}

const ignoreDay = (): void => undefined

/** The live calendar of the leg that is scanning, as a list or a grid. */
const ScanCalendar = ({ dayView, cells, leg }: {
	dayView: DayViewPreference
	cells: CalendarCell[]
	leg: SearchedLeg | null
}) => {
	if (dayView === 'list') {
		return (
			<FareDayList
				cells={cells}
				readOnly onOpenDay={ignoreDay}
			/>
		)
	}
	const markDay = leg?.day ? { markDay: leg.day } : {}
	return (
		<FareGrid
			cells={cells}
			visibleFrom={leg?.span.from}
			visibleUntil={leg?.span.until}
			{...markDay}
			caption={null}
			readOnly
			onOpenDay={ignoreDay}
		/>
	)
}

/** The same head the Tag step shows, for the leg that is scanning. */
const ScanHead = ({ searched, inbound, scanWindow }: {
	searched: ScanQuery
	inbound: boolean
	scanWindow: SearchWindow | undefined
}) => {
	const from = inbound ? searched.destination : searched.origin
	const to = inbound ? searched.origin : searched.destination
	const alternative = inbound ? null : searched.altDestination
	return (
		<DayHead
			origin={from.name}
			destination={to.name}
			direction={searched.returnTrip ? directionLabel(inbound) : null}
			span={scanWindow ? windowLabel(scanWindow) : null}
			options={searched.options}
			alternative={alternative?.name ?? null}
		/>
	)
}

/** The Suche tab while a range scans: the leg's head, progress and the calendar filling in. */
export const ScanView = ({ searched, progress, scanWindow, showsCalendar, outboundCells, inboundCells }: {
	searched: ScanQuery
	progress: SearchProgress | null
	scanWindow: SearchWindow | undefined
	showsCalendar: boolean
	outboundCells: CalendarCell[]
	inboundCells: CalendarCell[]
}) => {
	// While the return leg scans, the scan view shows that leg's head and cells.
	const inbound = progress?.leg === 'inbound'
	const cells = inbound ? inboundCells : outboundCells
	return (
		<div className={`scan-view${showsCalendar ? '' : ' is-fixed-day'}`}>
			{/* The same head the Tag step shows once the days are in (T3), so
			    the page keeps its shape from the first request on. */}
			<ScanHead searched={searched} inbound={inbound} scanWindow={scanWindow} />
			{(progress || !showsCalendar) && (
				<ScanProgress
					progress={progress ?? { leg: 'outbound', done: 0, total: 1 }}
					returnTrip={searched.returnTrip}
					fixedDay={!showsCalendar}
					// The running best so far, so two seconds in the traveller
					// knows whether waiting pays (2026-09-05 audit, S2).
					cheapest={showsCalendar ? cheapestOf(cells) : null}
				/>
			)}
			{showsCalendar && (
				<ScanCalendar
					dayView={searched.dayView}
					cells={cells}
					leg={inbound ? searched.inbound : searched.outbound}
				/>
			)}
		</div>
	)
}
