import { useCallback } from 'react'
import { NavBar, type Tab } from './components/NavBar.js'
import { VouchersContext } from './components/VoucherContext.js'
import { AppLanguageProvider } from './lib/i18n.js'
import { AlertsTab } from './App-alerts-tab.js'
import { useCampaign } from './App-campaign.js'
import { useRunnerCapture } from './App-capture.js'
import { useClients } from './App-clients.js'
import { useAppCore } from './App-core.js'
import { useDbAccountImport } from './App-db-account.js'
import { useAutosave, useFilterRecompute, useScrollTopOn } from './App-effects.js'
import { useICloudSync } from './App-icloud.js'
import { useAlternativeSearch } from './App-journey-alternative.js'
import { upcomingJourneyCount, useJourneyView } from './App-journey-view.js'
import { useJourneyActions } from './App-journeys.js'
import { JourneysTab } from './App-journeys-tab.js'
import { useNotificationTaps, useSharedLinks } from './App-link-effects.js'
import { useAppBackButton, useNativeResume } from './App-native-effects.js'
import { AppMasthead, AppOverlays } from './App-overlays.js'
import { inertWhen, native } from './App-platform.js'
import { ProfileTab } from './App-profile-tab.js'
import { useResetAllData } from './App-reset.js'
import { useReviewRequests } from './App-review.js'
import { useSearchActions } from './App-search-actions.js'
import { useSearchComparison } from './App-search-comparison.js'
import { useSearchLegs } from './App-search-legs.js'
import { useSearchRail } from './App-search-rail.js'
import { useSearchRunner } from './App-search-runner.js'
import { useSearchState } from './App-search-state.js'
import { SearchTab } from './App-search-tab.js'
import { useStartup } from './App-startup.js'
import { watchFilterNoteFor } from './App-status.js'
import { useAppUi } from './App-ui.js'
import { useVisibleCells } from './App-visible-cells.js'
import { useWatchChecks } from './App-watch-checks.js'
import { watchOfferFor } from './App-watch-offer.js'
import { useWatchOffers } from './App-watch-offers.js'
import { useWatchList } from './App-watches.js'

