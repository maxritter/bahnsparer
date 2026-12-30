// The journey companion's live state: the shipped score data, the poll loop,
// the carriage order and the map preload. The screen in
// JourneyCompanionView.tsx reads these; the derivations live in
// JourneyCompanionModel.ts.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { DbApi } from '../lib/db-api.js'
import type { RunStop, TrainRun, VendoApi } from '../lib/db-vendo.js'
import { loadDelayTable, type DelayTable } from '../lib/delay-table.js'
import { resolveJourneyLive } from '../lib/journey-resolve.js'
import type { LegDelays } from '../lib/journey-track.js'
import { indexOfStopByName } from '../lib/live-trip.js'
import { loadLiveArrivalModel, loadScoreModel, type LiveArrivalModel, type ScoreModel } from '../lib/score.js'
import type { FareOptions, Leg } from '../lib/types.js'
import type { CoachSequence, WagenreihungApi } from '../lib/wagenreihung.js'
import { preloadJourneyTrainMap } from './JourneyTrainMapView.js'

const POLL_MS = 30_000
/**
 * Far from departure the answer changes slowly and comes from a search rather
 * than the board, so it is not worth a request every 30 s.
 */
const FAR_POLL_MS = 5 * 60_000

export type ScoreSource = {
	table: DelayTable
	model: ScoreModel
	liveArrivalModel: LiveArrivalModel | null
}

/**
 * The shipped delay table and fitted weights, for the per-change probability.
 * Both loaders are memoised singletons the search list already awaits, so
 * this is the same promise rather than a second roughly 0.5 MB fetch.
 */
export const useScoreSource = (): ScoreSource | null => {
	const [source, setSource] = useState<ScoreSource | null>(null)
	useEffect(() => {
		let cancelled = false
		void Promise.all([loadDelayTable(), loadScoreModel(), loadLiveArrivalModel().catch(() => null)])
			.then(([table, model, liveArrivalModel]) => {
				if (!cancelled) {
					setSource({ table, model, liveArrivalModel })
				}
			})
			.catch(() => {
				/* No record means the tier reads the window alone. */
			})
		return () => {
			cancelled = true
		}
	}, [])
	return source
}

/**
 * DB answered if it sent a delay figure OR a run - the run alone already
 * fills the next stop, its platform and the progress strip. Stamping only
 * on a delay let the footer claim "keine Live-Daten" under live stop times.
 */
const liveAnswered = (resolved: { delays: LegDelays[], runs: Array<TrainRun | null> }): boolean =>
	resolved.delays.some(d => d.arrivalDelayMin !== undefined || d.departureDelayMin !== undefined)
	|| resolved.runs.some(one => one !== null)

/** Polls every `every` ms while the page is visible, once more on its return. */
const pollWhileVisible = (refresh: () => Promise<void>, every: number): (() => void) => {
	let timer: ReturnType<typeof setInterval> | null = null
	const start = () => {
		timer ??= setInterval(() => void refresh(), every)
	}
	const stop = () => {
		if (timer !== null) {
			clearInterval(timer)
			timer = null
		}
	}
	const onVisibility = () => {
		if (document.visibilityState === 'visible') {
			void refresh()
			start()
		} else {
			stop()
		}
	}
	start()
	document.addEventListener('visibilitychange', onVisibility)
	return () => {
		stop()
		document.removeEventListener('visibilitychange', onVisibility)
	}
}

type LiveState = {
	delays: LegDelays[]
	runs: Array<TrainRun | null>
	runReceivedAt: Array<number | null>
	/** Per leg, from the board row: does DB have a carriage order at all? */
	hasSequence: boolean[]
	updatedAt: string | null
	refreshed: boolean
	liveAnswered: boolean
}

const NO_LIVE: LiveState = {
	delays: [],
	runs: [],
	runReceivedAt: [],
	hasSequence: [],
	updatedAt: null,
	refreshed: false,
	liveAnswered: false,
}

type Resolved = Awaited<ReturnType<typeof resolveJourneyLive>>

