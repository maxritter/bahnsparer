import type { ComponentProps, ReactNode } from 'react'
import { InfoIcon } from './components/Icons.js'
import { SearchForm } from './components/SearchForm.js'
import { TripFlow, type FlowLeg } from './components/TripFlow.js'
import { TripSteps } from './components/TripSteps.js'
import type { DbApi } from './lib/db-api.js'
import type { VendoApi } from './lib/db-vendo.js'
import { removeRecentRoutes, restoreRecentRoutes, togglePinned, toggleRouteFavorite } from './lib/history.js'
import type { TrackedJourney } from './lib/journeys.js'
import type { createOperators } from './lib/operator-registry.js'
import { optionsFromSettings } from './lib/settings.js'
import type { AppState } from './lib/storage.js'
import type { AppStore } from './App-core.js'
import type { JourneyActions } from './App-journeys.js'
import { StatusLines, UnfilteredDaysNotice } from './App-notices.js'
import { inertWhen, native } from './App-platform.js'
import { ScanView } from './App-scan-view.js'
import type { Leg } from './App-search.js'
import type { useSearchActions } from './App-search-actions.js'
import type { SearchComparison } from './App-search-comparison.js'
import type { SearchRail } from './App-search-rail.js'
import type { SearchRun } from './App-search-runner.js'
import type { SearchState } from './App-search-state.js'

type Operators = ReturnType<typeof createOperators>

export interface SearchTabProps {
	hidden: boolean
	state: AppState
	store: AppStore
	search: SearchState
	rail: SearchRail
	results: SearchComparison
	actions: ReturnType<typeof useSearchActions>
	flowLegs: FlowLeg[]
	journeys: TrackedJourney[]
	journeyActions: JourneyActions
	lookupApi: DbApi
	vendoApi: VendoApi
	operators: Operators
	reservationRegistry: ComponentProps<typeof TripFlow>['reservationRegistry']
	sellerRegistry: ComponentProps<typeof TripFlow>['sellerRegistry']
	status: string
	error: string | null
	watchFilterNote: string | null
	watchOffer: ReactNode
	onSearch: (run?: SearchRun) => void
	onReviewMilestone: (id: number) => void
	onWatchDays: (days: Array<{ leg: Leg, isoDay: string, threshold?: number }>) => void
	onUnwatchDay: (day: { leg: Leg, isoDay: string }) => void
}

const SearchFormPanel = ({ state, store, search, rail, actions, lookupApi, vendoApi, operators, onSearch }: SearchTabProps) => (
	<SearchForm
		api={lookupApi}
		vendoApi={vendoApi}
		origin={search.origin}
		destination={search.destination}
		altDestination={search.altDestination}
		options={search.options}
		filters={search.filters}
		defaultOptions={optionsFromSettings(state.settings)}
		defaultFilters={state.settings.defaults.filters}
		operators={operators}
		compareFirstClass={state.settings.defaults.compareFirstClass}
		outbound={search.outboundWindow}
		inbound={search.inboundWindow}
		returnTrip={search.returnTrip}
		scanning={search.scanning}
		progress={search.progress}
		stale={rail.stale}
		routes={state.routes}
		onOrigin={search.setOrigin}
		onDestination={search.setDestination}
		onAltDestination={search.setAltDestination}
		onSwap={actions.swapStations}
		onOptions={search.setOptions}
		onFilters={search.setFilters}
		onCompareFirstClass={actions.setCompareFirstClass}
		onOutbound={search.setOutboundWindow}
		onInbound={search.setInboundWindow}
		onMode={actions.changeMode}
		onReturnTrip={actions.toggleReturnTrip}
		onSubmit={resolved => onSearch(resolved)}
		onPickRoute={actions.pickRoute}
		onTogglePin={id => store.setState(previous => ({ ...previous, routes: togglePinned(previous.routes, id) }))}
		onToggleFavoriteRoute={(origin, destination) => store.setState(previous => ({
			...previous,
			routes: toggleRouteFavorite(previous.routes, origin, destination, Date.now()),
		}))}
		onRemoveRecent={ids => store.setState(previous => ({ ...previous, routes: removeRecentRoutes(previous.routes, ids) }))}
		onRestoreRecent={routes => store.setState(previous => ({ ...previous, routes: restoreRecentRoutes(previous.routes, routes) }))}
		earliestDay={search.earliestDay}
		latestDay={search.horizon}
	/>
)

