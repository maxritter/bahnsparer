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

import { Capacitor } from '@capacitor/core'
import { Preferences } from '@capacitor/preferences'
import { BackgroundRunner } from '@capacitor/background-runner'
import { defaultSettings, migrateSettings, migrateWatchConfig, type Settings } from './settings.js'
import { DEFAULT_DAYS_PER_RUN } from './watch-check.js'
import type { FareCache, RouteEntry } from './history.js'
import { readableJourneys, type TrackedJourney } from './journeys.js'
import type { Watch, WatchConfig } from './types.js'
import type { AppLocale } from './locale.js'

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
	if (!isNative()) return
	void Promise.resolve(BackgroundRunner.dispatchEvent({
		label: RUNNER_LABEL,
		event: 'saveLocale',
		details: { locale },
	})).catch(error => {
		console.warn('[storage] runner locale sync failed, will retry on next launch', error)
	})
}

/**
 * Two independent safety copies for every user-authored store.
 *
 * `.backup` follows the last value this build decoded successfully. `.recovery`
 * keeps the value that existed before the current storage code first touched
 * it, so a faulty migration cannot erase the only old-shape copy on its first
 * launch. Both live in the same platform store as the primary value; they are
 * recovery data, not a second source of live state.
 */
export const STORAGE_BACKUP_SUFFIX = '.backup'
export const STORAGE_RECOVERY_SUFFIX = '.recovery'

const SYNC_TIMEOUT_MS = 3000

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

const isNative = (): boolean => Capacitor.isNativePlatform()

/**
 * One stored string, from whichever store this platform has.
 *
 * Exported because the version gate needs the same durability guarantee as the
 * watches: `localStorage` in a WKWebView can be evicted under storage pressure,
 * and a gate that forgets it was told "no" is not a gate.
 */
export const readRaw = async (key: string): Promise<string | null> => {
	if (!isNative()) {
		try {
			return localStorage.getItem(key)
		} catch {
			return null
		}
	}
	const { value } = await Preferences.get({ key })
	return value
}

export const writeRaw = async (key: string, value: string): Promise<void> => {
	if (!isNative()) {
		try {
			localStorage.setItem(key, value)
		} catch {
			// Private mode or a full quota must not break the app.
		}
		return
	}
	await Preferences.set({ key, value })
}

export const removeRaw = async (key: string): Promise<void> => {
	if (!isNative()) {
		try {
			localStorage.removeItem(key)
		} catch {
			// Same contract as writeRaw: storage trouble must not break the app.
		}
		return
	}
	await Preferences.remove({ key })
}

type StoredShape = 'array' | 'object'

const shaped = (value: unknown, shape: StoredShape): boolean =>
	(shape === 'array'
		? Array.isArray(value)
		: typeof value === 'object' && value !== null && !Array.isArray(value))

const decodeRaw = <T>(raw: string, shape: StoredShape, decode: (value: unknown) => T): T => {
	const parsed = JSON.parse(raw) as unknown
	if (!shaped(parsed, shape)) throw new Error(`stored ${shape} has the wrong shape`)
	return decode(parsed)
}

const copyIfChanged = async (key: string, raw: string): Promise<void> => {
	if (await readRaw(key) !== raw) await writeRaw(key, raw)
}

/**
 * Preserve the pre-migration bytes before calling any current-shape decoder.
 *
 * JSON syntax and the outer container are the only safe checks here: applying
 * today's migration before taking this copy would make the copy depend on the
 * very code it is meant to survive.
 */
const seedRecovery = async (key: string, raw: string | null, shape: StoredShape): Promise<void> => {
	if (raw === null || await readRaw(`${key}${STORAGE_RECOVERY_SUFFIX}`) !== null) return
	try {
		const parsed = JSON.parse(raw) as unknown
		if (shaped(parsed, shape)) await writeRaw(`${key}${STORAGE_RECOVERY_SUFFIX}`, raw)
	} catch {
		// A malformed primary must never replace a recovery copy.
	}
}

export type StorageLoadStatus = 'empty' | 'ok' | 'recovered' | 'unreadable'

export interface StorageLoad<T> {
	value: T
	status: StorageLoadStatus
}

const loadRecoverable = async <T>({
	key, shape, decode, fallback, label,
}: {
	key: string
	shape: StoredShape
	decode: (value: unknown) => T
	fallback: () => T
	label: string
}): Promise<StorageLoad<T>> => {
	const primary = await readRaw(key)
	await seedRecovery(key, primary, shape)
	const candidates: Array<{ source: 'primary' | 'backup' | 'recovery', raw: string | null }> = [
		{ source: 'primary', raw: primary },
		{ source: 'backup', raw: await readRaw(`${key}${STORAGE_BACKUP_SUFFIX}`) },
		{ source: 'recovery', raw: await readRaw(`${key}${STORAGE_RECOVERY_SUFFIX}`) },
	]
	let lastError: unknown = null
	for (const candidate of candidates) {
		if (candidate.raw === null) continue
		let value: T
		try {
			value = decodeRaw(candidate.raw, shape, decode)
		} catch (error) {
			lastError = error
			continue
		}
		try {
			if (candidate.source === 'primary') {
				await copyIfChanged(`${key}${STORAGE_BACKUP_SUFFIX}`, candidate.raw)
			} else {
				// Repair the primary so the next launch does not need recovery again.
				await writeRaw(key, candidate.raw)
			}
		} catch (error) {
			// Maintenance writes are best-effort. A full or unavailable store must not
			// make data that was already decoded successfully disappear from this load.
			console.warn(`[storage] could not refresh ${label} recovery copies`, error)
		}
		if (candidate.source !== 'primary') {
			console.warn(`[storage] restored ${label} from ${candidate.source}`)
		}
		return {
			value,
			status: candidate.source === 'primary' ? 'ok' : 'recovered',
		}
	}
	if (lastError !== null) console.warn(`[storage] could not recover ${label}`, lastError)
	return { value: fallback(), status: lastError === null ? 'empty' : 'unreadable' }
}

