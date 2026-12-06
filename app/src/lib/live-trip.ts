// Live-trip status: given a train's run and the passenger's board/alight stops,
// work out where the train is now, when it reaches their stop, and how late it
// is. Pure and UI-only (it uses Date via a passed-in `nowMs`), so the live
// companion card renders from a single tested function instead of scattering
// off-by-one time maths across JSX.
//
// A stop carries a planned time and, once the train is running, a prognosed
// ("actual") one. The prognosed time is the truth when present - it already
// folds in the delay - so every comparison reads actual-or-planned.

import type { RunStop } from './db-vendo.js'

/** A stop's stable identity across polls: DB's eva number, else its name. */
export const stopKey = (stop: RunStop): string => stop.evaNr ?? stop.name

const ms = (iso: string | null): number | null => (iso ? Date.parse(iso) : null)

/** When the train is prognosed to ARRIVE at a stop (actual wins over planned). */
export const arrivalMs = (stop: RunStop): number | null => ms(stop.arrivalActual ?? stop.arrival)

/** When it is prognosed to DEPART a stop (actual wins). Null at the final stop. */
export const departureMs = (stop: RunStop): number | null => ms(stop.departureActual ?? stop.departure)

/**
 * The first stop the train has not yet left - the one the passenger is heading
 * toward. A stop is "left" once its departure is in the past; the final stop has
 * no departure, so it is the next stop right up until the train arrives there.
 */
export const nextStopIndex = (stops: RunStop[], nowMs: number): number => {
	for (let i = 0; i < stops.length; i++) {
		const dep = departureMs(stops[i])
		if (dep === null || dep > nowMs) {
			return i
		}
	}
	return Math.max(0, stops.length - 1)
}

/** Index of the stop with this key, or `fallback` when it is not on the run. */
export const indexOfStop = (stops: RunStop[], key: string | null, fallback: number): number => {
	if (key === null) {
		return fallback
	}
	const found = stops.findIndex(stop => stopKey(stop) === key)
	return found >= 0 ? found : fallback
}

/**
 * Index of the stop whose name matches, or -1. The board station and the run
 * come from the same DB data, so an exact case/space-insensitive match holds;
 * this is the fallback when the eva numbers are formatted differently.
 */
export const indexOfStopByName = (stops: RunStop[], name: string | null): number => {
	if (!name) {
		return -1
	}
	const target = name.trim().toLowerCase()
	return stops.findIndex(stop => stop.name.trim().toLowerCase() === target)
}

/**
 * When an arrival alarm should fire: `leadMinutes` before the prognosed arrival,
 * as an epoch-ms instant. Null when there is no arrival time or that moment has
 * already passed - a past alarm would fire at once, which is worse than none.
 */
export const arrivalAlarmAt = (destArrivalIso: string | null, leadMinutes: number, nowMs: number): number | null => {
	if (!destArrivalIso) {
		return null
	}
	const at = Date.parse(destArrivalIso) - leadMinutes * 60_000
	return at > nowMs ? at : null
}

/**
 * Delay (minutes at the destination) from which a Sparpreis loses its Zugbindung
 * and the traveller may take any train on the route. DB's own rule, verified
 * against bahn.de 2026-08-12: "ab 20 Minuten Verspaetung am Ziel".
 */
export const ZUGBINDUNG_LIFT_MIN = 20

/** Whether a delay of `destDelayMinutes` at the destination lifts the Zugbindung. */
export const isZugbindungLifted = (destDelayMinutes: number | null): boolean =>
	destDelayMinutes !== null && destDelayMinutes >= ZUGBINDUNG_LIFT_MIN

export type TripPhase = 'before' | 'running' | 'arrived'

export interface LiveStatus {
	/** Before the train leaves the board stop, en route, or past the alight stop. */
	phase: TripPhase
	/** The stop the train is heading toward now. */
	nextStopIndex: number
	/** Planned arrival at the passenger's alight stop, ISO. */
	destArrivalPlanned: string | null
	/** Prognosed arrival there, ISO, when the train is running. */
	destArrivalActual: string | null
	/** Minutes late at the alight stop (negative = early), or null if unknown. */
	destDelay: number | null
	/** Whole minutes from now until arrival at the alight stop, or null. */
	minutesToDest: number | null
	/** Stops still to come, the next one through the alight stop inclusive. */
	stopsToDest: number
	/** The delay the train is currently carrying, for the headline chip. */
	currentDelay: number | null
}

const tripPhase = (destArr: number | null, boardDep: number | null, nowMs: number): TripPhase => {
	if (destArr !== null && destArr <= nowMs) {
		return 'arrived'
	}
	if (boardDep !== null && nowMs < boardDep) {
		return 'before'
	}
	return 'running'
}

/** Arrival delay from the stop's planned/actual arrival pair, else its general delay. */
const arrivalPairDelay = (stop: RunStop): number | null => {
	const plannedArrMs = ms(stop.arrival)
	const actualArrMs = ms(stop.arrivalActual)
	if (plannedArrMs === null || actualArrMs === null) {
		return stop.delayMinutes
	}
	return Math.round((actualArrMs - plannedArrMs) / 60_000)
}

/** The alight stop's reported arrival delay; an absent field falls back to the arrival pair. */
const alightArrivalDelay = (stop: RunStop): number | null => {
	if (stop.arrivalDelayMinutes === undefined) {
		return arrivalPairDelay(stop)
	}
	return stop.arrivalDelayMinutes
}

/**
 * Live status for one passenger on one train. `boardIndex`/`destIndex` are the
 * boarding and alighting stops; the dest defaults to the run's final stop and
 * the board to its first when the caller cannot pin them.
 */
export const computeLiveStatus = (
	stops: RunStop[],
	boardIndex: number,
	destIndex: number,
	nowMs: number,
): LiveStatus | null => {
	if (stops.length === 0) {
		return null
	}
	const last = stops.length - 1
	const board = Math.min(Math.max(boardIndex, 0), last)
	const dest = Math.min(Math.max(destIndex, 0), last)

	const next = nextStopIndex(stops, nowMs)
	const destStop = stops[dest]
	const destArr = arrivalMs(destStop)
	const boardDep = departureMs(stops[board]) ?? arrivalMs(stops[board])

	const phase = tripPhase(destArr, boardDep, nowMs)

	const minutesToDest = destArr === null ? null : Math.round((destArr - nowMs) / 60_000)
	// The next stop through the destination, counted inclusively: when the next
	// stop IS the destination this is 1 ("noch 1 Halt"), never 0.
	const stopsToDest = Math.max(0, dest - next + 1)
	const currentDelay = stops[next]?.delayMinutes ?? destStop.delayMinutes ?? null
	// The alight stop's ARRIVAL delay specifically - what the traveller getting off
	// there cares about, and what DB's Zugbindung rule keys on. `delayMinutes`
	// prefers the departure event, which at an intermediate alight stop is a
	// different number; deriving it straight from the arrival pair keeps the
	// Ankunft chip and the Zugbindung banner honest.
	const destDelay = alightArrivalDelay(destStop)

	return {
		phase,
		nextStopIndex: next,
		destArrivalPlanned: destStop.arrival,
		destArrivalActual: destStop.arrivalActual,
		destDelay,
		minutesToDest,
		stopsToDest,
		currentDelay,
	}
}