/** The live state after one answer; without a figure or a run it keeps the last one. */
const nextLiveState = (previous: LiveState, resolved: Resolved, nowMs: number): LiveState => {
	if (!liveAnswered(resolved)) {
		return { ...previous, refreshed: true, liveAnswered: false }
	}
	return {
		delays: resolved.delays,
		runs: resolved.runs,
		runReceivedAt: resolved.runs.map((run, index) => run ? nowMs : previous.runReceivedAt[index] ?? null),
		hasSequence: resolved.hasCoachSequence,
		updatedAt: new Date(nowMs).toTimeString().slice(0, 5),
		refreshed: true,
		liveAnswered: true,
	}
}

export type JourneyLive = LiveState & {
	/** The last run each leg had, so a poll without one keeps the map and stops. */
	lastRuns: { current: Array<TrainRun | null> }
	/** Forgets everything resolved for the previous legs. */
	reset: () => void
}

/**
 * Boarding-stop EVA numbers learned from resolved Vendo runs, keyed by leg.
 * Lets `useCoachSequence` prefer the deep-level EVA (e.g. Berlin Hbf tief
 * 8098160 over main-mast 8011160) even when the caller passes only `boardingLeg`.
 */
const resolvedBoardingEvas = new Map<string, string>()

const legEvaKey = (leg: Leg): string =>
	`${leg.fromExtId ?? ''}|${leg.number ?? ''}|${leg.departure}`

const boardingStopOf = (run: TrainRun | null | undefined, leg: Leg): RunStop | null => {
	if (!run || run.stops.length === 0) {
		return null
	}
	if (leg.fromExtId) {
		const exactEva = run.stops.find(stop => stop.evaNr === leg.fromExtId)
		if (exactEva) {
			return exactEva
		}
		const byMainMast = run.stops.find(stop => stop.mainMastEvaNr === leg.fromExtId)
		if (byMainMast) {
			return byMainMast
		}
	}
	const byName = indexOfStopByName(run.stops, leg.from)
	if (byName >= 0) {
		return run.stops[byName] ?? null
	}
	const depMinute = leg.departure.slice(0, 16)
	return run.stops.find(stop => stop.departure?.slice(0, 16) === depMinute) ?? null
}

/**
 * Station EVA numbers to query for a boarding leg's carriage order, preferring
 * the matched run stop's `evaNr` (e.g. Berlin Hbf tief 8098160) and falling
 * back to `leg.fromExtId` (8011160).
 */
export const boardingEvaNumbers = (leg: Leg, activeRun?: TrainRun | null): string[] => {
	const stopEva = boardingStopOf(activeRun, leg)?.evaNr ?? resolvedBoardingEvas.get(legEvaKey(leg)) ?? null
	const candidates = [stopEva, leg.fromExtId].filter((value): value is string => Boolean(value))
	return [...new Set(candidates)]
}

const rememberBoardingEvas = (legs: Leg[], runs: Array<TrainRun | null>): void => {
	for (let index = 0; index < legs.length; index++) {
		const leg = legs[index]
		const stopEva = boardingStopOf(runs[index], leg)?.evaNr
		if (leg && stopEva) {
			if (resolvedBoardingEvas.size >= 64) {
				const oldest = resolvedBoardingEvas.keys().next().value
				if (oldest !== undefined) {
					resolvedBoardingEvas.delete(oldest)
				}
			}
			resolvedBoardingEvas.set(legEvaKey(leg), stopEva)
		}
	}
}

