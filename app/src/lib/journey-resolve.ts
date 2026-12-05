// Resolves a connection's train legs to their live delays, by matching each leg
// against the Vendo departure board at its origin and reading the delay at the
// boarding and alighting stops off the resolved run. Best-effort: a leg that is
// not on the board yet (departing more than the board's window away) stays
// undelayed, so a whole future journey shows its planned times and only the
// near-term legs gain live data - which is correct, a train's delay is unknown
// hours before it runs.

import type { TrainRun, VendoApi } from './db-vendo.js'
import type { DbApi } from './db-api.js'
import { berlinWallClock } from './shop-link.js'
import type { FareOptions, Leg, Station } from './types.js'
import { indexOfStopByName } from './live-trip.js'
import type { LegDelays } from './journey-track.js'
import { journeyRunReference, rememberJourneyRunReference } from './journey-run-reference.js'

/** How far from the leg's planned departure a board row may be to still match. */
const MATCH_WINDOW_MS = 30 * 60_000
/** A leg departing further than this ahead is not on the board yet - skip it. */
const BOARD_HORIZON_MS = 90 * 60_000

/** "ICE 148" and "ICE148" are the same train; compare without spacing. */
const normLine = (line: string): string => line.toLowerCase().replace(/\s+/g, '')
/** The trailing run of digits - a train's number - or '' when there is none. */
const numberPart = (line: string): string => line.match(/\d+$/)?.[0] ?? ''
/** Everything before that number, e.g. 'ice' in 'ice148'. */
const brandPart = (line: string): string => line.replace(/\d+$/, '')
const linesMatch = (a: string, b: string): boolean => {
	const x = normLine(a)
	const y = normLine(b)
	if (x === y) return true
	// A bare 'endsWith' was too loose: 'rs1'.endsWith('s1') is true, so an RS
	// matched an S-Bahn and the leg took another train's delays. The number has
	// to be the SAME number, and the brand either absent on one side (the board
	// row is just '148') or identical.
	const number = numberPart(x)
	if (!number || number !== numberPart(y)) return false
	const brandX = brandPart(x)
	const brandY = brandPart(y)
	return brandX === '' || brandY === '' || brandX === brandY
}

/**
 * Realtime for a leg the departure board cannot reach.
 *
 * ⛔ Measured 2026-09-01 against the live API: `bahnhofstafel/abfahrt` IGNORES
 * the requested time and always answers with roughly one hour from NOW - asking
 * for 12:21 and for 10:05 returns the identical 09:55-11:02 window, and asking
 * for tomorrow 14:00 returns tomorrow 10:02-11:02. Four alternative field names
 * (`zeit`, `anfrageZeitpunkt`, `abgangsDatum`, `uhrzeit`) change nothing, so it
 * is the endpoint and not our request shape. A train departing later today is
 * therefore never on the board.
 *
 * The connection search does carry realtime that far out (verified the same
 * day: a train four hours out came back with `arrivalRealtime`), so it answers
 * the one question that matters before boarding - when do I arrive, and is that
 * still true. It returns no stop list, so the next stop, platforms along the
 * run and the carriage order stay absent until the board can reach the train.
 */
const stationCache = new Map<string, Station>()

const stationFor = async (api: DbApi, name: string, extId: string | null): Promise<Station | null> => {
	const key = `${name}|${extId ?? ''}`
	const cached = stationCache.get(key)
	if (cached) return cached
	const found = await api.locations(name, { limit: extId ? 10 : 1 })
	const station = (extId ? found.find(one => one.extId === extId) : undefined) ?? found[0]
	if (!station) return null
	stationCache.set(key, station)
	return station
}

