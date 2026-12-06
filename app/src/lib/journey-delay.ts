// Announced-delay alerts for tracked journeys, run by the Background Runner.
//
// One departure-board request per journey that is about to run or under way,
// at most every ten minutes (`bahnsparer-db-api.md`: background checks stay
// small and rotate; a run with no near-term journey spends nothing here). The
// alternative search costs its own bounded requests and runs only when a
// notification is actually going out for an endangered transfer or a
// cancellation - never on a quiet check.
//
// Runner boundary: everything here must work without DOM, Intl, URL and the
// score models (`score.ts` is UI-only). Delay evidence is therefore DB's own
// announced prognosis, not the local uncertainty model - the model refines the
// picture in the open companion, the notification reports what DB announced.

import type { DbApi } from './db-api.js'
import {
	isCancelledDbBooking, journeyStatus,
	type TrackedJourney, type TrackedLeg,
} from './journeys.js'
import { findRescue, type RescueOption } from './rescue.js'
import { defaultFareOptions, type Transport } from './types.js'
import {
	MIN_TRANSFER_MIN, alertFor, legContext, ms, remainingTransfer,
	type Alternative, type DelayAlert, type LegContext, type LiveDeparture,
} from './journey-delay-alert.js'
import { liveDepartureOf } from './journey-delay-board.js'
import { utf16CodeUnitAt } from './utf16-code-unit.js'

export type { DelayAlert } from './journey-delay-alert.js'

/** DB announces a run's delays only once it is near; asking earlier is wasted. */
export const DELAY_LOOKAHEAD_MS = 90 * 60_000
/** How long a check's answer is considered current. */
export const DELAY_RECHECK_MS = 10 * 60_000
/** Below this an announced delay is not worth a notification. */
export const DELAY_NOTIFY_MIN = 5
/** A known delay re-notifies only once it worsened by this much. */
export const DELAY_RENOTIFY_STEP_MIN = 5
/** Ranks a cancellation above every minute figure in the notified record. */
const CANCELLED_RANK = 10_000

/** Stable local notification id for one journey's delay alerts - a newer
 * announcement replaces the previous notification instead of stacking. */
export const delayNotificationId = (journeyId: string): number => {
	// An Int32Array cell keeps the Java-style 32-bit overflow of the hash. One
	// term per code point, and an astral character contributes only its first
	// UTF-16 unit: that is how the ids were first derived, and a stored
	// notification must keep resolving to its journey.
	const hash = new Int32Array(1)
	for (const char of `delay:${journeyId}`) {
		hash[0] = Math.imul(hash[0], 31) + utf16CodeUnitAt(char, 0)
	}
	return -(Math.abs(hash[0]) % 2147483646) - 1
}

/** Resolve a tapped delay notification against the locally stored journeys. */
export const resolveDelayNotification = (id: number, journeys: TrackedJourney[]): string | null =>
	journeys.find(journey => delayNotificationId(journey.id) === id)?.id ?? null

const legKeyOf = (leg: TrackedLeg): string => `${leg.line}:${leg.departure}`

/** The leg the traveller still has ahead of them, or -1 once all are done. */
const upcomingLegIndex = (legs: TrackedLeg[], nowMs: number): number =>
	legs.findIndex(leg => leg.actualArrival === null && ms(leg.arrival) > nowMs)

/**
 * The journeys worth a board request right now: booked and inside the
 * announcement window, or under way - and not asked in the last ten minutes.
 */
export const dueForDelayCheck = (journeys: TrackedJourney[], nowMs: number): TrackedJourney[] =>
	journeys.filter(journey => {
		if (isCancelledDbBooking(journey)) {
			return false
		}
		const status = journeyStatus(journey, nowMs)
		if (status !== 'gebucht' && status !== 'laeuft') {
			return false
		}
		if (ms(journey.legs[0].departure) - nowMs > DELAY_LOOKAHEAD_MS) {
			return false
		}
		if (upcomingLegIndex(journey.legs, nowMs) < 0) {
			return false
		}
		return (journey.delayCheckedAt ?? 0) + DELAY_RECHECK_MS <= nowMs
	})