/** Live delays and runs for `legs`, polled while the trip is within reach. */
export const useJourneyLive = ({ vendoApi, legs, api, options, nearTerm, liveTerm }: {
	vendoApi: VendoApi
	legs: Leg[]
	api: DbApi
	options: FareOptions
	nearTerm: boolean
	liveTerm: boolean
}): JourneyLive => {
	const [state, setState] = useState<LiveState>(NO_LIVE)
	const lastRuns = useRef<Array<TrainRun | null>>([])
	const currentLegsRef = useRef(legs)
	currentLegsRef.current = legs
	const cancelledRef = useRef(false)
	const liveRequestRef = useRef(0)

	const reset = (): void => {
		setState(NO_LIVE)
		lastRuns.current = []
	}

	const refresh = useCallback(async () => {
		const request = ++liveRequestRef.current
		const resolved = await resolveJourneyLive(vendoApi, legs, { search: { api, options } })
		const superseded = currentLegsRef.current !== legs || request !== liveRequestRef.current
		if (cancelledRef.current || superseded) {
			return
		}
		if (liveAnswered(resolved)) {
			lastRuns.current = resolved.runs.map((run, index) => run ?? lastRuns.current[index] ?? null)
			rememberBoardingEvas(legs, lastRuns.current)
		}
		setState(previous => nextLiveState(previous, resolved, Date.now()))
	}, [vendoApi, legs, api, options])

	useEffect(() => {
		cancelledRef.current = false
		if (!liveTerm) {
			return () => {
				cancelledRef.current = true
			}
		}
		void refresh()
		const stopPolling = pollWhileVisible(refresh, nearTerm ? POLL_MS : FAR_POLL_MS)
		return () => {
			cancelledRef.current = true
			stopPolling()
		}
	}, [nearTerm, liveTerm, refresh])

	return { ...state, lastRuns, reset }
}

/**
 * The carriage order for the train the traveller is about to board.
 *
 * Two gates, and both are load-bearing. The PHASE limits it to someone
 * actually waiting or riding; arrived, the question does not arise.
 * `nearTerm` is the other half: a trip booked for next month is also in
 * phase `before`, so the phase alone let every open of this screen spend a
 * request that could only 404, DB publishing a carriage order only close to
 * the travel day. The budget in `bahnsparer-db-api.md` is not suspended
 * because a phase happens to match.
 *
 * The THIRD gate is the board's own answer: `hasCoachSequence` comes from the
 * `wagenreihung` flag on the matched departure row, so a train DB has no
 * sequence for costs nothing at all. It starts false and the request waits
 * for the first live resolve rather than racing it - one poll's delay against
 * a guaranteed-404 request on a third host.
 */
export const useCoachSequence = (
	wagenreihungApi: WagenreihungApi | undefined,
	boardingHasSequence: boolean,
	boardingLeg: Leg | null,
	activeRun?: TrainRun | null,
): CoachSequence | null => {
	const [sequence, setSequence] = useState<CoachSequence | null>(null)
	const evaNumbers = boardingLeg ? boardingEvaNumbers(boardingLeg, activeRun) : []
	const primaryEva = evaNumbers[0] ?? null
	const fallbackKey = evaNumbers.slice(1).join(',')
	useEffect(() => {
		setSequence(null)
		if (!boardingHasSequence) {
			return
		}
		if (!wagenreihungApi || !primaryEva || !boardingLeg?.number) {
			return
		}
		const fallbackEvaNumbers = fallbackKey ? fallbackKey.split(',') : undefined
		let cancelled = false
		void wagenreihungApi
			.sequence({
				category: boardingLeg.category ?? boardingLeg.product,
				number: boardingLeg.number,
				evaNumber: primaryEva,
				fallbackEvaNumbers,
				departure: boardingLeg.departure,
			})
			.then(found => {
				if (!cancelled) {
					setSequence(found)
				}
			})
			.catch(() => {
				/* No carriage order is the ordinary case, not an error. */
			})
		return () => {
			cancelled = true
		}
	}, [wagenreihungApi, boardingHasSequence, primaryEva, fallbackKey, boardingLeg?.number, boardingLeg?.departure])
	return sequence
}

/** Prepares the train map's local assets once a run is known, when the device is idle. */
export const useTrainMapPreload = (activeRun: TrainRun | null): void => {
	const mapPrepared = useRef(false)
	useEffect(() => {
		if (!activeRun || mapPrepared.current) {
			return
		}
		const prepare = () => {
			mapPrepared.current = true
			void preloadJourneyTrainMap().catch(() => {
				mapPrepared.current = false
			})
		}
		// Local assets only. No map-host request or WebGL context until opening.
		if ('requestIdleCallback' in globalThis) {
			const idle = globalThis.requestIdleCallback(prepare, { timeout: 1200 })
			return () => globalThis.cancelIdleCallback(idle)
		}
		const timer = setTimeout(prepare, 300)
		return () => clearTimeout(timer)
	}, [activeRun])
}
