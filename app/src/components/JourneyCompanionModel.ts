// What the journey companion reads off its legs, runs and delays: pure
// derivations, so the screen in JourneyCompanionView.tsx only lays them out.

import type { RunStop, TrainRun } from '../lib/db-vendo.js'
import { formatClock } from '../lib/filters.js'
import type { LegDelays } from '../lib/journey-track.js'
import { indexOfStopByName } from '../lib/live-trip.js'
import type { RescueOption } from '../lib/rescue.js'
import { liveArrivalWindow, type LiveArrivalModel } from '../lib/score.js'
import type { Leg } from '../lib/types.js'
import { shift } from './JourneyCompanionClock.js'

export const DOT = ' \u00b7 '

export const arrivalDelayLabel = (minutes: number | null, riding: boolean): string => {
	/*
	 * Without a figure the screen may only say when one is coming - and once the
	 * train has left, "vor der Abfahrt" names a moment in the past. Neither
	 * wording may read as "on time"; unknown stays unknown.
	 */
	if (minutes === null) {
		return riding ? 'noch keine Live-Zeit von DB' : 'DB-Zeit folgt vor der Abfahrt'
	}
	if (minutes > 0) {
		return `+${minutes} min`
	}
	if (minutes < 0) {
		return `${Math.abs(minutes)} min fr\u00fcher`
	}
	return 'nach aktuellem Stand p\u00fcnktlich'
}

/** The stop of a run that belongs to this station, by name. */
export const stopOf = (run: TrainRun | null | undefined, name: string): RunStop | null => {
	if (!run) {
		return null
	}
	const index = indexOfStopByName(run.stops, name)
	return index >= 0 ? run.stops[index] : null
}

/** Whole minutes from `earlier` to `later`. */
export const minutesBetween = (later: string, earlier: string): number =>
	Math.round((Date.parse(later) - Date.parse(earlier)) / 60_000)

export const isLate = (minutes: number | null | undefined): minutes is number =>
	minutes !== null && minutes !== undefined && minutes > 0

/** A live platform before the planned one. */
export const platformOf = (stop: RunStop | null | undefined): string | null =>
	stop?.platformActual ?? stop?.platform ?? null

export type FinalFacts = {
	finalLeg: Leg | undefined
	finalRun: TrainRun | null
	finalStopIndex: number
	finalStop: RunStop | null
	destinationDelay: number | null
	finalArrival: string | null
	finalDestination: string
	finalCancelled: boolean
	hasLiveArrival: boolean
	finalPlatform: string | null
}

const delayedArrival = (planned: string | null, delayMin: number | null): string | null => {
	if (planned === null || delayMin === null) {
		return planned
	}
	return new Date(Date.parse(planned) + delayMin * 60_000).toISOString()
}

/** The destination as the arrival tile reads it: planned, live or cancelled. */
export const finalFactsOf = (legs: Leg[], runs: Array<TrainRun | null>, delays: LegDelays[]): FinalFacts => {
	const destinationDelay = delays[legs.length - 1]?.arrivalDelayMin ?? null
	const finalLeg = legs.at(-1)
	const finalRun = runs[legs.length - 1] ?? null
	const finalStopIndex = finalRun && finalLeg ? indexOfStopByName(finalRun.stops, finalLeg.to) : -1
	const finalStop = finalStopIndex >= 0 ? (finalRun?.stops[finalStopIndex] ?? null) : null
	const plannedFinalArrival = finalStop?.arrival ?? finalLeg?.arrival ?? null
	const actualArrival = finalStop?.arrivalActual ?? null
	return {
		finalLeg,
		finalRun,
		finalStopIndex,
		finalStop,
		destinationDelay,
		finalArrival: actualArrival ?? delayedArrival(plannedFinalArrival, destinationDelay),
		finalDestination: finalStop?.name ?? finalLeg?.to ?? 'deinem Ziel',
		finalCancelled: finalStop?.cancelled === true || finalLeg?.cancelled === true,
		hasLiveArrival: destinationDelay !== null || actualArrival !== null,
		finalPlatform: platformOf(finalStop) ?? finalLeg?.toPlatform ?? null,
	}
}

/** The model's planning bound around DB's arrival for the booked final train. */
export const liveArrivalBoundOf = ({ model, facts, nowMs }: {
	model: LiveArrivalModel | null | undefined
	facts: FinalFacts
	nowMs: number
}): string | null => {
	const { destinationDelay, finalLeg, finalRun, finalStopIndex, finalCancelled } = facts
	if (!model || destinationDelay === null || finalCancelled) {
		return null
	}
	if (!finalLeg || !finalRun || finalStopIndex < 0) {
		return null
	}
	const firstDeparture = finalRun.stops.find(stop => stop.departure)?.departure
	if (!firstDeparture) {
		return null
	}
	const scheduledArrivalMs = Date.parse(finalLeg.arrival)
	const day = new Date(`${finalLeg.arrival.slice(0, 10)}T12:00:00Z`).getUTCDay()
	const window = liveArrivalWindow(model, {
		forecastDelay: destinationDelay,
		minutesUntilScheduledArrival: Math.round((scheduledArrivalMs - nowMs) / 60_000),
		plannedElapsed: Math.round((scheduledArrivalMs - Date.parse(firstDeparture)) / 60_000),
		destinationStopIndex: finalStopIndex + 1,
		arrivalHour: Number(finalLeg.arrival.slice(11, 13)),
		isWeekend: Number(day === 0 || day === 6),
		isRegional: Number(finalLeg.product === 'REGIONAL' || finalLeg.product === 'SBAHN'),
	})
	if (!window || window.p90DelayMinutes - destinationDelay < 2) {
		return null
	}
	return shift(finalLeg.arrival, window.p90DelayMinutes)
}

export const arrivalSourceOf = (hasLiveArrival: boolean, staleLive: boolean): string => {
	if (!hasLiveArrival) {
		return 'Geplante Ankunft'
	}
	return staleLive ? 'Letzte DB-Prognose' : 'Aktuelle DB-Ankunft'
}

export type ArrivalOutlook = {
	reachableArrival: string | null
	reachableDelayMin: number | null
	rightsDelayMin: number | null
}

/** The reachable alternative's arrival and how far both stand from the booked one. */
export const arrivalOutlookOf = (
	facts: FinalFacts,
	reachableOption: RescueOption | null,
	bookedFinalLeg: Leg | undefined,
): ArrivalOutlook => {
	const reachableArrival = facts.finalCancelled ? null : (reachableOption?.arrival ?? null)
	const fromBooked = (arrival: string | null): number | null =>
		arrival && bookedFinalLeg ? minutesBetween(arrival, bookedFinalLeg.arrival) : null
	/*
	 * How far the expected arrival stands from the booked one - the baseline
	 * passenger rights count from (8a, 2026-09-18). Only with a live figure, and
	 * never for a cancelled destination, which has no arrival to measure.
	 */
	const expectedArrival = reachableArrival ?? (facts.hasLiveArrival ? facts.finalArrival : null)
	return {
		reachableArrival,
		reachableDelayMin: fromBooked(reachableArrival),
		rightsDelayMin: facts.finalCancelled ? null : fromBooked(expectedArrival),
	}
}

const gleisSuffix = (platform: string | null): string => (platform ? `${DOT}Gleis ${platform}` : '')

/** The reminder's text: the train, its arrival and, when known, the platform. */
export const alarmBodyOf = (line: string, arrival: string | null, platform: string | null): string =>
	`${line} kommt gegen ${formatClock(arrival ?? '')} an${gleisSuffix(platform)}.`
