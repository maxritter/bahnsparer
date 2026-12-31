// The journey as the companion screen reads it on each render: transfers and
// progress, the train being ridden or boarded, and the arrival's planning hint.

import { useMemo } from 'react'
import { todayInBerlin } from '../lib/calendar.js'
import type { TrainRun } from '../lib/db-vendo.js'
import {
	activeRiskTransferIndex, journeyProgress, journeyTransfers, type JourneyProgress, type JourneyTransfer,
} from '../lib/journey-track.js'
import { nextStopIndex } from '../lib/live-trip.js'
import type { RescueResult } from '../lib/rescue.js'
import { legTransferProbabilities } from '../lib/score.js'
import { estimateTrainPosition } from '../lib/train-position.js'
import type { Leg } from '../lib/types.js'
import type { Async } from './JourneyCompanionClock.js'
import type { JourneyLive, ScoreSource } from './JourneyCompanionHooks.js'
import { type ArrivalPlanHint, arrivalPlanHintOf, type FinalFacts } from './JourneyCompanionModel.js'
import type { ArrivalReminder } from './JourneyCompanionReminder.js'
import { cachedScorer, currentTransferIndexOf } from './JourneyCompanionRoute.js'
import { locationLabelOf, type ProgressStop, progressStopsOf } from './JourneyCompanionStops.js'

/** The changes of the journey, its progress and the two changes that matter now. */
export const useTransfers = (legs: Leg[], live: JourneyLive, source: ScoreSource | null) => {
	const { delays } = live
	// Memoised separately from `transfers`: the probabilities depend only on the
	// planned journey, so the 30 s live poll must not recompute them.
	const probabilities = useMemo(
		() => (source ? legTransferProbabilities(legs, source.table, source.model) : []),
		[legs, source],
	)
	const transfers = useMemo(() => journeyTransfers(legs, delays, probabilities), [legs, delays, probabilities])
	const progress = useMemo(() => journeyProgress(legs, Date.now(), delays), [legs, delays])
	const urgentTransferIndex = activeRiskTransferIndex(transfers, progress)
	const currentTransferIndex = currentTransferIndexOf(transfers, progress)
	return {
		transfers,
		progress,
		urgentTransferIndex,
		urgentTransfer: urgentTransferIndex === null ? null : transfers[urgentTransferIndex],
		currentTransferIndex,
		currentTransfer: currentTransferIndex >= 0 ? transfers[currentTransferIndex] : null,
	}
}

/** The scorer for rescue options, rebuilt only when the score data arrives. */
export const useScorer = (source: ScoreSource | null) =>
	useMemo(() => (source ? cachedScorer(source.table, source.model) : undefined), [source])

/** The planning hint, recomputed only when the facts it reads change. */
export const useArrivalPlanHint = (source: ScoreSource | null, facts: FinalFacts, staleLive: boolean): ArrivalPlanHint | null => {
	const { destinationDelay, finalLeg, finalRun, finalStopIndex, finalCancelled, finalArrival } = facts
	const model = source?.liveArrivalModel
	const table = source?.table ?? null
	return useMemo(
		() => arrivalPlanHintOf({ model, facts, table, nowMs: Date.now(), staleLive }),
		[model, table, staleLive, destinationDelay, finalLeg, finalRun, finalStopIndex, finalCancelled, finalArrival],
	)
}

/** The train the traveller is on or heading for, and where it stands. */
export const activeTrainOf = ({ legs, progress, live, nearTerm }: {
	legs: Leg[]
	progress: JourneyProgress
	live: JourneyLive
	nearTerm: boolean
}) => {
	const index = progress.activeLegIndex
	const activeRun = live.runs[index] ?? live.lastRuns.current[index] ?? null
	const activeStopIndex = activeRun ? nextStopIndex(activeRun.stops, Date.now()) : undefined
	return {
		activeLegIndex: index,
		boardingLeg: nearTerm && progress.phase !== 'arrived' ? (legs[index] ?? null) : null,
		boardingHasSequence: live.hasSequence[index] === true,
		activeRun,
		activeStopIndex,
		activeStop: activeRun && activeStopIndex !== undefined ? activeRun.stops[activeStopIndex] : null,
		/** Sitting in the train: the ride view reorders around the live facts (4b). */
		riding: progress.phase === 'riding' || progress.phase === 'transfer',
	}
}

export const reminderDescriptionOf = (reminder: ArrivalReminder): string =>
	reminder.alarmHint ?? (reminder.alarmOn ? `${reminder.alarmLead} Minuten vor Ankunft` : 'Aus')

/** The reminder row exists only on the phone, for a live arrival still far enough ahead. */
export const showsReminderControl = (native: boolean, facts: FinalFacts, alarmDue: boolean): boolean =>
	native && Boolean(facts.finalArrival) && alarmDue && !facts.finalCancelled

/**
 * The "Heute" note says the app follows by itself; quiet once late or cancelled.
 * Without notifications and without a DB time yet, the arrival tile already says
 * "DB-Zeit folgt vor der Abfahrt", so the note would only repeat it.
 */
export const showsAutoNoteFor = (phase: JourneyProgress['phase'], facts: FinalFacts, canNotify: boolean): boolean => {
	if (phase !== 'before' || facts.finalCancelled || !facts.finalArrival) {
		return false
	}
	if (!canNotify && facts.destinationDelay === null) {
		return false
	}
	return facts.destinationDelay === null || facts.destinationDelay <= 0
}

/** The head's facts: route, travel day and the lines ridden. */
export const headOf = (legs: Leg[], finalLeg: Leg | undefined, title: string) => {
	const firstLeg = legs.length > 0 ? legs[0] : null
	return {
		firstLeg,
		route: firstLeg && finalLeg ? `${firstLeg.from} \u2192 ${finalLeg.to}` : title,
		// "Heute" is earned by the travel day, not by being open: the companion now
		// opens itself on that day (2026-09 design, 2a), and the head says why.
		travelDayToday: firstLeg?.departure.slice(0, 10) === todayInBerlin(new Date()),
		lines: Array.from(new Set(legs.map(leg => leg.line))),
	}
}

/** The rescue search after a missed change, the one the arrival tile reads over. */
export const missedRescueOf = (
	urgentTransfer: JourneyTransfer | null,
	rescues: Record<number, Async<RescueResult>>,
): Async<RescueResult> | undefined =>
	urgentTransfer?.tier === 'missed' ? rescues[urgentTransfer.fromLegIndex] : undefined

export const staleLiveOf = (live: JourneyLive): boolean => live.updatedAt !== null && !live.liveAnswered

type ActiveTrain = ReturnType<typeof activeTrainOf>

/** Where the ridden train is right now, in words, for the map row. */
export const locationOf = (train: ActiveTrain, live: JourneyLive, locale: string): string | null => {
	const { activeRun, activeLegIndex } = train
	const position = activeRun ? estimateTrainPosition(activeRun, Date.now(), live.runReceivedAt[activeLegIndex] ?? null) : null
	return locationLabelOf(position, activeRun, locale)
}

export const progressStripOf = (train: ActiveTrain, legs: Leg[]): ProgressStop[] =>
	train.riding ? progressStopsOf(train.activeRun, train.activeStopIndex, legs[train.activeLegIndex]) : []

/** The run and its age for the opened map, the latest one the poll has. */
export const mapRunOf = (selection: { index: number, run: TrainRun, receivedAt: number | null }, live: JourneyLive) => ({
	run: live.runs[selection.index] ?? live.lastRuns.current[selection.index] ?? selection.run,
	receivedAt: live.runReceivedAt[selection.index] ?? selection.receivedAt,
})
