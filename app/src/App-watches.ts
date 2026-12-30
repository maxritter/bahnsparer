import { useCallback, useMemo } from 'react'
import { DEFAULT_WEEKS, todayInBerlin } from './lib/calendar.js'
import { createDbApi } from './lib/db-api.js'
import type { createOperators } from './lib/operator-registry.js'
import { showAlerts } from './lib/notifications.js'
import { saveWatchConfigs } from './lib/storage.js'
import { foregroundPool } from './lib/throttle.js'
import { emptyWatchState, toWatchConfig, type Watch, type WatchConfig } from './lib/types.js'
import { userErrorMessage } from './lib/user-error.js'
import { checkWatches, watchableFilters, watchedDays } from './lib/watch-check.js'
import { PRICE_CHECK_FAILED } from './App-checks.js'
import type { AppStore } from './App-core.js'
import { newId, onBlocked, onVendoBlocked, transport } from './App-platform.js'
import { copyLabel } from './App-search.js'
import { watchAddedStatus } from './App-status.js'
import type { AppUi } from './App-ui.js'

interface WatchStore {
	store: AppStore
	runICloudSync: () => Promise<void>
	operators: ReturnType<typeof createOperators>
	setError: AppUi['setError']
}

const persistWatches = async ({ store, runICloudSync }: WatchStore, next: Watch[]): Promise<void> => {
	store.watchesRef.current = next
	store.setWatches(next)
	// Not a hand-written list of fields to drop: `toWatchConfig` derives it
	// from `emptyWatchState()`, so a new piece of runner state cannot leak
	// into the UI-owned store the way `notifiedRises` did.
	const configs: WatchConfig[] = next.map(toWatchConfig)
	await saveWatchConfigs(configs)
	void runICloudSync()
}

/** Resolves the added watches that name today; true once every day was checked. */
const checkTodayWatches = async (context: WatchStore, next: Watch[], todayWatches: Watch[]): Promise<boolean> => {
	const { store, setError } = context
	try {
		const result = await checkWatches(
			createDbApi({ transport, retries: 0, onBlocked, onVendoBlocked }),
			todayWatches,
			{ operators: context.operators, pool: foregroundPool() },
		)
		await showAlerts(result.alerts, store.stateRef.current.settings.language)
		const checked = new Map(result.watches.map(watch => [watch.id, watch]))
		const merged = next.map(watch => checked.get(watch.id) ?? watch)
		store.watchesRef.current = merged
		store.setWatches(merged)
		if (result.failedDays > 0) {
			setError(PRICE_CHECK_FAILED)
			return false
		}
		return true
	} catch (error_) {
		setError(userErrorMessage(error_))
		return false
	}
}

/** Save new watches and immediately resolve any explicitly named current day. */
const persistAddedWatches = async (context: WatchStore, added: Watch[]): Promise<boolean> => {
	const next = [...context.store.watchesRef.current, ...added]
	await persistWatches(context, next)
	const today = todayInBerlin()
	const todayWatches = added.filter(watch => watch.dates?.includes(today))
	if (todayWatches.length === 0) {
		return false
	}
	return checkTodayWatches(context, next, todayWatches)
}

/**
 * The same watch again, with its filters open and the original untouched.
 *
 * A copy rather than an edit, because a watch's filters are the question it
 * asks - changing them in place throws away every price the run has found
 * under the old ones (`mergeConfigs` invalidates on a filter change, and has
 * to). Someone who wants to know what "ab 08:00" would cost keeps the answer
 * they already have and asks the second question beside it.
 */
const cloneOf = (source: Watch): Watch => {
	// A copy of an alert whose days have all passed would be over before it
	// ran once (P7: "Duplizieren uebernimmt Route, Optionen und Filter fuer
	// neue Termine"). It keeps everything but the dates and watches the
	// coming days instead - the same rolling window a fresh search stores.
	const over = watchedDays(source, todayInBerlin()).length === 0
	return {
		...toWatchConfig(source),
		...(over ? { dates: undefined, days: Math.max(source.dates?.length ?? 0, DEFAULT_WEEKS * 7) } : {}),
		id: newId(),
		label: copyLabel(source.label, source.origin.name, source.destination.name),
		createdAt: Date.now(),
		...emptyWatchState(),
	}
}

/** Saving, copying, changing and opening the watches under Preise. */
export const useWatchList = (
	{ store, runICloudSync, operators, ui, watches }: Omit<WatchStore, 'setError'> & { ui: AppUi, watches: Watch[] },
) => {
	const { setError, setTab, setStatus, focusWatch, askForNotifications } = ui
	const actions = useMemo(() => {
		const context: WatchStore = { store, runICloudSync, operators, setError }
		return {
			persistWatches: (next: Watch[]) => persistWatches(context, next),
			persistAddedWatches: (added: Watch[]) => persistAddedWatches(context, added),
		}
	}, [store, runICloudSync, operators, setError])
	/**
	 * Opens the day a tapped price alert was about.
	 *
	 * The alert quoted a fare on a day, and the run stored the train behind
	 * it - so the tap lands on that row in the watch's own results, marked.
	 *
	 * It used to rebuild a one-day calendar on the SEARCH tab instead, which
	 * answered a different question: the traveller came from a notification
	 * about a watch and arrived somewhere the watch is not, with a grid of
	 * mostly empty cells around the single price it could restore.
	 *
	 * A day that no longer belongs to the watch resolves to nothing and simply
	 * shows the watch list, which is also what Android's grouped summary hits:
	 * it carries no single alert's id.
	 */
	const openAlert = useCallback((watchId: string, isoDay: string) => {
		setTab('alerts')
		if (watches.some(candidate => candidate.id === watchId)) {
			focusWatch(watchId, isoDay)
		}
	}, [watches, setTab, focusWatch])
	const cloneWatch = useCallback(async (watchId: string) => {
		const at = watches.findIndex(candidate => candidate.id === watchId)
		if (at < 0) {
			return
		}
		const copy = cloneOf(watches[at])
		await actions.persistWatches([...watches.slice(0, at + 1), copy, ...watches.slice(at + 1)])
		// No travel day: the list reads that as "just cloned, open its filters".
		focusWatch(copy.id, '')
	}, [watches, actions, focusWatch])
	const removeWatch = (id: string): void => {
		void actions.persistWatches(watches.filter(watch => watch.id !== id))
	}
	const patchWatch = (id: string, part: Partial<WatchConfig>): void => {
		const sanitized = part.filters ? { ...part, filters: watchableFilters(part.filters) } : part
		void actions.persistWatches(watches.map(watch => (watch.id === id ? { ...watch, ...sanitized } : watch)))
	}
	const createWatches = async (next: Watch[], permission: AppUi['permission'], queueReview: () => void) => {
		await askForNotifications(permission)
		const checkedToday = await actions.persistAddedWatches(next)
		setStatus(watchAddedStatus(next.length, checkedToday))
		queueReview()
	}
	return { ...actions, openAlert, cloneWatch, removeWatch, patchWatch, createWatches }
}

export type WatchList = ReturnType<typeof useWatchList>
