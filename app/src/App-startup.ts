import { useEffect, useState, type RefObject } from 'react'
import { getBackgroundStatus } from './lib/background-settings.js'
import type { DbAccountClient } from './lib/db-account.js'
import { CACHE_MINUTES, pruneCache } from './lib/history.js'
import { mergeJourneyObservations } from './lib/journeys.js'
import { notificationPermission } from './lib/notifications.js'
import { optionsFromSettings, type Settings } from './lib/settings.js'
import {
	loadAppState, loadJourneyState, loadJourneysFromRunner, loadWatchConfigState, loadWatchesFromRunner,
	resyncJourneys, resyncWatchConfigs, saveJourneys, saveWatchConfigs,
} from './lib/storage.js'
import { emptyWatchState, toWatchConfig } from './lib/types.js'
import type { AppStore } from './App-core.js'
import { platform } from './App-platform.js'
import type { SearchState } from './App-search-state.js'
import { recoverFromRunner } from './App-status.js'
import type { AppUi } from './App-ui.js'

interface Startup {
	store: AppStore
	search: SearchState
	ui: AppUi
	dbAccount: DbAccountClient | null
	restoreICloud: () => Promise<void>
	restoreDbSession: (account: DbAccountClient) => Promise<void>
	cloudAppFingerprint: RefObject<string>
	setReady: (ready: boolean) => void
}

/** Seeds the search's options, filters and order from the stored defaults. */
const seedSearch = (search: SearchState, settings: Settings): void => {
	search.setOptions(optionsFromSettings(settings))
	search.setFilters({ ...settings.defaults.filters })
	search.setSort(settings.defaults.sort)
}

const restoreWatches = async (store: AppStore): Promise<void> => {
	// The date windows are initialized by useState. Native startup must
	// preserve a travel day or mode already chosen by the traveller.
	const storedWatchConfigs = await loadWatchConfigState()
	// Prefer the runner's copy: it owns the prices seen, the last check and
	// every observation behind the price line, none of which the UI ever
	// learns on its own. Falls back to the configs when the runner cannot
	// answer.
	const fromRunner = await loadWatchesFromRunner()
	const recoverWatches = recoverFromRunner(storedWatchConfigs.status, fromRunner)
	const configs = recoverWatches
		? fromRunner.map(toWatchConfig)
		: storedWatchConfigs.value
	const byId = new Map((fromRunner ?? []).map(watch => [watch.id, watch]))
	const loadedWatches = configs.map(config => ({ ...emptyWatchState(), ...byId.get(config.id), ...config }))
	store.watchesRef.current = loadedWatches
	store.setWatches(loadedWatches)
	if (recoverWatches) {
		await saveWatchConfigs(configs)
	} else {
		await resyncWatchConfigs()
	}
}

const restoreJourneys = async (store: AppStore): Promise<void> => {
	// Same round trip, same reason: the arrivals the runner captured live in
	// CapacitorKV, which the WebView cannot read. Without this the journey
	// list shows only what was booked and never what happened - which for
	// this feature is the entire content.
	const storedJourneyState = await loadJourneyState()
	const runnerJourneys = await loadJourneysFromRunner()
	const recoverJourneys = recoverFromRunner(storedJourneyState.status, runnerJourneys)
	const storedJourneys = recoverJourneys ? runnerJourneys : storedJourneyState.value
	const mergedJourneys = mergeJourneyObservations(storedJourneys, runnerJourneys ?? [])
	store.journeysRef.current = mergedJourneys
	store.setJourneys(mergedJourneys)
	if (recoverJourneys) {
		await saveJourneys(mergedJourneys)
	} else {
		await resyncJourneys()
	}
}

const restoreAccounts = async (startup: Startup): Promise<void> => {
	if (platform === 'ios') {
		await startup.restoreICloud()
	}
	if (startup.dbAccount) {
		await startup.restoreDbSession(startup.dbAccount)
	}
}

const startApp = async (startup: Startup): Promise<void> => {
	const { store, search, ui } = startup
	const loaded = await loadAppState()
	const pruned = { ...loaded, cache: pruneCache(loaded.cache, Date.now(), CACHE_MINUTES) }
	store.stateRef.current = pruned
	store.setState(pruned)
	seedSearch(search, pruned.settings)
	await restoreWatches(store)
	await restoreJourneys(store)
	await restoreAccounts(startup)
	// iCloud may have supplied different defaults during first launch.
	seedSearch(search, store.stateRef.current.settings)
	const [nextPermission, nextBackground] = await Promise.all([
		notificationPermission(),
		getBackgroundStatus(),
	])
	ui.setPermission(nextPermission)
	ui.setBackground(nextBackground)
	// A fresh install has no stored state at all, which is what `null`
	// means here. An install that predates the tour reads back 0 and is
	// left alone - somebody who has been using the app for weeks does not
	// need to be taught it, and a tour appearing after an update reads as
	// a bug rather than as a welcome.
	ui.setTour(pruned.onboardedAt === null)
	startup.cloudAppFingerprint.current = JSON.stringify({
		settings: store.stateRef.current.settings,
		routes: store.stateRef.current.routes,
	})
	startup.setReady(true)
}

/** Restores everything stored on this device, then marks the app ready. */
export const useStartup = (startup: Omit<Startup, 'setReady'>): boolean => {
	const [ready, setReady] = useState(false)
	const { dbAccount, restoreDbSession, restoreICloud } = startup
	useEffect(() => {
		void startApp({ ...startup, setReady })
		const abort = startup.search.abortRef
		return () => {
			abort.current.aborted = true
		}
	}, [dbAccount, restoreDbSession, restoreICloud])
	return ready
}
