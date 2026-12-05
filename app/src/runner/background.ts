// Background Runner entry point.
//
// Runs in its own JS engine with no DOM, so it may only import pure logic from
// src/lib. Bundled to dist/runners/background.js by vite.runner.config.ts, so
// the fare logic stays defined once instead of being duplicated here.
//
// Each dispatch creates a fresh context that is destroyed as soon as resolve()
// or reject() is called, and calling one of them is mandatory - the OS may kill
// the process otherwise. Nothing may be kept in module scope between runs;
// CapacitorKV is the only durable state.

import { createDbApi } from '../lib/db-api.js'
import { createOperators } from '../lib/operator-registry.js'
import { directTransport, isAndroidDbTransportUrl } from '../lib/transport.js'
import { BACKGROUND_REQUEST_POLICY, withRequestPolicy } from '../lib/request-policy.js'
import {
	alertNotificationId, checkWatches, formatAlertBody, formatAlertTitle, DEFAULT_DAYS_PER_RUN,
} from '../lib/watch-check.js'
import { migrateWatchConfig } from '../lib/settings.js'
import { captureJourney } from '../lib/journey-capture.js'
import { checkJourneyDelays, type DelayAlert } from '../lib/journey-delay.js'
import {
	claimNotificationFor, dueForCapture, mergeJourneyObservations, readableJourneys,
	type ClaimNotification, type TrackedJourney,
} from '../lib/journeys.js'
import {
	emptyWatchState, type Transport, type TransportRequest, type TransportResponse, type Watch, type WatchConfig,
} from '../lib/types.js'
import { translateNotificationText } from '../lib/notification-i18n.js'
import type { AppLocale } from '../lib/locale.js'

declare const CapacitorKV: {
	set (key: string, value: string): void
	get (key: string): { value?: string }
	remove (key: string): void
}

// `scheduleAt` is REQUIRED, despite Android tolerating its absence. The iOS
// implementation parses options with a `guard let scheduleAt = ... as? Date`
// that throws when the key is missing, and the throw is swallowed into a
// JSContext exception - so an omitted date means no notification at all on
// iPhone, silently, while Android keeps working. Typed as required here so the
// compiler prevents that regression.
declare const CapacitorNotifications: {
	schedule (notifications: Array<{ id: number, title: string, body: string, scheduleAt: Date }>): void
}

// Every runner request is bounded: a native fetch that never answers would
// otherwise hold the whole background run until the OS ends it.
const runnerGlobals = globalThis as typeof globalThis & {
	_dbOfferRequest?: (request: TransportRequest) => void
	__dbOfferResult?: TransportResponse | { error: string }
}
const runnerTransport: Transport = async request => {
	const dbOfferRequest = runnerGlobals._dbOfferRequest
	if (!dbOfferRequest || !isAndroidDbTransportUrl(request.url)) return directTransport(request)

	dbOfferRequest(request)
	const result = runnerGlobals.__dbOfferResult
	delete runnerGlobals.__dbOfferResult
	if (!result) throw new Error('Android DB offer transport returned no response')
	if ('error' in result) throw new Error(result.error)
	return result
}
const transport = withRequestPolicy(runnerTransport, BACKGROUND_REQUEST_POLICY)

// iOS turns scheduleAt into a UNTimeIntervalNotificationTrigger measured from
// now, and that trigger rejects an interval of zero. A date already in the past
// is clamped to `Date()`, which yields exactly that zero. So "deliver now" has
// to be expressed as a small positive offset rather than the current instant.
const DELIVER_NOW_MS = 1000

const scheduleNow = (notifications: Array<{ id: number, title: string, body: string }>): void => {
	if (notifications.length === 0) return
	try {
		const scheduleAt = new Date(Date.now() + DELIVER_NOW_MS)
		CapacitorNotifications.schedule(notifications.map(notification => ({ ...notification, scheduleAt })))
	} catch (error) {
		// Captures and price checks stay useful when notifications are denied or unavailable.
		console.warn('[runner] could not schedule notifications', error)
	}
}

declare function addEventListener (
	event: string,
	handler: (resolve: (value?: unknown) => void, reject: (error?: unknown) => void, args: Record<string, unknown>) => void,
): void

