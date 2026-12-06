// The Background Runner's durable state in CapacitorKV: watches, tracked
// journeys, the run size and the notification language. Split out of
// background.ts; the same runner limits apply (no DOM, Intl or URL).

import { DEFAULT_DAYS_PER_RUN } from '../lib/watch-check.js'
import { migrateWatchConfig } from '../lib/settings.js'
import { readableJourneys, type TrackedJourney } from '../lib/journeys.js'
import { emptyWatchState, type Watch, type WatchConfig, type WatchState } from '../lib/types.js'
import type { AppLocale } from '../lib/locale.js'

declare const CapacitorKV: {
	set (key: string, value: string): void
	get (key: string): { value?: string }
	remove (key: string): void
}

const WATCHES_KEY = 'bahnsparer.watches'
const JOURNEYS_KEY = 'bahnsparer.journeys'
const DAYS_PER_RUN_KEY = 'bahnsparer.daysPerRun'
const LOCALE_KEY = 'bahnsparer.locale'

const MIN_DAYS_PER_RUN = 1
const MAX_DAYS_PER_RUN = 14

export const readLocale = (): AppLocale => CapacitorKV.get(LOCALE_KEY)?.value === 'en' ? 'en' : 'de'

export const writeLocale = (locale: AppLocale): void => {
	CapacitorKV.set(LOCALE_KEY, locale)
}

export const writeDaysPerRun = (daysPerRun: number): void => {
	CapacitorKV.set(DAYS_PER_RUN_KEY, String(daysPerRun))
}

const inRunRange = (value: number): boolean =>
	Number.isFinite(value) && value >= MIN_DAYS_PER_RUN && value <= MAX_DAYS_PER_RUN

export const readDaysPerRun = (): number => {
	try {
		const raw = CapacitorKV.get(DAYS_PER_RUN_KEY)?.value
		const parsed = raw ? Number(raw) : Number.NaN
		// Clamped rather than trusted: this constant multiplies every user's
		// request load against a shared token bucket.
		return inRunRange(parsed) ? Math.round(parsed) : DEFAULT_DAYS_PER_RUN
	} catch {
		return DEFAULT_DAYS_PER_RUN
	}
}

export const readWatches = (): Watch[] => {
	try {
		const raw = CapacitorKV.get(WATCHES_KEY)?.value
		const parsed: unknown = raw ? JSON.parse(raw) : null
		if (!Array.isArray(parsed)) {
			return []
		}
		// Watches written by an older build carry the pre-travellers option
		// shape; migrating on read keeps one definition of the current shape.
		return (parsed as Watch[]).map(watch => ({ ...watch, ...migrateWatchConfig(watch) }))
	} catch (error) {
		console.error('[runner] could not read watches', error)
		return []
	}
}

export const writeWatches = (watches: Watch[]): void => {
	CapacitorKV.set(WATCHES_KEY, JSON.stringify(watches))
}

export const readJourneys = (): TrackedJourney[] => {
	try {
		const raw = CapacitorKV.get(JOURNEYS_KEY)?.value
		if (!raw) {
			return []
		}
		// Filtered, not merely array-checked: every accessor in journeys.ts
		// indexes legs[0], and this list is walked BEFORE the price checks - so
		// one legless record would take the whole run down with it.
		return readableJourneys(JSON.parse(raw))
	} catch (error) {
		console.error('[runner] could not read journeys', error)
		return []
	}
}

export const writeJourneys = (journeys: TrackedJourney[]): void => {
	CapacitorKV.set(JOURNEYS_KEY, JSON.stringify(journeys))
}

/*
 * A changed route, fare option or FILTER invalidates remembered prices.
 *
 * The filters belong in this key even though they cost no request: a
 * stored price is the cheapest fare UNDER the filters that were active
 * when it was found. Carrying it across a filter change made the results
 * table show fares that do not match the chips above them, and left
 * `notifiedPrices` suppressing an alert the new filters would have sent.
 */
const isSameQuery = (previous: Watch, config: WatchConfig): boolean =>
	previous.origin.id === config.origin.id &&
	previous.destination.id === config.destination.id &&
	JSON.stringify(previous.options) === JSON.stringify(config.options) &&
	JSON.stringify(previous.filters) === JSON.stringify(config.filters)

/** The scan state a watch keeps when only its threshold or schedule changed. */
const keptScanState = (previous: Watch): WatchState => ({
	knownPrices: previous.knownPrices,
	notifiedPrices: previous.notifiedPrices,
	notifiedRises: previous.notifiedRises ?? {},
	notifiedFlix: previous.notifiedFlix ?? {},
	altFares: previous.altFares ?? {},
	completedDays: previous.completedDays ?? [],
	firstClassVerifiedFrom: previous.firstClassVerifiedFrom ?? {},
	cursor: previous.cursor,
	lastCheckedAt: previous.lastCheckedAt,
	// Exact-day freshness follows the evidence it describes. Keeping it
	// across a threshold edit is safe; keeping it across a route or fare
	// change would make a different journey look freshly observed.
	lastSeenAt: previous.lastSeenAt ?? {},
	// The observations are the watch's whole point over time - the fares it
	// found and the price line it draws. Dropping them on a config sync
	// would reset a traveller's entire history every time they nudge a price
	// limit, which is the most common edit there is. They still go on a
	// changed route or fare option, because they priced a different journey.
	observations: previous.observations ?? {},
})

/** The scan state of a watch whose query changed: only the last run time survives. */
const clearedScanState = (previous: Watch): WatchState => ({
	knownPrices: {},
	notifiedPrices: {},
	notifiedRises: {},
	notifiedFlix: {},
	altFares: {},
	completedDays: [],
	firstClassVerifiedFrom: {},
	cursor: 0,
	lastCheckedAt: previous.lastCheckedAt,
	lastSeenAt: {},
	observations: {},
})

/**
 * Merges UI-owned config into the runner's copy, preserving each watch's scan
 * state. Watches removed in the UI disappear; new ones start with empty state.
 */
export const mergeConfigs = (existing: Watch[], configs: WatchConfig[]): Watch[] => {
	const byId = new Map(existing.map(watch => [watch.id, watch]))
	return configs.map(config => {
		const previous = byId.get(config.id)
		if (!previous) {
			return { ...config, ...emptyWatchState() }
		}
		const state = isSameQuery(previous, config) ? keptScanState(previous) : clearedScanState(previous)
		return { ...config, ...state }
	})
}