const resolveLegViaSearch = async (
	api: DbApi,
	options: FareOptions,
	leg: Leg,
): Promise<LegDelays | null> => {
	if (!leg.fromExtId) return null
	try {
		const [from, to] = await Promise.all([
			stationFor(api, leg.from, leg.fromExtId),
			stationFor(api, leg.to, leg.toExtId),
		])
		if (!from || !to) return null
		// ⛔ Wall clock, not the stored zoned time: `journeysAt` reads the string
		// as Berlin local, so a trailing "+02:00" shifts the search by two hours
		// and the train is never in the answer.
		const found = await api.journeysAt(from.id, to.id, berlinWallClock(leg.departure), options)
		const legDep = new Date(leg.departure).getTime()
		const match = found
			.filter(one => one.legs.length > 0 && linesMatch(one.legs[0].line, leg.line))
			.map(one => ({ one, gap: Math.abs(new Date(one.departure).getTime() - legDep) }))
			.filter(({ gap }) => gap <= MATCH_WINDOW_MS)
			.sort((a, b) => a.gap - b.gap)[0]?.one
		if (!match) return null
		const departureDelay = match.departureRealtime?.delayMinutes
		const arrivalDelay = match.arrivalRealtime?.delayMinutes
		return {
			...(departureDelay !== undefined ? { departureDelayMin: departureDelay } : {}),
			...(arrivalDelay !== undefined ? { arrivalDelayMin: arrivalDelay } : {}),
		}
	} catch {
		// One unreachable search must not break the whole companion.
		return null
	}
}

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

const resolveLegLive = async (
	vendoApi: VendoApi,
	leg: Leg,
	nowMs = Date.now(),
	force = false,
	search?: JourneyLiveSearch | undefined,
): Promise<ResolvedLegLive | null> => {
	if (!leg.fromExtId) return null
	if (!force && new Date(leg.departure).getTime() - nowMs > BOARD_HORIZON_MS) {
		// Out of the board's reach; the search still knows the arrival.
		if (!search) return null
		const delays = await resolveLegViaSearch(search.api, search.options, leg)
		return delays === null ? null : { run: null, delays, hasCoachSequence: false }
	}
	const cached = journeyRunReference(leg, nowMs)
	let run: TrainRun | null = null
	let hasCoachSequence = cached?.hasCoachSequence ?? false
	if (cached) {
		try { run = await vendoApi.trainRun(cached.id) } catch { return null }
		if (!run) return null
	}
	if (!run) {
		let board
		// A traveller opening the companion mid-ride needs the destination board,
		// not a departure that has already fallen out of the origin's window.
		const arrivalBoard = leg.toExtId !== null && Date.parse(leg.departure) < nowMs - MATCH_WINDOW_MS
		try {
			// Asked for the LEG's departure, not for now: the board returns a window
			// around the time it is given, so a leg an hour out was regularly absent
			// from a board fetched for the current minute and stayed undelayed.
			board = arrivalBoard
				? await vendoApi.arrivals(leg.toExtId!, new Date(leg.arrival))
				: await vendoApi.departures(leg.fromExtId, new Date(leg.departure))
		} catch {
			return null
		}
		const legDep = Date.parse(arrivalBoard ? leg.arrival : leg.departure)
		const match = board
			.filter(row => row.zuglaufId && linesMatch(row.line, leg.line))
			.map(row => ({ row, gap: Math.abs(new Date(row.time).getTime() - legDep) }))
			.filter(({ gap }) => gap <= MATCH_WINDOW_MS)
			.sort((a, b) => a.gap - b.gap)[0]?.row
		if (!match?.zuglaufId) return null

		try {
			run = await vendoApi.trainRun(match.zuglaufId)
		} catch {
			return null
		}
		if (!run) return null
		if (!run.stops.length || run.line && !linesMatch(run.line, leg.line)) return null
		rememberJourneyRunReference(leg, match.zuglaufId!, match.hasCoachSequence === true, nowMs)
		hasCoachSequence = match.hasCoachSequence === true
	}

	if (!run.stops.length || run.line && !linesMatch(run.line, leg.line)) return null
	const fromIndex = indexOfStopByName(run.stops, leg.from)
	const toIndex = indexOfStopByName(run.stops, leg.to)
	const departureStop = fromIndex >= 0 ? run.stops[fromIndex] : null
	const arrivalStop = toIndex >= 0 ? run.stops[toIndex] : null
	const departureDelay = departureStop?.departureDelayMinutes !== undefined
		? departureStop.departureDelayMinutes : departureStop?.delayMinutes ?? null
	const arrivalDelay = arrivalStop?.arrivalDelayMinutes !== undefined
		? arrivalStop.arrivalDelayMinutes : arrivalStop?.delayMinutes ?? null
	return {
		run,
		delays: {
			...(departureDelay !== null && departureDelay !== undefined
				? { departureDelayMin: departureDelay }
				: {}),
			...(arrivalDelay !== null && arrivalDelay !== undefined
				? { arrivalDelayMin: arrivalDelay }
				: {}),
		},
		hasCoachSequence,
	}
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
	search?: JourneyLiveSearch | undefined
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
