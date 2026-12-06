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

import '../lib/runtime-fallbacks.js'
import { createDbApi } from '../lib/db-api.js'
import { createOperators } from '../lib/operator-registry.js'
import {
	alertNotificationId, checkWatches, formatAlertBody, formatAlertTitle, type FareAlert,
} from '../lib/watch-check.js'
import { mergeJourneyObservations, readableJourneys } from '../lib/journeys.js'
import type { Watch, WatchConfig } from '../lib/types.js'
import { translateNotificationText } from '../lib/notification-i18n.js'
import type { AppLocale } from '../lib/locale.js'
import {
	mergeConfigs, readDaysPerRun, readJourneys, readLocale, readWatches,
	writeDaysPerRun, writeJourneys, writeLocale, writeWatches,
} from './background-watches.js'
import { transport } from './background-transport.js'
import { captureRunningJourneys, checkTrackedDelays, checkTrackedPlans } from './background-journeys.js'

// `scheduleAt` is REQUIRED, despite Android tolerating its absence. The iOS
// implementation parses options with a `guard let scheduleAt = ... as? Date`
// that throws when the key is missing, and the throw is swallowed into a
// JSContext exception - so an omitted date means no notification at all on
// iPhone, silently, while Android keeps working. Typed as required here so the
// compiler prevents that regression.
declare const CapacitorNotifications: {
	schedule (notifications: Array<{ id: number, title: string, body: string, scheduleAt: Date }>): void
}

// iOS turns scheduleAt into a UNTimeIntervalNotificationTrigger measured from
// now, and that trigger rejects an interval of zero. A date already in the past
// is clamped to `Date()`, which yields exactly that zero. So "deliver now" has
// to be expressed as a small positive offset rather than the current instant.
const DELIVER_NOW_MS = 1000

const scheduleNow = (notifications: Array<{ id: number, title: string, body: string }>): void => {
	if (notifications.length === 0) {
		return
	}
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

const localizedNotifications = <Notification extends { title: string, body: string }>(
	notifications: Notification[],
	locale: AppLocale,
): Notification[] => notifications.map(notification => ({
	...notification,
	title: translateNotificationText(locale, notification.title),
	body: translateNotificationText(locale, notification.body),
}))

const LIFECYCLE_PROBE_MS = 1500

// Native instrumentation uses this diagnostic event to hold one QuickJS context
// open while Android stops and resumes the Activity. It performs no I/O and is
// otherwise inert; keeping the probe in the real bundle is what makes the
// vendor lifecycle regression deterministic.
addEventListener('lifecycleProbe', (resolve) => {
	setTimeout(() => resolve({ completed: true }), LIFECYCLE_PROBE_MS)
})

addEventListener('saveWatches', (resolve, reject, args) => {
	try {
		const configs = (args.watches ?? []) as WatchConfig[]
		writeWatches(mergeConfigs(readWatches(), configs))
		if (typeof args.daysPerRun === 'number') {
			writeDaysPerRun(args.daysPerRun)
		}
		if (args.locale === 'de' || args.locale === 'en') {
			writeLocale(args.locale)
		}
		resolve()
	} catch (error) {
		console.error('[runner] saveWatches failed', error)
		reject(error)
	}
})

addEventListener('saveLocale', (resolve, reject, args) => {
	try {
		writeLocale(args.locale === 'en' ? 'en' : 'de')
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

const alertNotifications = (alerts: FareAlert[], locale: AppLocale): Array<{ id: number, title: string, body: string }> =>
	alerts.map(alert => ({
		id: alertNotificationId(alert.watchId, alert.isoDay, alert.reason),
		title: translateNotificationText(locale, formatAlertTitle(alert)),
		body: translateNotificationText(locale, formatAlertBody(alert)),
	}))

/** Cheapest fare any watch knows after this run, or null when none. */
const lowestKnownPrice = (watches: Watch[]): number | null => {
	const prices = watches.flatMap(watch => Object.values(watch.knownPrices))
	return prices.length > 0 ? Math.min(...prices) : null
}

const priceRunSummary = (
	watches: Watch[],
	alerts: FareAlert[],
	{ checkedDays, failedDays }: { checkedDays: number, failedDays: number },
): RunSummary => ({
	watches: watches.length,
	alerts: alerts.length,
	low: lowestKnownPrice(watches),
	...(failedDays > 0 ? { failed: true } : {}),
	...(checkedDays === 0 && failedDays === 0 ? { skipped: 'empty' as const } : {}),
})

/**
 * Journeys first, and deliberately BEFORE the price checks: a traveller can be
 * on a train without having a single price watch, and a missed arrival cannot
 * be recovered afterwards - DB serves realtime for the current day only. A
 * price check missed now simply happens next time.
 *
 * The budget rule in bahnsparer-db-api.md still holds: `dueForCapture`
 * yields nothing unless a journey is actually running, and it re-asks at
 * most every ten minutes, so a run with no trip in progress spends zero
 * requests here.
 */
const runJourneyChecks = async (locale: AppLocale): Promise<void> => {
	const claimNotifications = await captureRunningJourneys()
	scheduleNow(localizedNotifications(claimNotifications, locale))
	scheduleNow(localizedNotifications(await checkTrackedPlans(), locale))
	scheduleNow(localizedNotifications(await checkTrackedDelays(), locale))
}

const runPriceChecks = async (locale: AppLocale): Promise<RunSummary> => {
	const watches = readWatches()
	if (watches.length === 0) {
		return { watches: 0, alerts: 0, low: null, skipped: 'empty' }
	}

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

	scheduleNow(alertNotifications(alerts, locale))
	console.log(`[runner] checked ${checkedDays} day(s), ${failedDays} failed, ${alerts.length} alert(s)`)
	return priceRunSummary(updated, alerts, { checkedDays, failedDays })
}

// `reject` is intentionally unused: see the catch below.
addEventListener('checkPrices', (resolve) => {
	const run = async (): Promise<RunSummary> => {
		const locale = readLocale()
		await runJourneyChecks(locale)
		return runPriceChecks(locale)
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