export const App = () => {
	const ui = useAppUi()
	const { state, watches, journeys, store } = useAppCore()
	const search = useSearchState()
	const campaign = useCampaign()
	const cloud = useICloudSync(store)
	const { runICloudSync } = cloud
	const review = useReviewRequests(store, {
		tab: ui.tab, error: ui.error, tour: ui.tour, campaignOpen: campaign.campaignOpen,
	})
	const clients = useClients(state.settings)
	const { lookupApi, vendoApi, operators } = clients
	const journeyActions = useJourneyActions(store, runICloudSync, search.optionsRef, vendoApi)
	const capture = useRunnerCapture(store, runICloudSync, review.queueReview)
	const db = useDbAccountImport({
		cloudResetting: cloud.cloudResetting,
		journeysRef: store.journeysRef,
		persistJourneys: journeyActions.persistJourneys,
		setJourneyImportStatus: ui.setJourneyImportStatus,
		setJourneyImportError: ui.setJourneyImportError,
	})
	const view = useJourneyView(journeys, ui.tab)
	const { applyVisibleCell, applyVisibleFilters } = useVisibleCells(operators)
	const results = useSearchComparison({
		search, operators, cache: state.cache, setAppState: store.setState, applyVisibleCell,
	})
	const rail = useSearchRail(search, results)
	const { offerNamedDays, flowLegs } = useSearchLegs(search, results, watches)
	const searchActions = useSearchActions(search, store, ui.setStatus)
	const startSearch = useSearchRunner({
		search,
		cache: state.cache,
		dayView: state.settings.dayView,
		/*
		 * The first-class comparison follows the ONE setting in Profil (2026-08
		 * redesign). It used to be session state with switches in the search options
		 * and on the Zug step; three controls bound to one answer meant the search
		 * argued with the profile, and the traveller had already decided there.
		 */
		compareFirstClass: state.settings.defaults.compareFirstClass,
		operators,
		cancelComparison: results.comparison.cancel,
		applyVisibleCell,
		applyVisibleFilters,
		setAppState: store.setState,
		setStatus: ui.setStatus,
		setError: ui.setError,
	})
	const watchList = useWatchList({ store, runICloudSync, operators, ui, watches })
	const offers = useWatchOffers({
		store, searched: search.searched, filters: search.filters, comparison: results.comparison, ui, watchList, watches,
	})
	const checks = useWatchChecks(ui, store, watches, capture.reloadFromRunner)
	const ready = useStartup({
		store, search, ui,
		dbAccount: db.dbAccount,
		restoreICloud: cloud.restoreICloud,
		restoreDbSession: db.restoreDbSession,
		cloudAppFingerprint: cloud.cloudAppFingerprint,
	})
	const resetAllData = useResetAllData({
		store, cloud, db, search, setStatus: ui.setStatus, resetCampaign: campaign.resetCampaign,
	})
	const { setTour } = ui
	const completeTour = useCallback(() => {
		setTour(false)
		store.setState(previous => ({ ...previous, onboardedAt: Date.now() }))
	}, [setTour, store])

	useNativeResume(ui, capture.reloadFromRunner, capture.captureInProgress, runICloudSync)
	useAutosave(state, ready, cloud.cloudAppFingerprint, runICloudSync)
	useFilterRecompute(search, applyVisibleFilters)
	useScrollTopOn(ui.tab)
	useAppBackButton({ ui, campaign, view, search, completeTour })
	useNotificationTaps(ready, watches, {
		ui, view, journeys, openAlert: watchList.openAlert, queueReview: review.queueReview,
	})
	const checkAlternative = useAlternativeSearch({ search, ui, lookupApi, startSearch })
	useSharedLinks(ready, {
		ui, search, lookupApi,
		optionsRef: search.optionsRef,
		importLink: searchActions.importLink,
		startTracking: journeyActions.startTracking,
	})

	const watchFilterNote = watchFilterNoteFor(search.filters)
	const runBackgroundTest = (): void => {
		void checks.runBackgroundTest()
	}
	// The tour or a campaign dialog covers the app: hide it from Accessibility and input.
	const appCovered = ui.tour || campaign.campaignOpen || campaign.confirmHideCampaign
	const campaignOpener = campaign.visibleCampaignPhase === 'active' ? campaign.openCampaign : undefined
	const changeTab = (next: Tab): void => {
		view.setActiveJourneyId(null)
		view.setJourneyFocusId(null)
		ui.leaveTo(next)
	}

	return (
		<AppLanguageProvider locale={state.settings.language}>
		<VouchersContext.Provider value={state.settings.defaults.vouchers}>
		<div className="page">
			<AppOverlays ui={ui} campaign={campaign} onCompleteTour={completeTour} />

			<AppMasthead tour={ui.tour} campaign={campaign} onOpenCampaign={campaignOpener} />

			<main
				id="hauptinhalt"
				tabIndex={-1}
				aria-hidden={appCovered || undefined}
				{...inertWhen(appCovered)}
			>
			<SearchTab
				hidden={ui.tab !== 'search'}
				state={state}
				store={store}
				search={search}
				rail={rail}
				results={results}
				actions={searchActions}
				flowLegs={flowLegs}
				journeys={journeys}
				journeyActions={journeyActions}
				lookupApi={lookupApi}
				vendoApi={vendoApi}
				operators={operators}
				reservationRegistry={clients.enabledReservationRegistry}
				sellerRegistry={clients.enabledSellerRegistry}
				status={ui.status}
				error={ui.error}
				watchFilterNote={watchFilterNote}
				watchOffer={watchOfferFor({
					searched: search.searched,
					canWatch: rail.canWatch,
					namedDays: offerNamedDays,
					flowLegs,
					results,
					filterNote: watchFilterNote,
					native,
					onWatchDays: offers.watchDays,
					onUnwatchDay: offers.unwatchDay,
					onWatchThreshold: offers.addWatch,
				})}
				onSearch={run => void startSearch(run)}
				onReviewMilestone={review.recordReviewMilestone}
				onWatchDays={offers.watchDays}
				onUnwatchDay={offers.unwatchDay}
			/>

			{ui.tab === 'alerts' && (
				<AlertsTab
					ui={ui}
					search={search}
					watches={watches}
					watchList={watchList}
					lookupApi={lookupApi}
					vendoApi={vendoApi}
					operators={operators}
					queueReview={review.queueReview}
					onCheckNow={() => void checks.checkNow()}
					onBackgroundTest={runBackgroundTest}
				/>
			)}

			{ui.tab === 'journeys' && (
				<JourneysTab
					ui={ui}
					view={view}
					actions={journeyActions}
					db={db}
					journeys={journeys}
					watches={watches}
					options={search.options}
					earliestDay={search.earliestDay}
					horizon={search.horizon}
					lookupApi={lookupApi}
					vendoApi={vendoApi}
					wagenreihungApi={clients.wagenreihungApi}
					journeyWatch={{
						ui, watchList, watches, profile: state.settings.defaults, queueReview: review.queueReview,
					}}
					onCheckAlternative={checkAlternative}
				/>
			)}

			{ui.tab === 'profil' && (
				<ProfileTab
					ui={ui}
					settings={state.settings}
					watches={watches}
					cloud={cloud}
					db={db}
					onBackgroundTest={runBackgroundTest}
					onChange={searchActions.patchSettings}
					onOpenCampaign={campaignOpener}
					onResetAll={() => {
						void resetAllData()
					}}
				/>
			)}
			</main>

			{/*
			  * The status line and the error belong to the activity that produced
			  * them, and both tabs render the same slot - so "Hin- und Rueckfahrt
			  * geladen." followed the traveller onto Preise and sat under an
			  * empty watch list as if it described one. Clearing on the way out is
			  * the fix that works in both directions.
			  */}
			<NavBar
				tab={ui.tab}
				watchCount={watches.length}
				journeyCount={upcomingJourneyCount(journeys, Date.now())}
				accessibilityHidden={appCovered}
				onChange={changeTab}
			/>
		</div>
		</VouchersContext.Provider>
		</AppLanguageProvider>
	)
}
