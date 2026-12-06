// Persistence.
//
// Three stores, on purpose:
//
//   Preferences / localStorage  UI-owned watch configs. Read and written
//                               synchronously enough for rendering.
//   CapacitorKV (in the runner) the runner's copy, including scan state.
//   A second local key           settings, recent routes and the fare cache -
//                               things the runner never needs, kept apart so a
//                               month of cached intervals is not shipped into
//                               the runner on every save.
//
// The watches are kept in sync one way only: the UI pushes configs into the
// runner after every change. The runner merges them by id and never loses its
// own scan state, so the two owners cannot overwrite each other.
//
// The push is deliberately best-effort. Capacitor's own docs warn that "if the
// app is in the foreground, async calls to dispatchEvent may not resolve", so
// nothing in the UI is allowed to block on it. A dropped sync self-heals on the
// next change or app launch; the cost is one background cycle using stale
// configs.

import { BackgroundRunner } from '@capacitor/background-runner'
import { defaultSettings, migrateWatchConfig, type Settings } from './settings.js'
import { DEFAULT_DAYS_PER_RUN } from './watch-check.js'
import type { FareCache, RouteEntry } from './history.js'
import { readableJourneys, type TrackedJourney } from './journeys.js'
import type { Watch, WatchConfig } from './types.js'
import type { AppLocale } from './locale.js'
import { decodeAppState } from './storage-app-state.js'
import { isNative } from './storage-raw.js'
import { loadRecoverable, saveRecoverable, type StorageLoad } from './storage-recoverable.js'

export { readRaw, removeRaw, writeRaw } from './storage-raw.js'
export {
	STORAGE_BACKUP_SUFFIX, STORAGE_RECOVERY_SUFFIX,
	type StorageLoad, type StorageLoadStatus,
} from './storage-recoverable.js'

export const WATCHES_KEY = 'bahnsparer.watches'
export const APP_STATE_KEY = 'bahnsparer.state'
/**
 * Journeys the traveller is actually taking - a THIRD key, beside the two.
 *
 * It sits with the watches rather than in `bahnsparer.state` for the same
 * reason the watches do: the runner both reads and writes it, and the fare
 * cache in app state must never be shipped into the runner. It is not merged
 * INTO the watches because a watch is a question about a price and a journey is
 * a record of a trip - one save would then clobber the other's progress.
 */
export const JOURNEYS_KEY = 'bahnsparer.journeys'
export const RUNNER_LABEL = 'de.bahnsparer.app.pricecheck'
let runnerLocale: AppLocale = 'de'

/** Keep the standalone runner's notification language aligned with the app. */
export const syncRunnerLocale = (locale: AppLocale): void => {
	runnerLocale = locale
	if (!isNative()) {
		return
	}
	void Promise.resolve(BackgroundRunner.dispatchEvent({
		label: RUNNER_LABEL,
		event: 'saveLocale',
		details: { locale },
	})).catch(error => {
		console.warn('[storage] runner locale sync failed, will retry on next launch', error)
	})
}

const SYNC_TIMEOUT_MS = 3000

/** A runner event that gives up after `SYNC_TIMEOUT_MS`; a foreground dispatch may never resolve. */
const dispatchWithTimeout = (options: Parameters<typeof BackgroundRunner.dispatchEvent>[0]): Promise<unknown> => {
	const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), SYNC_TIMEOUT_MS))
	return Promise.race([BackgroundRunner.dispatchEvent(options), timeout])
}

export interface AppState {
	settings: Settings
	routes: RouteEntry[]
	cache: FareCache
	/**
	 * When the introduction was last finished or skipped, or null for never.
	 *
	 * App state rather than a setting: it records what happened, not something a
	 * traveller has an opinion about. `Settings` is deliberately kept to genuine
	 * preferences, and a seen-flag is not one - it is only re-openable from the
	 * settings screen the way "clear all data" is.
	 */
	onboardedAt: number | null
}

export const emptyAppState = (): AppState => ({
	settings: defaultSettings(),
	routes: [],
	cache: {},
	onboardedAt: null,
})

const decodeWatchConfigs = (value: unknown): WatchConfig[] => {
	if (!Array.isArray(value)) {
		throw new TypeError('watch store is not an array')
	}
	return (value as WatchConfig[]).map(migrateWatchConfig)
}