const firstRescue = async (
	request: Promise<{ complete: boolean, options: RescueOption[] }>, station: string,
): Promise<Alternative | null> => {
	const result = await request
	return result.complete && result.options.length > 0
		? { option: result.options[0], station }
		: null
}

/** The one alternative worth naming, or null when none was found or needed. */
const alternativeFor = async (
	api: DbApi, journey: TrackedJourney, context: LegContext, live: LiveDeparture,
): Promise<Alternative | null> => {
	const { leg, next, finalLeg } = context
	const options = journey.options ?? defaultFareOptions()
	if (live.cancelled) {
		return firstRescue(findRescue(api, {
			transferName: leg.from,
			destName: finalLeg.to,
			afterISO: new Date(ms(leg.departure)).toISOString(),
			baselineArrivalISO: null,
			exclude: { line: leg.line, departure: leg.departure },
			options,
			stationIds: { transfer: leg.fromExtId, destination: finalLeg.toExtId },
		}), leg.from)
	}
	const remaining = remainingTransfer(context, live)
	if (!next || remaining === null || remaining >= MIN_TRANSFER_MIN) {
		return null
	}
	return firstRescue(findRescue(api, {
		transferName: leg.to,
		destName: finalLeg.to,
		afterISO: new Date(ms(leg.arrival) + live.delayMinutes * 60_000).toISOString(),
		baselineArrivalISO: null,
		exclude: { line: next.line, departure: next.departure },
		options,
		stationIds: { transfer: leg.toExtId, destination: finalLeg.toExtId },
	}), leg.to)
}

const shouldNotify = (rank: number, notified: number): boolean =>
	rank >= DELAY_NOTIFY_MIN && rank >= notified + DELAY_RENOTIFY_STEP_MIN

type JourneyCheck = { journey: TrackedJourney, alert: DelayAlert | null }

/** Ask the board for the journey's upcoming leg and decide whether to notify. */
const checkJourney = async (
	transport: Transport, api: DbApi, journey: TrackedJourney, nowMs: number,
): Promise<JourneyCheck> => {
	const checked: TrackedJourney = { ...journey, delayCheckedAt: nowMs }
	const legIndex = upcomingLegIndex(journey.legs, nowMs)
	const context = legIndex < 0 ? null : legContext(journey.legs, legIndex)
	if (!context) {
		return { journey: checked, alert: null }
	}
	const live = await liveDepartureOf(transport, context.leg)
	if (!live) {
		return { journey: checked, alert: null }
	}
	const key = legKeyOf(context.leg)
	const rank = live.cancelled ? CANCELLED_RANK : live.delayMinutes
	if (!shouldNotify(rank, journey.notifiedDelays?.[key] ?? 0)) {
		return { journey: checked, alert: null }
	}
	const alternative = await alternativeFor(api, journey, context, live).catch(() => null)
	return {
		journey: { ...checked, notifiedDelays: { ...journey.notifiedDelays, [key]: rank } },
		alert: alertFor(delayNotificationId(journey.id), context, live, alternative),
	}
}

/**
 * One delay pass over the tracked journeys.
 *
 * Failures are swallowed per journey, exactly like the capture pass: an
 * unreachable board must not stop the price checks, and an unasked journey
 * stays unasked (`delayCheckedAt` untouched) rather than silently "fine".
 */
export const checkJourneyDelays = async (
	transport: Transport, api: DbApi, journeys: TrackedJourney[], nowMs: number,
): Promise<{ journeys: TrackedJourney[], alerts: DelayAlert[] }> => {
	const due = new Set(dueForDelayCheck(journeys, nowMs).map(journey => journey.id))
	if (due.size === 0) {
		return { journeys, alerts: [] }
	}
	const alerts: DelayAlert[] = []
	const updated: TrackedJourney[] = []
	for (const journey of journeys) {
		if (!due.has(journey.id)) {
			updated.push(journey)
			continue
		}
		try {
			const result = await checkJourney(transport, api, journey, nowMs)
			if (result.alert) {
				alerts.push(result.alert)
			}
			updated.push(result.journey)
		} catch (error) {
			console.error('[runner] could not check a journey for delays', error)
			updated.push(journey)
		}
	}
	return { journeys: updated, alerts }
}
