// What the journey companion reads off its legs, runs and delays: pure
// derivations, so the screen in JourneyCompanionView.tsx only lays them out.

import type { RunStop, TrainRun } from '../lib/db-vendo.js'
import type { DelayTable } from '../lib/delay-table.js'
import { formatClock } from '../lib/filters.js'
import type { LegDelays } from '../lib/journey-track.js'
import { indexOfStopByName } from '../lib/live-trip.js'
import type { RescueOption } from '../lib/rescue.js'
import { liveArrivalWindow, type LiveArrivalInput, type LiveArrivalModel } from '../lib/score.js'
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

const parseMs = (iso: string | null | undefined): number | null => {
	if (!iso) {
		return null
	}
	const parsed = Date.parse(iso)
	return Number.isFinite(parsed) ? parsed : null
}

/** Observed delay at an earlier stop, preferring a passed departure over a passed arrival. */
const observedStopDelay = (stop: RunStop, nowMs: number): number | null => {
	const depMs = parseMs(stop.departureActual ?? stop.departure)
	if (depMs !== null && depMs <= nowMs && typeof stop.departureDelayMinutes === 'number' && Number.isFinite(stop.departureDelayMinutes)) {
		return stop.departureDelayMinutes
	}
	const arrMs = parseMs(stop.arrivalActual ?? stop.arrival)
	if (arrMs !== null && arrMs <= nowMs && typeof stop.arrivalDelayMinutes === 'number' && Number.isFinite(stop.arrivalDelayMinutes)) {
		return stop.arrivalDelayMinutes
	}
	return null
}

type ObservedStop = { seq: number, name: string, delay: number }

/** The stops before the destination the train has already passed, with their observed delay. */
const passedStopsOf = (run: TrainRun, finalStopIndex: number, nowMs: number) => {
	const observed: ObservedStop[] = []
	let cancelledEarlierStops = 0
	const limit = Math.min(finalStopIndex, run.stops.length)
	for (let i = 0; i < limit; i++) {
		const stop = run.stops[i]
		if (stop.cancelled) {
			cancelledEarlierStops++
			continue
		}
		const delay = observedStopDelay(stop, nowMs)
		if (delay !== null) {
			observed.push({ seq: i + 1, name: stop.name, delay })
		}
	}
	return { observed, cancelledEarlierStops }
}

/** Delay gained over the last three observed stop intervals, or NaN with fewer than two stops. */
const recentDelayDeltaOf = (observed: ObservedStop[]): number => {
	const latest = observed.at(-1)
	return observed.length >= 2 && latest
		? latest.delay - observed[Math.max(0, observed.length - 4)].delay
		: Number.NaN
}

/** Full v1 + v2 feature vector for the live arrival uncertainty model. */
export const liveArrivalFeaturesOf = ({ facts, table, nowMs }: {
	facts: FinalFacts
	table?: DelayTable | null
	nowMs: number
}): LiveArrivalInput | null => {
	const { destinationDelay, finalLeg, finalRun, finalStopIndex, finalCancelled } = facts
	if (destinationDelay === null || finalCancelled || !finalLeg || !finalRun || finalStopIndex < 0) {
		return null
	}
	const firstDeparture = finalRun.stops.find(stop => stop.departure)?.departure
	if (!firstDeparture) {
		return null
	}
	const scheduledArrivalMs = Date.parse(finalLeg.arrival)
	const day = new Date(`${finalLeg.arrival.slice(0, 10)}T12:00:00Z`).getUTCDay()
	const destinationStopIndex = finalStopIndex + 1

	const history = table?.lookup(finalLeg, 'to') ?? null
	const { observed, cancelledEarlierStops } = passedStopsOf(finalRun, finalStopIndex, nowMs)
	const latest = observed.at(-1)
	const latestPassedStopDelay = latest ? latest.delay : Number.NaN
	const dbOptimismGap = latest ? latest.delay - destinationDelay : Number.NaN
	const recentDelayDelta = recentDelayDeltaOf(observed)
	const stopsRemaining = latest
		? Math.max(1, destinationStopIndex - latest.seq)
		: Math.max(1, destinationStopIndex)

	return {
		forecastDelay: destinationDelay,
		minutesUntilScheduledArrival: Math.round((scheduledArrivalMs - nowMs) / 60_000),
		plannedElapsed: Math.round((scheduledArrivalMs - Date.parse(firstDeparture)) / 60_000),
		destinationStopIndex,
		arrivalHour: Number(finalLeg.arrival.slice(11, 13)),
		isWeekend: Number(day === 0 || day === 6),
		isRegional: Number(finalLeg.product === 'REGIONAL' || finalLeg.product === 'SBAHN'),
		histArrivalMedian: history ? history.arrivalMedianMinutes : Number.NaN,
		histArrivalP90: history ? history.arrivalP90Minutes : Number.NaN,
		histArrivalPunctual: history ? history.arrivalPunctualPercent : Number.NaN,
		histCancelled: history ? history.cancelledPercent : Number.NaN,
		latestPassedStopDelay,
		dbOptimismGap,
		recentDelayDelta,
		stopsRemaining,
		cancelledEarlierStops,
	}
}

/**
 * The planning hint below DB's arrival (2026-12, merged Opus 5.6 + Astra 6.3
 * design): one cautious clock, at most one reason a traveller can check on
 * the train, and an optional trend line behind a tap. DB's time stays the
 * hero; alarms, Zugbindung, passenger rights, rescue and sharing never read
 * this.
 */
