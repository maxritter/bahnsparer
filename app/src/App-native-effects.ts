import { useEffect } from 'react'
import { App as CapacitorApp } from '@capacitor/app'
import type { Tab } from './components/NavBar.js'
import { getBackgroundStatus } from './lib/background-settings.js'
import { notificationPermission } from './lib/notifications.js'
import { native } from './App-platform.js'
import type { JourneyView } from './App-journey-view.js'
import type { SearchState } from './App-search-state.js'
import type { AppUi } from './App-ui.js'

/** A Capacitor listener handle, removed once the effect ends. */
const removeOnCleanup = (handle: Promise<{ remove: () => Promise<void> | void }>) => () => {
	void handle.then(listener => listener.remove())
}

// Re-read native state on resume. No remote policy may delay or prevent the
// app from starting; every task below is local or an explicitly configured
// user sync.
export const useNativeResume = (
	ui: AppUi,
	reloadFromRunner: () => Promise<void>,
	captureInProgress: () => Promise<void>,
	runICloudSync: () => Promise<void>,
): void => {
	const { setPermission, setBackground } = ui
	useEffect(() => {
		if (!native) {
			return
		}
		const handle = CapacitorApp.addListener('appStateChange', ({ isActive }) => {
			if (!isActive) {
				return
			}
			// Everything a watch learns is written by the runner into a store the
			// WebView cannot read, so a resumed app showed whatever it held at
			// launch - however many background runs had happened in between. The
			// Preise is where that state is shown, so it re-reads here.
			void reloadFromRunner()
			void notificationPermission().then(setPermission)
			void getBackgroundStatus().then(setBackground)
			void runICloudSync()
			// And measure any trip that is running right now. On iOS the runner may
			// not fire inside a four-hour journey at all, so the traveller opening
			// the app IS the capture - and DB will not answer for that arrival
			// after the day is over.
			void captureInProgress()
		})
		return removeOnCleanup(handle)
	}, [reloadFromRunner, captureInProgress, runICloudSync, setPermission, setBackground])
}

/** What Android's hardware Back can close, in the order it closes them. */
export interface BackTargets {
	confirmHideCampaign: boolean
	closeHideCampaign: () => void
	campaignOpen: boolean
	closeCampaign: () => void
	tour: boolean
	completeTour: () => void
	companionOpen: boolean
	companionBack: () => boolean
	closeCompanion: () => void
	tab: Tab
	setTab: (tab: Tab) => void
	flowStep: number
	stepBack: () => void
	searchCollapsed: boolean
	editSearch: () => void
}

/** Closes the topmost dialog or companion; false when none is open. */
const closeOverlay = (back: BackTargets): boolean => {
	if (back.confirmHideCampaign) {
		back.closeHideCampaign()
	} else if (back.campaignOpen) {
		back.closeCampaign()
	} else if (back.tour) {
		back.completeTour()
	} else if (back.companionOpen) {
		if (!back.companionBack()) {
			back.closeCompanion()
		}
	} else {
		return false
	}
	return true
}

/**
 * Back unwinds the booking flow first, then the tabs, then exits - so the
 * root here has to stay whatever the initial tab is, or back traps the user
 * in a loop between tabs instead of leaving the app.
 */
const unwindTabs = (back: BackTargets): void => {
	if (back.tab !== 'search') {
		back.setTab('search')
	} else if (back.flowStep > 0) {
		back.stepBack()
	} else if (back.searchCollapsed) {
		back.editSearch()
	} else {
		void CapacitorApp.exitApp()
	}
}

export const useBackButton = (back: BackTargets): void => {
	const {
		tab, flowStep, companionOpen, searchCollapsed, tour, campaignOpen, confirmHideCampaign,
		completeTour, closeCampaign, closeHideCampaign, closeCompanion,
	} = back
	useEffect(() => {
		if (!native) {
			return
		}
		const handle = CapacitorApp.addListener('backButton', () => {
			if (!closeOverlay(back)) {
				unwindTabs(back)
			}
		})
		return removeOnCleanup(handle)
	}, [tab, flowStep, companionOpen, searchCollapsed, tour, campaignOpen, confirmHideCampaign,
		completeTour, closeCampaign, closeHideCampaign, closeCompanion])
}

interface AppBackState {
	ui: Pick<AppUi, 'tab' | 'setTab' | 'tour'>
	campaign: Pick<BackTargets, 'confirmHideCampaign' | 'closeHideCampaign' | 'campaignOpen' | 'closeCampaign'>
	view: Pick<JourneyView, 'activeJourney' | 'companionBackRef' | 'closeCompanion'>
	search: Pick<SearchState, 'flowStep' | 'setFlowStep' | 'searched' | 'editingSearch' | 'setEditingSearch'>
	completeTour: () => void
}

/** Android's hardware Back, wired to the app's dialogs, companion, flow and tabs. */
export const useAppBackButton = ({ ui, campaign, view, search, completeTour }: AppBackState): void => {
	useBackButton({
		confirmHideCampaign: campaign.confirmHideCampaign,
		closeHideCampaign: campaign.closeHideCampaign,
		campaignOpen: campaign.campaignOpen,
		closeCampaign: campaign.closeCampaign,
		tour: ui.tour,
		completeTour,
		companionOpen: view.activeJourney !== null,
		companionBack: () => view.companionBackRef.current?.() ?? false,
		closeCompanion: view.closeCompanion,
		tab: ui.tab,
		setTab: ui.setTab,
		flowStep: search.flowStep,
		stepBack: () => search.setFlowStep(step => step - 1),
		searchCollapsed: search.searched !== null && !search.editingSearch,
		editSearch: () => search.setEditingSearch(true),
	})
}
