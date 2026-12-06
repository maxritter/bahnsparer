// The Background Runner's journey passes: capture what a running trip does,
// and announce delays. Split out of background.ts.

import { createDbApi } from '../lib/db-api.js'
import { captureJourney } from '../lib/journey-capture.js'
import { checkJourneyDelays, type DelayAlert } from '../lib/journey-delay.js'
import type { PlanAlert } from '../lib/journey-plan-change.js'
import { checkJourneyPlans } from '../lib/journey-plan-check.js'
import { claimNotificationFor, dueForCapture, type ClaimNotification, type TrackedJourney } from '../lib/journeys.js'
import { transport } from './background-transport.js'
import { readJourneys, writeJourneys } from './background-watches.js'

/**
 * Record what any in-progress journey is actually doing.
 *
 * Failures are swallowed per journey: one unreachable board must not stop the
 * price checks this run also exists for, and a leg left uncaptured is reported
 * honestly as `nicht-erfasst` rather than as a punctual arrival.
 */
export const captureRunningJourneys = async (): Promise<ClaimNotification[]> => {
	const journeys = readJourneys()
	const due = dueForCapture(journeys, Date.now())
	if (due.length === 0) {
		return []
	}

	const byId = new Map<string, TrackedJourney>()
	const notifications: ClaimNotification[] = []
	for (const journey of due) {
		try {
			const captured = await captureJourney(transport, journey, Date.now())
			byId.set(journey.id, captured)
			const notification = claimNotificationFor(journey, captured)
			if (notification) {
				notifications.push(notification)
			}
		} catch (error) {
			console.error('[runner] could not capture a journey', error)
		}
	}
	if (byId.size === 0) {
		return []
	}
	writeJourneys(journeys.map(one => byId.get(one.id) ?? one))
	console.log(`[runner] captured ${byId.size} journey(s) in progress`)
	return notifications
}

/**
 * DB's plan for a journey departing within the next day, read once before the
 * delay window opens. `dueForPlanCheck` yields nothing without such a journey,
 * so a run without one spends zero requests here (bahnsparer-db-api.md).
 */
export const checkTrackedPlans = async (): Promise<PlanAlert[]> => {
	const journeys = readJourneys()
	if (journeys.length === 0) {
		return []
	}
	try {
		// retries: 0 like the price pass; a failed read is tried again hours later.
		const api = createDbApi({ transport, retries: 0, rejectionsMayHideBlock: true })
		const { journeys: updated, alerts } = await checkJourneyPlans(api, journeys, Date.now())
		if (updated.some((one, index) => one !== journeys[index])) {
			writeJourneys(updated)
		}
		if (alerts.length > 0) {
			console.log(`[runner] ${alerts.length} plan change alert(s)`)
		}
		return alerts
	} catch (error) {
		console.error('[runner] plan check failed', error)
		return []
	}
}

/**
 * Announced delays for the tracked rides, on the same wake.
 *
 * `dueForDelayCheck` yields nothing without a journey that is about to run or
 * under way, so a run without one spends zero requests here - the same budget
 * shape as the capture pass (bahnsparer-db-api.md). The alternative search
 * runs only when a notification actually goes out.
 */
export const checkTrackedDelays = async (): Promise<DelayAlert[]> => {
	const journeys = readJourneys()
	if (journeys.length === 0) {
		return []
	}
	try {
		const api = createDbApi({ transport, rejectionsMayHideBlock: true })
		const { journeys: updated, alerts } = await checkJourneyDelays(
			transport, api, journeys, Date.now(),
		)
		if (updated.some((one, index) => one !== journeys[index])) {
			writeJourneys(updated)
		}
		if (alerts.length > 0) {
			console.log(`[runner] ${alerts.length} delay alert(s)`)
		}
		return alerts
	} catch (error) {
		console.error('[runner] delay check failed', error)
		return []
	}
}