const saveRecoverable = async <T>({
	key, value, shape, decode, resetRecovery,
}: {
	key: string
	value: T
	shape: StoredShape
	decode: (value: unknown) => unknown
	resetRecovery: boolean
}): Promise<void> => {
	const previous = await readRaw(key)
	await seedRecovery(key, previous, shape)
	if (previous !== null) {
		try {
			decodeRaw(previous, shape, decode)
			await copyIfChanged(`${key}${STORAGE_BACKUP_SUFFIX}`, previous)
		} catch {
			// Keep the last readable backup; never promote malformed primary data.
		}
	}

	const next = JSON.stringify(value)
	await writeRaw(key, next)
	if (resetRecovery) {
		// An explicitly emptied list is a deletion, not migration damage. Keeping
		// older copies would resurrect data the traveller deliberately removed.
		await writeRaw(`${key}${STORAGE_BACKUP_SUFFIX}`, next)
		await writeRaw(`${key}${STORAGE_RECOVERY_SUFFIX}`, next)
	}
}

const decodeWatchConfigs = (value: unknown): WatchConfig[] => {
	if (!Array.isArray(value)) throw new Error('watch store is not an array')
	return (value as WatchConfig[]).map(migrateWatchConfig)
}

const decodeJourneys = (value: unknown): TrackedJourney[] => {
	if (!Array.isArray(value)) throw new Error('journey store is not an array')
	const journeys = readableJourneys(value)
	if (journeys.length !== value.length) throw new Error('journey store contains an unreadable record')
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
	if (!isNative()) return null
	try {
		const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), SYNC_TIMEOUT_MS))
		const result = await Promise.race([
			BackgroundRunner.dispatchEvent({ label: RUNNER_LABEL, event: 'loadWatches', details: {} }),
			timeout,
		]) as { watches?: unknown } | undefined
		const watches = result?.watches
		if (!Array.isArray(watches)) return null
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
	if (!isNative()) return
	const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), SYNC_TIMEOUT_MS))
	Promise.race([
		BackgroundRunner.dispatchEvent({
			label: RUNNER_LABEL,
			event: 'saveWatches',
				details: {
					watches: configs,
					daysPerRun: DEFAULT_DAYS_PER_RUN,
					locale: runnerLocale,
				},
		}),
		timeout,
	]).catch(error => {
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
	if (!isNative()) return
	const stored = await loadWatchConfigState()
	// An empty fallback is not evidence that the traveller deleted every watch.
	// Pushing it after a failed migration would erase the runner's intact copy.
	if (stored.status === 'unreadable') return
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
	if (!isNative()) return
	const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), SYNC_TIMEOUT_MS))
	Promise.race([
		BackgroundRunner.dispatchEvent({
			label: RUNNER_LABEL, event: 'saveJourneys', details: { journeys },
		}),
		timeout,
	]).catch(error => {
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
	if (!isNative()) return null
	try {
		const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), SYNC_TIMEOUT_MS))
		const result = await Promise.race([
			BackgroundRunner.dispatchEvent({ label: RUNNER_LABEL, event: 'loadJourneys', details: {} }),
			timeout,
		]) as { journeys?: unknown } | undefined
		const journeys = result?.journeys
		return Array.isArray(journeys) ? readableJourneys(journeys) : null
	} catch (error) {
		console.warn('[storage] could not read the runner journeys', error)
		return null
	}
}

/** Re-pushes journeys on app start, like `resyncWatchConfigs`. */
export const resyncJourneys = async (): Promise<void> => {
	if (!isNative()) return
	const stored = await loadJourneyState()
	if (stored.status === 'unreadable') return
	syncJourneysToRunner(stored.value)
}

export const loadAppState = async (): Promise<AppState> => {
	return (await loadRecoverable({
		key: APP_STATE_KEY,
		shape: 'object',
		decode: value => {
			const parsed = value as Partial<AppState>
			return {
				settings: migrateSettings(parsed.settings),
				routes: Array.isArray(parsed.routes) ? parsed.routes : [],
				cache: (parsed.cache && typeof parsed.cache === 'object') ? parsed.cache : {},
				// An install that predates the introduction has stored state but no
				// flag. Treating that as "already seen" is deliberate: an existing user
				// who has been searching for weeks does not need to be taught the app,
				// and a tour that appears after an update reads as a bug.
				onboardedAt: typeof parsed.onboardedAt === 'number' ? parsed.onboardedAt : 0,
			}
		},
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
	if (!isNative()) throw new Error('Background Runner ist nur im nativen Build verf\u00fcgbar')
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
	if (!answered || typeof answered !== 'object') return null
	const summary = answered as Partial<BackgroundRunSummary>
	if (typeof summary.watches !== 'number' || typeof summary.alerts !== 'number') return null
	return {
		watches: summary.watches,
		alerts: summary.alerts,
		low: typeof summary.low === 'number' ? summary.low : null,
		skipped: summary.skipped,
		failed: summary.failed,
	}
}
