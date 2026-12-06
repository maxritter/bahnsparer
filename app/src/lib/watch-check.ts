// Fare-drop detection. Runs unchanged in the Background Runner and in the
// foreground ("check now"), so there is one definition of when an alert fires.
//
// Request budget is the design constraint. A watch covering 28 days cannot be
// rescanned every 15 minutes - that would be 112 requests/hour against an API
// whose 429 bucket starts complaining after a few hundred requests a day. So
// each run checks a rotating slice of `daysPerRun` days and advances a cursor.
// At the default (6 days, 15 min) a watch costs ~24 requests/hour and a full
// 28-day window refreshes about every 75 minutes.
//
// The parts live in watch-check-days.ts (which days, notification ids),
// watch-check-alert.ts (when a fare is news), watch-check-day.ts and
// watch-check-run.ts (one day, one watch) and watch-check-format.ts (the
// notification text). This module is the one entry point callers import.

import { todayInBerlin } from './calendar.js'
import { createRequestPool, type RequestPool } from './throttle.js'
import type { OperatorProvider } from './operators.js'
import type { DbApi } from './db-api.js'
import type { Watch } from './types.js'
import type { FareAlert } from './watch-check-alert.js'
import { checkWatch } from './watch-check-run.js'

export {
	alertNotificationId, alertsOn, resolveAlertNotification, watchableFilters, watchedDays,
} from './watch-check-days.js'
export { OPERATOR_ALERT_MIN_SAVING, RISE_ALERT_RATIO, type FareAlert } from './watch-check-alert.js'
export { formatAlertBody, formatAlertTitle } from './watch-check-format.js'

export const DEFAULT_DAYS_PER_RUN = 6

export interface CheckOptions {
	pool?: RequestPool
	daysPerRun?: number
	concurrency?: number
	spacingMs?: number
	now?: Date
	/**
	 * Competing operators to price alongside DB. Omitted or empty, the run
	 * behaves exactly as it did before this existed - which is also what a watch
	 * on a route nobody else serves gets.
	 */
	operators?: OperatorProvider[]
}

/**
 * Checks one slice of each watch and returns the watches with updated state
 * plus any alerts that should be shown. Pure with respect to storage and
 * notifications - the caller persists and notifies.
 */
export const checkWatches = async (api: DbApi, watches: Watch[], {
	daysPerRun = DEFAULT_DAYS_PER_RUN,
	concurrency = 2,
	spacingMs = 500,
	now = new Date(),
	operators = [],
	pool,
}: CheckOptions = {}): Promise<{ watches: Watch[], alerts: FareAlert[], checkedDays: number, failedDays: number }> => {
	const run = {
		api,
		now,
		today: todayInBerlin(now),
		daysPerRun,
		concurrency,
		spacingMs,
		operators,
		pricePool: pool ?? createRequestPool({ concurrency, spacingMs }),
	}
	const alerts: FareAlert[] = []
	const updated: Watch[] = []
	let checkedDays = 0
	let failedDays = 0

	for (const watch of watches) {
		if (watch.paused) {
			updated.push(watch)
			continue
		}
		const outcome = await checkWatch(watch, run)
		updated.push(outcome.watch)
		alerts.push(...outcome.alerts)
		checkedDays += outcome.checkedDays
		failedDays += outcome.failedDays
	}

	return { watches: updated, alerts, checkedDays, failedDays }
}
