// The stops around the traveller: the progress strip, the stops still ahead,
// where the train is and the reserved seat.

import type { RunStop, TrainRun } from '../lib/db-vendo.js'
import type { JourneyProgress } from '../lib/journey-track.js'
import { indexOfStopByName } from '../lib/live-trip.js'
import type { TrainPosition } from '../lib/train-position.js'
import type { Leg } from '../lib/types.js'
import { DOT, type FinalFacts, minutesBetween, platformOf } from './JourneyCompanionModel.js'

export type ProgressStop = { name: string, passed: boolean, current: boolean }

/**
 * The ridden leg as a progress strip (4b, 2026-09 design): travelled stops
 * filled, the current one ringed, the destination open. It answers "how far
 * along am I" without opening the route map, and only exists while riding -
 * before departure there is no progress to show.
 */
export const progressStopsOf = (
	activeRun: TrainRun | null,
	activeStopIndex: number | undefined,
	activeLeg: Leg | undefined,
): ProgressStop[] => {
	if (!activeRun || activeStopIndex === undefined || !activeLeg) {
		return []
	}
	const board = indexOfStopByName(activeRun.stops, activeLeg.from)
	const alight = indexOfStopByName(activeRun.stops, activeLeg.to)
	if (board < 0 || alight <= board) {
		return []
	}
	/*
	 * Nothing left to show once the train is at its last stop for this leg:
	 * the ring would sit on the destination and repeat its name. The next
	 * stop row and the arrival tile already carry that moment.
	 */
	if (activeStopIndex >= alight) {
		return []
	}
	return activeRun.stops.slice(board, alight + 1).map((stop, index) => ({
		name: stop.name,
		passed: board + index < activeStopIndex,
		current: board + index === activeStopIndex,
	}))
}

export type NextStop = { name: string, iso: string | null, delay: number, platform: string | null }

const nextStopOf = (stop: RunStop): NextStop => {
	const iso = stop.arrival ?? stop.departure
	const actual = stop.arrivalActual ?? stop.departureActual
	const delay = iso && actual ? minutesBetween(actual, iso) : 0
	return { name: stop.name, iso, delay: Math.max(0, delay), platform: platformOf(stop) }
}

/** The stops still ahead on the active train, then the final destination (FD1). */
export const nextStopsOf = ({ activeRun, activeStopIndex, legs, progress, facts }: {
	activeRun: TrainRun | null
	activeStopIndex: number | undefined
	legs: Leg[]
	progress: JourneyProgress
	facts: FinalFacts
}): NextStop[] => {
	if (!activeRun || activeStopIndex === undefined || progress.phase === 'arrived') {
		return []
	}
	const activeLeg = legs[progress.activeLegIndex]
	const alight = activeLeg ? indexOfStopByName(activeRun.stops, activeLeg.to) : -1
	const end = alight >= activeStopIndex ? alight : activeRun.stops.length - 1
	const stops = activeRun.stops.slice(activeStopIndex, end + 1).map(nextStopOf)
	const { finalLeg, finalCancelled } = facts
	if (finalLeg && progress.activeLegIndex < legs.length - 1 && !finalCancelled) {
		stops.push({
			name: finalLeg.to,
			iso: finalLeg.arrival,
			delay: Math.max(0, facts.destinationDelay ?? 0),
			platform: facts.finalPlatform,
		})
	}
	return stops
}

const stopNameAt = (run: TrainRun | null, index: number | null): string | undefined =>
	index === null ? undefined : run?.stops[index]?.name

export const locationLabelOf = (position: TrainPosition | null, run: TrainRun | null, locale: string): string | null => {
	if (!position?.point || position.state !== 'between') {
		return null
	}
	const previousName = stopNameAt(run, position.previousIndex)
	const nextName = stopNameAt(run, position.nextIndex)
	if (!previousName || !nextName) {
		return null
	}
	return locale === 'en' ? `Between ${previousName} and ${nextName}` : `Zwischen ${previousName} und ${nextName}`
}

export type Reservation = { coach: string | null, seats: string | null }

export const reservationLabelOf = (reservation: Reservation | null | undefined, locale: string): string | null => {
	if (!reservation) {
		return null
	}
	const words = locale === 'en' ? { coach: 'Coach', seat: 'Seat' } : { coach: 'Wagen', seat: 'Platz' }
	const parts = [
		reservation.coach ? `${words.coach} ${reservation.coach}` : null,
		reservation.seats ? `${words.seat} ${reservation.seats}` : null,
	]
	return parts.filter(Boolean).join(DOT) || null
}
