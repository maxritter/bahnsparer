// Resolves a connection's train legs to their live delays, by matching each leg
// against the Vendo departure board at its origin and reading the delay at the
// boarding and alighting stops off the resolved run. Best-effort: a leg that is
// not on the board yet (departing more than the board's window away) stays
// undelayed, so a whole future journey shows its planned times and only the
// near-term legs gain live data - which is correct, a train's delay is unknown
// hours before it runs.

import type { BoardRow, TrainRun, VendoApi } from './db-vendo.js'
import type { DbApi } from './db-api.js'
import type { FareOptions, Leg } from './types.js'
import { indexOfStopByName } from './live-trip.js'
import type { LegDelays } from './journey-track.js'
import { journeyRunReference, rememberJourneyRunReference } from './journey-run-reference.js'
import { MATCH_WINDOW_MS, closestWithinWindow, linesMatch } from './journey-resolve-match.js'
import { resolveLegViaSearch } from './journey-resolve-search.js'

/** A leg departing further than this ahead is not on the board yet - skip it. */
const BOARD_HORIZON_MS = 90 * 60_000

/**
 * The live delays for one train leg, or null when it cannot be resolved (no eva
 * for the origin, departing too far ahead to be on the board, not matched, or no
 * run). The horizon gate keeps a far-future leg from spending a board request
 * every poll while resolving nothing.
 */
interface ResolvedLegLive {
	/** Null when the delays came from the connection search rather than a run. */
	run: TrainRun | null
	delays: LegDelays
	/** Whether the matched board row says a carriage order exists. */
	hasCoachSequence: boolean
}

type LocatedRun = Pick<ResolvedLegLive, 'hasCoachSequence'> & { run: TrainRun }

/** Out of the board's reach; the search still knows the arrival. */
const resolveBeyondBoard = async (leg: Leg, search: JourneyLiveSearch | undefined): Promise<ResolvedLegLive | null> => {
	if (!search) {
		return null
	}
	const delays = await resolveLegViaSearch(search.api, search.options, leg)
	return delays === null ? null : { run: null, delays, hasCoachSequence: false }
}

const fetchRun = async (vendoApi: VendoApi, zuglaufId: string): Promise<TrainRun | null> => {
	try {
		return await vendoApi.trainRun(zuglaufId)
	} catch {
		return null
	}
}

const runMatchesLeg = (run: TrainRun, leg: Leg): boolean =>
	run.stops.length > 0 && (!run.line || linesMatch(run.line, leg.line))

/**
 * A traveller opening the companion mid-ride needs the destination board,
 * not a departure that has already fallen out of the origin's window.
 */
const arrivalBoardStation = (leg: Leg, nowMs: number): string | null =>
	Date.parse(leg.departure) < nowMs - MATCH_WINDOW_MS ? leg.toExtId : null

const readBoard = async (
	vendoApi: VendoApi, leg: Leg, fromExtId: string, nowMs: number,
): Promise<{ rows: BoardRow[], at: number } | null> => {
	const arrivalExtId = arrivalBoardStation(leg, nowMs)
	try {
		// Asked for the LEG's departure, not for now: the board returns a window
		// around the time it is given, so a leg an hour out was regularly absent
		// from a board fetched for the current minute and stayed undelayed.
		if (arrivalExtId !== null) {
			return { rows: await vendoApi.arrivals(arrivalExtId, new Date(leg.arrival)), at: Date.parse(leg.arrival) }
		}
		return { rows: await vendoApi.departures(fromExtId, new Date(leg.departure)), at: Date.parse(leg.departure) }
	} catch {
		return null
	}
}

const runFromBoard = async (
	vendoApi: VendoApi, leg: Leg, fromExtId: string, nowMs: number,
): Promise<LocatedRun | null> => {
	const board = await readBoard(vendoApi, leg, fromExtId, nowMs)
	if (!board) {
		return null
	}
	const sameTrain = board.rows.filter(row => row.zuglaufId && linesMatch(row.line, leg.line))
	const match = closestWithinWindow(sameTrain, row => row.time, board.at)
	const zuglaufId = match?.zuglaufId
	if (!match || !zuglaufId) {
		return null
	}
	const run = await fetchRun(vendoApi, zuglaufId)
	if (!run || !runMatchesLeg(run, leg)) {
		return null
	}
	const hasCoachSequence = match.hasCoachSequence === true
	rememberJourneyRunReference(leg, zuglaufId, hasCoachSequence, nowMs)
	return { run, hasCoachSequence }
}