const WATCHES_KEY = 'bahnsparer.watches'
const JOURNEYS_KEY = 'bahnsparer.journeys'
const DAYS_PER_RUN_KEY = 'bahnsparer.daysPerRun'
const LOCALE_KEY = 'bahnsparer.locale'

const readLocale = (): AppLocale => CapacitorKV.get(LOCALE_KEY)?.value === 'en' ? 'en' : 'de'

const localizedNotifications = <Notification extends { title: string, body: string }>(
	notifications: Notification[],
	locale: AppLocale,
): Notification[] => notifications.map(notification => ({
	...notification,
	title: translateNotificationText(locale, notification.title),
	body: translateNotificationText(locale, notification.body),
}))
const LIFECYCLE_PROBE_MS = 1_500

// Native instrumentation uses this diagnostic event to hold one QuickJS context
// open while Android stops and resumes the Activity. It performs no I/O and is
// otherwise inert; keeping the probe in the real bundle is what makes the
// vendor lifecycle regression deterministic.
addEventListener('lifecycleProbe', (resolve) => {
	setTimeout(() => resolve({ completed: true }), LIFECYCLE_PROBE_MS)
})

const readDaysPerRun = (): number => {
	try {
		const raw = CapacitorKV.get(DAYS_PER_RUN_KEY)?.value
		const parsed = raw ? Number(raw) : NaN
		// Clamped rather than trusted: this constant multiplies every user's
		// request load against a shared token bucket.
		return Number.isFinite(parsed) && parsed >= 1 && parsed <= 14 ? Math.round(parsed) : DEFAULT_DAYS_PER_RUN
	} catch {
		return DEFAULT_DAYS_PER_RUN
	}
}

const readWatches = (): Watch[] => {
	try {
		const raw = CapacitorKV.get(WATCHES_KEY)?.value
		if (!raw) return []
		const parsed = JSON.parse(raw)
		if (!Array.isArray(parsed)) return []
		// Watches written by an older build carry the pre-travellers option
		// shape; migrating on read keeps one definition of the current shape.
		return (parsed as Watch[]).map(watch => ({ ...watch, ...migrateWatchConfig(watch) }))
	} catch (error) {
		console.error('[runner] could not read watches', error)
		return []
	}
}

const writeWatches = (watches: Watch[]): void => {
	CapacitorKV.set(WATCHES_KEY, JSON.stringify(watches))
}

const readJourneys = (): TrackedJourney[] => {
	try {
		const raw = CapacitorKV.get(JOURNEYS_KEY)?.value
		if (!raw) return []
		// Filtered, not merely array-checked: every accessor in journeys.ts
		// indexes legs[0], and this list is walked BEFORE the price checks - so
		// one legless record would take the whole run down with it.
		return readableJourneys(JSON.parse(raw))
	} catch (error) {
		console.error('[runner] could not read journeys', error)
		return []
	}
}

const writeJourneys = (journeys: TrackedJourney[]): void => {
	CapacitorKV.set(JOURNEYS_KEY, JSON.stringify(journeys))
}

/**
 * Merges UI-owned config into the runner's copy, preserving each watch's scan
 * state. Watches removed in the UI disappear; new ones start with empty state.
 */
const mergeConfigs = (existing: Watch[], configs: WatchConfig[]): Watch[] => {
	const byId = new Map(existing.map(watch => [watch.id, watch]))
	return configs.map(config => {
		const previous = byId.get(config.id)
		if (!previous) return { ...config, ...emptyWatchState() }
		// A changed route, fare option or FILTER invalidates remembered prices.
		//
		// The filters belong in this key even though they cost no request: a
		// stored price is the cheapest fare UNDER the filters that were active
		// when it was found. Carrying it across a filter change made the results
		// table show fares that do not match the chips above them, and left
		// `notifiedPrices` suppressing an alert the new filters would have sent.
		const sameQuery = previous.origin.id === config.origin.id &&
			previous.destination.id === config.destination.id &&
			JSON.stringify(previous.options) === JSON.stringify(config.options) &&
			JSON.stringify(previous.filters) === JSON.stringify(config.filters)
		return {
			...config,
			knownPrices: sameQuery ? previous.knownPrices : {},
			notifiedPrices: sameQuery ? previous.notifiedPrices : {},
			notifiedRises: sameQuery ? (previous.notifiedRises ?? {}) : {},
			notifiedFlix: sameQuery ? (previous.notifiedFlix ?? {}) : {},
			altFares: sameQuery ? (previous.altFares ?? {}) : {},
			completedDays: sameQuery ? (previous.completedDays ?? []) : [],
			firstClassVerifiedFrom: sameQuery ? (previous.firstClassVerifiedFrom ?? {}) : {},
			cursor: sameQuery ? previous.cursor : 0,
			lastCheckedAt: previous.lastCheckedAt,
			// Exact-day freshness follows the evidence it describes. Keeping it
			// across a threshold edit is safe; keeping it across a route or fare
			// change would make a different journey look freshly observed.
			lastSeenAt: sameQuery ? (previous.lastSeenAt ?? {}) : {},
			// The observations are the watch's whole point over time - the fares it
			// found and the price line it draws. Dropping them on a config sync
			// would reset a traveller's entire history every time they nudge a price
			// limit, which is the most common edit there is. They still go on a
			// changed route or fare option, because they priced a different journey.
			observations: sameQuery ? (previous.observations ?? {}) : {},
		}
	})
}