const SearchFlow = (props: SearchTabProps & { searched: NonNullable<SearchState['searched']> }) => {
	const { search, results, searched, journeyActions } = props
	const { comparison } = results
	return (
		<TripFlow
			sectionRef={props.rail.flowSectionRef}
			onTrackJourney={journeyActions.startTracking}
			onUntrackJourney={journeyActions.stopTracking}
			onTrackedFare={journeyActions.setTrackedFare}
			// The recorded journey's own first departure - the same value
			// `trackingKey` derives from a connection, so the two sides agree
			// even when the connection opens with a Fussweg.
			trackedKeys={props.journeys.map(one => one.legs[0]?.departure ?? '')}
			// Remounted per search, so the chosen days and trains cannot
			// outlive the grid they were picked from.
			key={searched.id}
			initialDayView={searched.dayView}
			onDayWeekdays={comparison.setWeekdays}
			onLoadDays={comparison.load}
			dayLoadStatus={comparison.status}
			dayLoadBusy={comparison.busy}
			dayHorizon={search.horizon}
			legs={props.flowLegs}
			api={props.lookupApi}
			vendoApi={props.vendoApi}
			operators={props.operators}
			reservationRegistry={props.reservationRegistry}
			sellerRegistry={props.sellerRegistry}
			options={searched.options}
			// The live setting, not the value frozen into `searched`: the
			// comparison adds one per-day request when a day is opened, so
			// a Profil change reaches the next opened day without
			// invalidating the scan the way a real option would.
			compareFirstClass={props.state.settings.defaults.compareFirstClass}
			filters={search.filters}
			onFilters={search.setFilters}
			sort={search.sort}
			onSort={search.setSort}
			onEditSearch={() => search.setEditingSearch(true)}
			// Since settings v6 the Deutschlandticket lives in defaults.travellers;
			// the old flag is always false after normalisation.
			ownsDeutschlandTicket={false}
			step={search.flowStep}
			onStep={search.setFlowStep}
			reviewMilestoneId={searched.id}
			onReviewMilestone={props.onReviewMilestone}
			onUnwatchDay={(leg, isoDay) => props.onUnwatchDay({ leg, isoDay })}
			onWatchDay={(leg, isoDay, threshold) => props.onWatchDays([{
				leg, isoDay, ...(threshold === undefined ? {} : { threshold }),
			}])}
			watchFilterNote={props.watchFilterNote}
			native={native}
			watchOffer={props.watchOffer}
		/>
	)
}

/**
 * The Suche tab. Hidden, not unmounted: TripFlow keeps the chosen days and
 * trains in local state, and Beobachten used to throw that away the moment
 * the Preise tab replaced this tree. Coming back then re-derived the
 * cheapest defaults - the trains the traveller had just booked were gone.
 * `inert` keeps the hidden tab out of the tab order.
 */
export const SearchTab = (props: SearchTabProps) => {
	const { hidden, search, rail } = props
	const { searched } = search
	return (
		<div
			hidden={hidden}
			aria-hidden={hidden || undefined}
			{...inertWhen(hidden)}
		>
			<TripSteps
				stage={rail.railStage}
				reachable={rail.railReachable}
				showDay={rail.railShowsDay}
				onStage={rail.railGo}
			/>

			{/*
			  * Nothing stands over the scan: its own view carries the Tag head
			  * (T3), and once the flow shows, each step names direction, route
			  * and date itself (2026-09-05 audit, 1b/9b; Pixel, 2026-09-08).
			  */}
			{rail.formOpen && <SearchFormPanel {...props} />}

			{rail.scanView && searched && (
				<ScanView
					searched={searched}
					progress={search.progress}
					scanWindow={rail.scanWindow}
					showsCalendar={rail.scanShowsCalendar}
					outboundCells={search.outbound.cells}
					inboundCells={search.inbound.cells}
				/>
			)}

			{rail.stale && (
				<p className="notice">
					<InfoIcon /> Die Optionen haben sich ge&auml;ndert. Lade die Preise neu,
					bevor du eine Verbindung ausw&auml;hlst.
				</p>
			)}
			{rail.unfilterable > 0 && <UnfilteredDaysNotice count={rail.unfilterable} />}
			<StatusLines status={props.status} error={props.error} />

			{/*
			  * Every search walks the same steps, ending where it is booked: a
			  * day and a train per direction, then the trip itself. Everything
			  * on one screen was correct and unreadable - two calendars and a
			  * pair list all showing dates, with nothing saying which date
			  * belonged to which direction - and the connection list opened
			  * below all of it, a second tap after the day was already chosen.
			  */}
			{rail.showResults && searched && props.flowLegs.length > 0 && (
				<SearchFlow {...props} searched={searched} />
			)}
		</div>
	)
}