const decodeJourneys = (value: unknown): TrackedJourney[] => {
	if (!Array.isArray(value)) {
		throw new TypeError('journey store is not an array')
	}
	const journeys = readableJourneys(value)
	if (journeys.length !== value.length) {
		throw new Error('journey store contains an unreadable record')
	}
	return journeys
}

export const loadWatchConfigState = async (): Promise<StorageLoad<WatchConfig[]>> => loadRecoverable({
	key: WATCHES_KEY,
	shape: 'array',
	decode: decodeWatchConfigs,
	fallback: () => [],
	label: 'price alerts',
})

export const loadWatchConfigs = async (): Promise<WatchConfig[]> =>
	(await loadWatchConfigState()).value

/**
 * The runner's own copy, including everything it has learned.
 *
 * CapacitorKV is not readable from the WebView, so without this round trip the
 * watch list can only ever show what the user typed - no prices seen, no last
 * check, none of the observations behind the price line. Returns null when the
 * runner cannot answer, and the caller falls back to the UI-owned configs.
 */
export const loadWatchesFromRunner = async (): Promise<Watch[] | null> => {
	if (!isNative()) {
		return null
	}
	try {
		const result = await dispatchWithTimeout({
			label: RUNNER_LABEL, event: 'loadWatches', details: {},
		}) as { watches?: unknown } | undefined
		const watches = result?.watches
		if (!Array.isArray(watches)) {
			return null
		}
		return (watches as Watch[]).map(watch => ({ ...watch, ...migrateWatchConfig(watch) }))
	} catch (error) {
		console.warn('[storage] could not read the runner state', error)
		return null
	}
}

/**
 * Fire-and-forget mirror into the runner's key-value store.
 *
 * `daysPerRun` is pushed even though it is a constant now: an install that once
 * stored a hand-picked value in CapacitorKV would otherwise keep using it
 * forever, since the runner reads that key and never hears that the setting is
 * gone.
 */
const syncToRunner = (configs: WatchConfig[]): void => {
	if (!isNative()) {
		return
	}
	dispatchWithTimeout({
		label: RUNNER_LABEL,
		event: 'saveWatches',
		details: {
			watches: configs,
			daysPerRun: DEFAULT_DAYS_PER_RUN,
			locale: runnerLocale,
		},
	}).catch(error => {
		console.warn('[storage] runner sync failed, will retry on next change', error)
	})
}

export const saveWatchConfigs = async (configs: WatchConfig[]): Promise<void> => {
	await saveRecoverable({
		key: WATCHES_KEY,
		value: configs,
		shape: 'array',
		decode: decodeWatchConfigs,
		resetRecovery: configs.length === 0,
	})
	syncToRunner(configs)
}

/**
 * Re-pushes configs on app start, so a sync dropped while the app was in the
 * foreground is repaired without the user changing anything.
 */
export const resyncWatchConfigs = async (): Promise<void> => {
	if (!isNative()) {
		return
	}
	const stored = await loadWatchConfigState()
	// An empty fallback is not evidence that the traveller deleted every watch.
	// Pushing it after a failed migration would erase the runner's intact copy.
	if (stored.status === 'unreadable') {
		return
	}
	syncToRunner(stored.value)
}

/** The UI's own copy of the tracked journeys. */
export const loadJourneys = async (): Promise<TrackedJourney[]> => {
	return (await loadJourneyState()).value
}

export const loadJourneyState = async (): Promise<StorageLoad<TrackedJourney[]>> =>
	loadRecoverable({
		key: JOURNEYS_KEY,
		shape: 'array',
		decode: decodeJourneys,
		fallback: () => [],
		label: 'tracked journeys',
	})

const syncJourneysToRunner = (journeys: TrackedJourney[]): void => {
	if (!isNative()) {
		return
	}
	dispatchWithTimeout({
		label: RUNNER_LABEL, event: 'saveJourneys', details: { journeys },
	}).catch(error => {
		console.warn('[storage] journey sync failed, will retry on next change', error)
	})
}

export const saveJourneys = async (journeys: TrackedJourney[]): Promise<void> => {
	await saveRecoverable({
		key: JOURNEYS_KEY,
		value: journeys,
		shape: 'array',
		decode: decodeJourneys,
		resetRecovery: journeys.length === 0,
	})
	syncJourneysToRunner(journeys)
}