addEventListener('saveWatches', (resolve, reject, args) => {
	try {
		const configs = (args.watches ?? []) as WatchConfig[]
		writeWatches(mergeConfigs(readWatches(), configs))
		if (typeof args.daysPerRun === 'number') CapacitorKV.set(DAYS_PER_RUN_KEY, String(args.daysPerRun))
		if (args.locale === 'de' || args.locale === 'en') CapacitorKV.set(LOCALE_KEY, args.locale)
		resolve()
	} catch (error) {
		console.error('[runner] saveWatches failed', error)
		reject(error)
	}
})

addEventListener('saveLocale', (resolve, reject, args) => {
	try {
		CapacitorKV.set(LOCALE_KEY, args.locale === 'en' ? 'en' : 'de')
		resolve()
	} catch (error) {
		reject(error)
	}
})

/**
 * Hands the runner's own copy back to the UI.
 *
 * The runner owns everything a watch learns - prices seen, when it last ran, the
 * history behind the sparkline - and CapacitorKV is not readable from the
 * WebView. Without this the watch list can only ever show what the user typed.
 */
addEventListener('saveJourneys', (resolve, reject, args) => {
	try {
		const incoming = readableJourneys(args.journeys)
		writeJourneys(mergeJourneyObservations(incoming, readJourneys()))
		resolve()
	} catch (error) {
		console.error('[runner] saveJourneys failed', error)
		reject(error)
	}
})

addEventListener('loadJourneys', (resolve, reject) => {
	try {
		resolve({ journeys: readJourneys() })
	} catch (error) {
		console.error('[runner] loadJourneys failed', error)
		reject(error)
	}
})

addEventListener('loadWatches', (resolve, reject) => {
	try {
		resolve({ watches: readWatches() })
	} catch (error) {
		console.error('[runner] loadWatches failed', error)
		reject(error)
	}
})

/**
 * What one run did, handed back to whoever asked for it.
 *
 * The periodic wake ignores this; the in-app test button is the caller that
 * needs it. That button used to say "gestartet" and stop there, which answers
 * nothing: the run happens in another JS engine, so the only way the app can
 * report a result is for the run to state one.
 */
interface RunSummary {
	watches: number
	alerts: number
	/** Cheapest fare across every watch after this run, or null when none. */
	low: number | null
	/** Set when no price watch exists. */
	skipped?: 'empty'
	/** At least one required price request failed, or the run threw. */
	failed?: boolean
}

// `reject` is intentionally unused: see the catch below.
/**
 * Record what any in-progress journey is actually doing.
 *
 * Failures are swallowed per journey: one unreachable board must not stop the
 * price checks this run also exists for, and a leg left uncaptured is reported
 * honestly as `nicht-erfasst` rather than as a punctual arrival.
 */
const captureRunningJourneys = async (): Promise<ClaimNotification[]> => {
	const journeys = readJourneys()
	const due = dueForCapture(journeys, Date.now())
	if (due.length === 0) return []

	const byId = new Map<string, TrackedJourney>()
	const notifications: ClaimNotification[] = []
	for (const journey of due) {
		try {
			const captured = await captureJourney(transport, journey, Date.now())
			byId.set(journey.id, captured)
			const notification = claimNotificationFor(journey, captured)
			if (notification) notifications.push(notification)
		} catch (error) {
			console.error('[runner] could not capture a journey', error)
		}
	}
	if (byId.size === 0) return []
	writeJourneys(journeys.map(one => byId.get(one.id) ?? one))
	console.log(`[runner] captured ${byId.size} journey(s) in progress`)
	return notifications
}