export type ArrivalPlanHint = {
	/** "Plane lieber mit HH:MM", rounded up to the next five minutes. */
	clock: string
	/** One observed reason, or null when only the clock is worth saying. */
	reason: string | null
	/** The worsening trend behind a tap, only beside a passed-stop reason. */
	trend: string | null
}

/** The live model's window, in minutes before the scheduled arrival. */
const LIVE_MODEL_FROM_MIN = 15
const LIVE_MODEL_UNTIL_MIN = 360
/** The cautious time must stand this far after DB's time to earn a line. */
const PLAN_GAP_MIN = 10
/** A passed stop this much later than DB's destination delay is the reason. */
const OPTIMISM_GAP_MIN = 5
/** This much delay gained over the last three stops opens the trend line. */
const TREND_MIN = 5
/** "Kam bisher meist spaeter an" from this typical delay, DB's punctuality limit. */
const USUALLY_LATE_MIN = 6
/** The historical hint needs this many observations of the train itself. */
const HISTORY_MIN_OBSERVATIONS = 30
/** The historical hint goes quiet once DB itself reports this much delay. */
const DB_REPORTS_LATE_MIN = 5

/** "18:58" -> "19:00": a planning time reads as a round figure, never earlier than the model's. */
export const roundUpToFive = (clock: string): string => {
	const [hours, minutes] = clock.split(':').map(Number)
	const total = Math.ceil((hours * 60 + minutes) / 5) * 5 % 1440
	return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

const usuallyLateReason = (line: string): string => `${line} kam bisher meist sp\u00e4ter an`

/** The train's own past arrivals at the destination; comparable trains never name a line. */
const trainHistoryOf = (finalLeg: Leg, table: DelayTable | null | undefined) => {
	const history = table?.lookup(finalLeg, 'to') ?? null
	return history?.basis === 'train' ? history : null
}

const liveHintOf = ({ facts, finalLeg, table, input, p90, nowMs }: {
	facts: FinalFacts
	finalLeg: Leg
	table: DelayTable | null | undefined
	input: LiveArrivalInput
	p90: number
	nowMs: number
}): ArrivalPlanHint | null => {
	const destinationDelay = input.forecastDelay
	if (p90 - destinationDelay < PLAN_GAP_MIN) {
		return null
	}
	const clock = roundUpToFive(shift(finalLeg.arrival, p90))
	const latest = facts.finalRun ? passedStopsOf(facts.finalRun, facts.finalStopIndex, nowMs).observed.at(-1) : undefined
	if (latest && (input.dbOptimismGap ?? Number.NaN) >= OPTIMISM_GAP_MIN) {
		const trend = input.recentDelayDelta ?? Number.NaN
		return {
			clock,
			reason: `In ${latest.name} schon +${latest.delay} min`,
			trend: trend >= TREND_MIN ? `In den letzten 3 Halten +${trend} min verloren` : null,
		}
	}
	const history = trainHistoryOf(finalLeg, table)
	const usuallyLate = history !== null && history.arrivalMedianMinutes >= USUALLY_LATE_MIN
	return { clock, reason: usuallyLate ? usuallyLateReason(finalLeg.line) : null, trend: null }
}

const historicalHintOf = (facts: FinalFacts, finalLeg: Leg, table: DelayTable | null | undefined): ArrivalPlanHint | null => {
	if (facts.destinationDelay !== null && facts.destinationDelay >= DB_REPORTS_LATE_MIN) {
		return null
	}
	const history = trainHistoryOf(finalLeg, table)
	if (!history || history.observations < HISTORY_MIN_OBSERVATIONS) {
		return null
	}
	if (history.arrivalMedianMinutes < USUALLY_LATE_MIN || history.arrivalP90Minutes < PLAN_GAP_MIN) {
		return null
	}
	return {
		clock: roundUpToFive(shift(finalLeg.arrival, history.arrivalP90Minutes)),
		reason: usuallyLateReason(finalLeg.line),
		trend: null,
	}
}

/**
 * The planning hint for the booked final train, or null for the quiet state.
 *
 * Silent with stale live data, a cancelled destination, an arrived train and
 * under 15 minutes to arrival. Inside the live model's 15-360 minute window
 * the model decides; before it (or without a train run), the train's own past
 * arrivals may, but only while DB itself still reports under +5 min.
 */
export const arrivalPlanHintOf = ({ model, facts, table, nowMs, staleLive }: {
	model: LiveArrivalModel | null | undefined
	facts: FinalFacts
	table?: DelayTable | null
	nowMs: number
	staleLive: boolean
}): ArrivalPlanHint | null => {
	const { finalLeg } = facts
	if (!finalLeg || staleLive || facts.finalCancelled) {
		return null
	}
	const minutesUntil = Math.round((Date.parse(finalLeg.arrival) - nowMs) / 60_000)
	const arrived = facts.finalArrival !== null && Date.parse(facts.finalArrival) <= nowMs
	if (arrived || !Number.isFinite(minutesUntil) || minutesUntil < LIVE_MODEL_FROM_MIN) {
		return null
	}
	const input = model ? liveArrivalFeaturesOf({ facts, table, nowMs }) : null
	if (model && input && minutesUntil <= LIVE_MODEL_UNTIL_MIN) {
		const window = liveArrivalWindow(model, input)
		return window ? liveHintOf({ facts, finalLeg, table, input, p90: window.p90DelayMinutes, nowMs }) : null
	}
	return historicalHintOf(facts, finalLeg, table)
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