/**
 * The runner's copy, carrying the arrivals it actually captured.
 *
 * Exactly the round trip `loadWatchesFromRunner` makes, and for exactly the same
 * reason: CapacitorKV cannot be read from the WebView, so without this the
 * journey list shows only the locally stored plan and never what happened -
 * which for this feature is the entire content. Returns null when the runner
 * cannot answer, and the caller keeps its own copy.
 */
export const loadJourneysFromRunner = async (): Promise<TrackedJourney[] | null> => {
	if (!isNative()) {
		return null
	}
	try {
		const result = await dispatchWithTimeout({
			label: RUNNER_LABEL, event: 'loadJourneys', details: {},
		}) as { journeys?: unknown } | undefined
		const journeys = result?.journeys
		return Array.isArray(journeys) ? readableJourneys(journeys) : null
	} catch (error) {
		console.warn('[storage] could not read the runner journeys', error)
		return null
	}
}

/** Re-pushes journeys on app start, like `resyncWatchConfigs`. */
export const resyncJourneys = async (): Promise<void> => {
	if (!isNative()) {
		return
	}
	const stored = await loadJourneyState()
	if (stored.status === 'unreadable') {
		return
	}
	syncJourneysToRunner(stored.value)
}

export const loadAppState = async (): Promise<AppState> => {
	return (await loadRecoverable({
		key: APP_STATE_KEY,
		shape: 'object',
		decode: decodeAppState,
		fallback: emptyAppState,
		label: 'app settings',
	})).value
}

export const saveAppState = async (state: AppState, resetRecovery = false): Promise<void> => {
	await saveRecoverable({
		key: APP_STATE_KEY,
		value: state,
		shape: 'object',
		decode: value => value,
		resetRecovery,
	})
}

/** What one background run reports back. Mirrors the runner's own summary. */
export interface BackgroundRunSummary {
	watches: number
	alerts: number
	/** Cheapest fare across every watch after the run, or null when none. */
	low: number | null
	skipped?: 'empty'
	failed?: boolean
}

/**
 * A real run is six days per watch against a live API, and DB's own throttle
 * paces them. A minute is long enough for several watches and short enough that
 * a wedged run does not leave the button spinning forever.
 */
const RUN_TIMEOUT_MS = 60_000

/**
 * Runs the real background handler on demand, so the runner path (its own JS
 * engine, its own fetch, CapacitorKV, CapacitorNotifications) can be verified
 * on a device without waiting for the OS to schedule a periodic run.
 *
 * Returns what the run found, or `null` when it did not report back in time.
 * Null is not failure: Capacitor's own docs warn that a foreground
 * `dispatchEvent` may never resolve, and the run itself carries on regardless -
 * so the caller reads the runner's state instead of claiming an outcome.
 */
export const triggerBackgroundCheck = async (): Promise<BackgroundRunSummary | null> => {
	if (!isNative()) {
		throw new Error('Background Runner ist nur im nativen Build verf\u00fcgbar')
	}
	// Push the current configs first, so the runner definitely has them even if
	// an earlier fire-and-forget sync was dropped.
	await BackgroundRunner.dispatchEvent({
		label: RUNNER_LABEL,
		event: 'saveWatches',
		details: {
			watches: await loadWatchConfigs(),
			daysPerRun: DEFAULT_DAYS_PER_RUN,
			locale: runnerLocale,
		},
	})
	const quiet = new Promise<null>(settle => setTimeout(() => settle(null), RUN_TIMEOUT_MS))
	const answered = await Promise.race([
		BackgroundRunner.dispatchEvent({ label: RUNNER_LABEL, event: 'checkPrices', details: {} }),
		quiet,
	])
	if (!answered || typeof answered !== 'object') {
		return null
	}
	const summary = answered as Partial<BackgroundRunSummary>
	if (typeof summary.watches !== 'number' || typeof summary.alerts !== 'number') {
		return null
	}
	return {
		watches: summary.watches,
		alerts: summary.alerts,
		low: typeof summary.low === 'number' ? summary.low : null,
		skipped: summary.skipped,
		failed: summary.failed,
	}
}