/**
 * Announced delays for the tracked rides, on the same wake.
 *
 * `dueForDelayCheck` yields nothing without a journey that is about to run or
 * under way, so a run without one spends zero requests here - the same budget
 * shape as the capture pass (bahnsparer-db-api.md). The alternative search
 * runs only when a notification actually goes out.
 */
const checkTrackedDelays = async (): Promise<DelayAlert[]> => {
	const journeys = readJourneys()
	if (journeys.length === 0) return []
	try {
		const api = createDbApi({ transport, rejectionsMayHideBlock: true })
		const { journeys: updated, alerts } = await checkJourneyDelays(
			transport, api, journeys, Date.now(),
		)
		if (updated.some((one, index) => one !== journeys[index])) writeJourneys(updated)
		if (alerts.length > 0) console.log(`[runner] ${alerts.length} delay alert(s)`)
		return alerts
	} catch (error) {
		console.error('[runner] delay check failed', error)
		return []
	}
}

addEventListener('checkPrices', (resolve) => {
	const run = async (): Promise<RunSummary> => {
		// Journeys first, and deliberately BEFORE the early return below: a
		// traveller can be on a train without having a single price watch, and a
		// missed arrival cannot be recovered afterwards - DB serves realtime for
		// the current day only. A price check missed now simply happens next time.
		//
		// The budget rule in bahnsparer-db-api.md still holds: `dueForCapture`
		// yields nothing unless a journey is actually running, and it re-asks at
		// most every ten minutes, so a run with no trip in progress spends zero
		// requests here.
			const locale = readLocale()
			const claimNotifications = await captureRunningJourneys()
			scheduleNow(localizedNotifications(claimNotifications, locale))
			scheduleNow(localizedNotifications(await checkTrackedDelays(), locale))

		const watches = readWatches()
		if (watches.length === 0) return { watches: 0, alerts: 0, low: null, skipped: 'empty' }

		// The runner's fetch hides HTTP errors behind a bare rejection, so a DB
		// block has to be inferred to reach the Vendo fallback (db-api.ts).
		const api = createDbApi({ transport, retries: 0, rejectionsMayHideBlock: true })
		// The runner's own fetch is natively backed, which is all any competing
		// operator needs here - no key, no session. A watch on a route none of
		// them serves resolves to nothing from shipped data and spends nothing.
		const operators = createOperators(transport)
		const { watches: updated, alerts, checkedDays, failedDays } = await checkWatches(api, watches, {
			daysPerRun: readDaysPerRun(),
			operators,
		})
		writeWatches(updated)

		if (alerts.length > 0) {
			scheduleNow(alerts.map(alert => ({
				id: alertNotificationId(alert.watchId, alert.isoDay, alert.reason),
					title: translateNotificationText(locale, formatAlertTitle(alert)),
					body: translateNotificationText(locale, formatAlertBody(alert)),
			})))
		}
		console.log(`[runner] checked ${checkedDays} day(s), ${failedDays} failed, ${alerts.length} alert(s)`)

		let low: number | null = null
		for (const watch of updated) {
			for (const isoDay of Object.keys(watch.knownPrices)) {
				const price = watch.knownPrices[isoDay]
				if (low === null || price < low) low = price
			}
		}
		return {
			watches: updated.length,
			alerts: alerts.length,
			low,
			...(failedDays > 0 ? { failed: true } : {}),
			...(checkedDays === 0 && failedDays === 0 ? { skipped: 'empty' as const } : {}),
		}
	}

	run().then(summary => resolve(summary)).catch(error => {
		console.error('[runner] checkPrices failed', error)
		// Resolve rather than reject: a transient network failure should not
		// make the OS treat the periodic task as broken. `failed` distinguishes
		// it from a run that found nothing, so the test button does not report
		// a network outage as "nichts Neues".
		resolve({ watches: 0, alerts: 0, low: null, failed: true })
	})
})