/** The run this leg rides on: a remembered reference first, otherwise the board. */
const locateRun = async (
	vendoApi: VendoApi, leg: Leg, fromExtId: string, nowMs: number,
): Promise<LocatedRun | null> => {
	const cached = journeyRunReference(leg, nowMs)
	if (!cached) {
		return runFromBoard(vendoApi, leg, fromExtId, nowMs)
	}
	const run = await fetchRun(vendoApi, cached.id)
	return run ? { run, hasCoachSequence: cached.hasCoachSequence ?? false } : null
}

/** The stop-specific delay when DB names one, otherwise the stop's general delay. */
const stopDelay = (specific: number | null | undefined, general: number | null | undefined): number | null => {
	if (specific !== undefined) {
		return specific
	}
	return general ?? null
}

const runDelays = (run: TrainRun, leg: Leg): LegDelays => {
	const fromIndex = indexOfStopByName(run.stops, leg.from)
	const toIndex = indexOfStopByName(run.stops, leg.to)
	const departureStop = fromIndex >= 0 ? run.stops[fromIndex] : null
	const arrivalStop = toIndex >= 0 ? run.stops[toIndex] : null
	const departureDelay = stopDelay(departureStop?.departureDelayMinutes, departureStop?.delayMinutes)
	const arrivalDelay = stopDelay(arrivalStop?.arrivalDelayMinutes, arrivalStop?.delayMinutes)
	const delays: LegDelays = {}
	if (departureDelay !== null) {
		delays.departureDelayMin = departureDelay
	}
	if (arrivalDelay !== null) {
		delays.arrivalDelayMin = arrivalDelay
	}
	return delays
}

const resolveLegLive = async (
	vendoApi: VendoApi,
	leg: Leg,
	nowMs = Date.now(),
	force = false,
	search?: JourneyLiveSearch,
): Promise<ResolvedLegLive | null> => {
	if (!leg.fromExtId) {
		return null
	}
	if (!force && new Date(leg.departure).getTime() - nowMs > BOARD_HORIZON_MS) {
		return resolveBeyondBoard(leg, search)
	}
	const located = await locateRun(vendoApi, leg, leg.fromExtId, nowMs)
	if (!located || !runMatchesLeg(located.run, leg)) {
		return null
	}
	return { run: located.run, delays: runDelays(located.run, leg), hasCoachSequence: located.hasCoachSequence }
}

export const resolveLegDelays = async (vendoApi: VendoApi, leg: Leg, nowMs = Date.now()): Promise<LegDelays | null> =>
	(await resolveLegLive(vendoApi, leg, nowMs))?.delays ?? null

export interface JourneyLiveData {
	delays: LegDelays[]
	runs: Array<TrainRun | null>
	/**
	 * Per leg: does DB have a carriage order for it?
	 *
	 * False for an unresolved leg too, which is the honest default - without a
	 * board row we do not know, and guessing yes spends a request on the third
	 * host for nothing.
	 */
	hasCoachSequence: boolean[]
}

/** The fare API and traveller options a search fallback needs. */
export interface JourneyLiveSearch {
	api: DbApi
	options: FareOptions
}

export interface JourneyLiveOptions {
	/** Explicit traveller action may query the booked departure outside the polling horizon. */
	force?: boolean
	nowMs?: number
	/** Realtime source for legs the departure board cannot reach yet. */
	search?: JourneyLiveSearch
}

/** Resolves the live run and delays once, so the companion can reuse both. */
export const resolveJourneyLive = async (
	vendoApi: VendoApi,
	legs: Leg[],
	options: JourneyLiveOptions = {},
): Promise<JourneyLiveData> => {
	const resolved = await Promise.all(legs.map(leg =>
		resolveLegLive(vendoApi, leg, options.nowMs ?? Date.now(), options.force === true, options.search)))
	return {
		delays: resolved.map(one => one?.delays ?? {}),
		runs: resolved.map(one => one?.run ?? null),
		hasCoachSequence: resolved.map(one => one?.hasCoachSequence === true),
	}
}

/** Resolves every leg's delays in parallel; unresolved legs come back as `{}`. */
export const resolveJourneyDelays = async (vendoApi: VendoApi, legs: Leg[]): Promise<LegDelays[]> =>
	(await resolveJourneyLive(vendoApi, legs)).delays
