// Live journey companion: the whole chosen multi-leg trip on one screen, with
// the transfer windows between trains and how at risk each one is. It shows the
// planned journey always, and - when the trip is near-term enough for its trains
// to be on the departure board - enhances each leg with live delays, so a
// tightening transfer turns amber before it is missed. The maths is in
// journey-track.ts / journey-resolve.ts; this is the screen and the poll loop.
//
// The screen follows the Ankunfts-Kachel principle (2026-08 design): the
// destination time is the largest number on it, everything else hangs below.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { todayInBerlin } from '../lib/calendar.js'
import type { VendoApi } from '../lib/db-vendo.js'
import type { DbApi } from '../lib/db-api.js'
import type { Connection, FareOptions, Leg } from '../lib/types.js'
import {
	journeyTransfers, journeyProgress, activeRiskTransferIndex, sharedCorridorAhead, transferAtRisk, type LegDelays,
} from '../lib/journey-track.js'
import { delayLabel, formatClock } from '../lib/filters.js'
import { DELAY_25_MIN } from '../lib/fahrgastrechte.js'
import {
	legTransferProbabilities, liveArrivalWindow, loadLiveArrivalModel, loadScoreModel, scoreConnection,
	type ConnectionScore, type LiveArrivalModel, type ScoreModel,
} from '../lib/score.js'
import { loadDelayTable, type DelayTable } from '../lib/delay-table.js'
import type { CoachSequence, WagenreihungApi } from '../lib/wagenreihung.js'
import { resolveJourneyLive } from '../lib/journey-resolve.js'
import type { RunStop, TrainRun } from '../lib/db-vendo.js'
import { arrivalAlarmAt, indexOfStopByName, isZugbindungLifted, nextStopIndex } from '../lib/live-trip.js'
import { findRescue, rescueSearchTime, type RescueOption, type RescueResult } from '../lib/rescue.js'
import {
	arrivalAlarmIdForLeg, cancelArrivalAlarm, isArrivalAlarmPending, notificationPermission,
	requestNotificationPermission, scheduleArrivalAlarm,
} from '../lib/notifications.js'
import { openShareSheet, shareArrival, shareButtonLabel, type ShareOutcome } from '../lib/share.js'
import { AlertIcon, BellIcon, ChevronIcon, CloseIcon, InfoIcon, SeatIcon, ShareIcon, TrainIcon, MapIcon } from './Icons.js'
import { Sheet } from './Sheet.js'
import { ARRIVAL_REMINDER_MINUTES, arrivalReminderMinutes, rememberArrivalReminderMinutes, type ArrivalReminderMinutes } from '../lib/arrival-reminder.js'
import { estimateTrainPosition } from '../lib/train-position.js'
import { useAppLocale } from '../lib/i18n.js'
import {
	Alternatives, DelayChip, TransferCard, WagonCard, clockWithDelay, hhmm, shift, type Async,
} from './JourneyCompanionParts.js'
import { RouteMap } from './RouteMap.js'
import { JourneyTrainMapView, preloadJourneyTrainMap } from './JourneyTrainMapView.js'

const arrivalDelayLabel = (minutes: number | null, riding: boolean): string => {
	/*
	 * Without a figure the screen may only say when one is coming - and once the
	 * train has left, "vor der Abfahrt" names a moment in the past. Neither
	 * wording may read as "on time"; unknown stays unknown.
	 */
	if (minutes === null) return riding ? 'noch keine Live-Zeit von DB' : 'DB-Zeit folgt vor der Abfahrt'
	if (minutes > 0) return `+${minutes} min`
	if (minutes < 0) return `${Math.abs(minutes)} min fr\u00fcher`
	return 'nach aktuellem Stand p\u00fcnktlich'
}

/** The stop of a run that belongs to this station, by name. */
const stopOf = (run: TrainRun | null | undefined, name: string): RunStop | null => {
	if (!run) return null
	const index = indexOfStopByName(run.stops, name)
	return index >= 0 ? run.stops[index] : null
}

const sameLeg = (left: Leg, right: Leg): boolean =>
	left.line === right.line && left.departure === right.departure && left.from === right.from

const POLL_MS = 30_000
/**
 * Far from departure the answer changes slowly and comes from a search rather
 * than the board, so it is not worth a request every 30 s.
 */
const FAR_POLL_MS = 5 * 60_000
/** Inside this horizon the departure board can still carry the train. */
const NEAR_TERM_MS = 3 * 60 * 60_000
/**
 * From this expected delay the arrival tile names the passenger-rights
 * threshold (8a, 2026-09-18). Below it the row would be noise on a journey
 * that is merely a little late.
 */
const RIGHTS_ROW_FROM_MIN = 30
/**
 * Beyond the board, the connection search still answers "when do I arrive".
 * Measured 2026-09-01: realtime is published several hours ahead, so the whole
 * travel day is worth polling - slowly.
 */
const LIVE_TERM_MS = 14 * 60 * 60_000

/** "Aus" for one train's reminder, kept across screens and restarts. */
const ALARM_OPT_OUT_KEY = 'bahnsparer.alarm-off'
const optOuts = (): number[] => {
	try {
		const raw = localStorage.getItem(ALARM_OPT_OUT_KEY)
		const parsed: unknown = raw ? JSON.parse(raw) : []
		return Array.isArray(parsed) ? parsed.filter((id): id is number => typeof id === 'number') : []
	} catch {
		return []
	}
}
const alarmOptedOut = (id: number): boolean => optOuts().includes(id)
const rememberAlarmOptOut = (id: number, off: boolean): void => {
	try {
		const rest = optOuts().filter(other => other !== id)
		localStorage.setItem(ALARM_OPT_OUT_KEY, JSON.stringify(off ? [...rest, id].slice(-50) : rest))
	} catch {
		/* Private mode or a full store: the switch still works for this screen. */
	}
}

export const JourneyCompanionView = ({
	legs, bookedLegs, vendoApi, wagenreihungApi, api, options, title, native = false, onClose, onTakeAlternative,
	onLiveArrival, reservations, onRegisterBack, journeyId,
}: {
	legs: Leg[]
	/** The route as booked, once `legs` follows an adopted alternative (F10). */
	bookedLegs?: Leg[] | undefined
	vendoApi: VendoApi
	/** Carriage order for the train the traveller is about to board. */
	wagenreihungApi?: WagenreihungApi | undefined
	/** Fare API, for the connection-rescue search from an at-risk transfer. */
	api: DbApi
	options: FareOptions
	title: string
	/** Android or iOS: the only platforms with local notifications. */
	native?: boolean
	onClose: () => void
	onTakeAlternative?: ((transferIndex: number, connection: Connection) => void) | undefined
	/** Reports the current live arrival, so the collapsed card can keep it (3a). */
	onLiveArrival?: ((arrival: string, delayMin: number | null) => void) | undefined
	/**
	 * Reserved coach and seat per leg, from the traveller's own DB order.
	 * Aligned to `legs`; a missing entry means unknown, not "no reservation".
	 */
	reservations?: ReadonlyArray<{ coach: string | null, seats: string | null } | null | undefined> | undefined
	/** Let Android Back leave the map/settings before collapsing the journey. */
	onRegisterBack?: ((handler: (() => boolean) | null) => void) | undefined
	/** The lead-time choice belongs to the trip, including an adopted train. */
	journeyId?: string | undefined
}) => {
	const locale = useAppLocale()
	const [rescues, setRescues] = useState<Record<number, Async<RescueResult>>>({})
	const msToDeparture = legs.length > 0 ? new Date(legs[0].departure).getTime() - Date.now() : Number.POSITIVE_INFINITY
	const nearTerm = msToDeparture < NEAR_TERM_MS
	/** Worth asking at all - by board when near, by search when further out. */
	const liveTerm = msToDeparture < LIVE_TERM_MS
	const [delays, setDelays] = useState<LegDelays[]>([])
	const [runs, setRuns] = useState<Array<TrainRun | null>>([])
	const [runReceivedAt, setRunReceivedAt] = useState<Array<number | null>>([])
	const lastRuns = useRef<Array<TrainRun | null>>([])
	const mapPrepared = useRef(false)
	const [mapSelection, setMapSelection] = useState<{ index: number, run: TrainRun, receivedAt: number | null } | null>(null)
	const [alarmSheetOpen, setAlarmSheetOpen] = useState(false)
	const [chosenLead, setChosenLead] = useState<{ id: number, minutes: ArrivalReminderMinutes } | null>(null)
	const currentLegsRef = useRef(legs)
	currentLegsRef.current = legs
	/** Per leg, from the board row: does DB have a carriage order at all? */
	const [hasSequence, setHasSequence] = useState<boolean[]>([])
	const [updatedAt, setUpdatedAt] = useState<string | null>(null)
	const [refreshed, setRefreshed] = useState(false)
	const [liveAnswered, setLiveAnswered] = useState(false)
	/*
	 * The arrival reminder arms itself on the phone (store review, 2026-09-08):
	 * a traveller who follows a journey wants to be told before the stop, and
	 * a box to ask for that was one tap and two lines too many. "Aus" is
	 * remembered per train, so a re-opened screen does not arm it again.
	 */
	const [alarmOn, setAlarmOn] = useState(native)
	const [alarmHint, setAlarmHint] = useState<string | null>(null)
	const [arrivalShareOutcome, setArrivalShareOutcome] = useState<ShareOutcome | null>(null)
	const cancelledRef = useRef(false)
	const liveRequestRef = useRef(0)
	const armedAlarmRef = useRef<number | null>(null)
	/** Set once the traveller decided here; the OS read-back below may not override that. */
	const alarmTouchedRef = useRef(false)
	/*
	 * Live state belongs to the legs it was resolved for. When the journey
	 * adopts an alternative the legs change under the same screen - the reminder
	 * must survive that (it follows the new arrival by itself), the runs,
	 * delays and rescue results must not.
	 */
	const [liveFor, setLiveFor] = useState(legs)
	if (liveFor !== legs) {
		setLiveFor(legs)
		setDelays([])
		setRuns([])
		setRunReceivedAt([])
		lastRuns.current = []
		setMapSelection(null)
		setHasSequence([])
		setRescues({})
		setUpdatedAt(null)
		setRefreshed(false)
		setLiveAnswered(false)
	}
	/**
	 * The shipped delay table and fitted weights, for the per-change probability.
	 * Both loaders are memoised singletons the search list already awaits, so
	 * this is the same promise rather than a second roughly 0.5 MB fetch.
	 */
	const [source, setSource] = useState<{
		table: DelayTable
		model: ScoreModel
		liveArrivalModel: LiveArrivalModel | null
	} | null>(null)

	useEffect(() => {
		let cancelled = false
		void Promise.all([loadDelayTable(), loadScoreModel(), loadLiveArrivalModel().catch(() => null)])
			.then(([table, model, liveArrivalModel]) => {
				if (!cancelled) setSource({ table, model, liveArrivalModel })
			})
			.catch(() => {
				/* No record means the tier reads the window alone. */
			})
		return () => { cancelled = true }
	}, [])

	const refresh = useCallback(async () => {
		const request = ++liveRequestRef.current
		const resolved = await resolveJourneyLive(vendoApi, legs, { search: { api, options } })
		if (cancelledRef.current || currentLegsRef.current !== legs || request !== liveRequestRef.current) return
		setRefreshed(true)
		/*
		 * DB answered if it sent a delay figure OR a run - the run alone already
		 * fills the next stop, its platform and the progress strip. Stamping only
		 * on a delay let the footer claim "keine Live-Daten" under live stop times.
		 */
		const answered = resolved.delays.some(d => d.arrivalDelayMin !== undefined || d.departureDelayMin !== undefined)
			|| resolved.runs.some(one => one !== null)
		setLiveAnswered(answered)
		if (answered) {
			setDelays(resolved.delays)
			setRuns(resolved.runs)
			lastRuns.current = resolved.runs.map((run, index) => run ?? lastRuns.current[index] ?? null)
			setRunReceivedAt(previous => resolved.runs.map((run, index) => run ? Date.now() : previous[index] ?? null))
			setHasSequence(resolved.hasCoachSequence)
			setUpdatedAt(new Date().toTimeString().slice(0, 5))
		}
	}, [vendoApi, legs, api, options])

	useEffect(() => {
		cancelledRef.current = false
		if (!liveTerm) return () => { cancelledRef.current = true }
		void refresh()
		let timer: ReturnType<typeof setInterval> | null = null
		const every = nearTerm ? POLL_MS : FAR_POLL_MS
		const start = () => {
			if (timer === null) timer = setInterval(() => void refresh(), every)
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
			cancelledRef.current = true
			stop()
			document.removeEventListener('visibilitychange', onVisibility)
		}
	}, [nearTerm, liveTerm, refresh])

	// Memoised separately from `transfers`: the probabilities depend only on the
	// planned journey, so the 30 s live poll must not recompute them.
	const probabilities = useMemo(
		() => (source ? legTransferProbabilities(legs, source.table, source.model) : []),
		[legs, source],
	)
	const transfers = useMemo(() => journeyTransfers(legs, delays, probabilities), [legs, delays, probabilities])
	const progress = useMemo(() => journeyProgress(legs, Date.now(), delays), [legs, delays])
	const urgentTransferIndex = activeRiskTransferIndex(transfers, progress)
	const urgentTransfer = urgentTransferIndex === null ? null : transfers[urgentTransferIndex]
	/**
	 * The change the traveller is heading for - the one card under the tile,
	 * urgent or not. During a transfer it is the change in progress; riding or
	 * waiting, the change at the end of the active leg.
	 */
	const currentTransferIndex = progress.phase === 'arrived'
		? -1
		: progress.phase === 'transfer'
			? transfers.findIndex(one => one.fromLegIndex === progress.activeLegIndex - 1)
			: transfers.findIndex(one => one.fromLegIndex === progress.activeLegIndex)
	const currentTransfer = currentTransferIndex >= 0 ? transfers[currentTransferIndex] : null
	/**
	 * The SAME score as the search list, so an alternative's figure means the
	 * same thing in both places. WeakMap-cached because the 30 s poll re-renders
	 * this screen and the tree model must not re-evaluate per option each time.
	 */
	const scoreOf = useMemo(() => {
		if (!source) return undefined
		const { table, model } = source
		const cache = new WeakMap<Connection, ConnectionScore>()
		return (connection: Connection): ConnectionScore | null => {
			const hit = cache.get(connection)
			if (hit) return hit
			const value = scoreConnection(connection, table, model)
			cache.set(connection, value)
			return value
		}
	}, [source])

	/**
	 * After an adopted alternative (F10): where the ridden route left the
	 * booked one. `rerouteIndex` is the last leg both share; -1 when the
	 * whole route was replaced.
	 */
	const rerouted = bookedLegs !== undefined
		&& (bookedLegs.length !== legs.length || bookedLegs.some((leg, index) => !sameLeg(leg, legs[index])))
	const rerouteIndex = rerouted && bookedLegs
		? legs.findIndex((leg, index) => !bookedLegs[index] || !sameLeg(bookedLegs[index], leg)) - 1
		: -1
	const adoptedLeg = rerouted ? legs[rerouteIndex + 1] ?? null : null

	/**
	 * After a missed transfer, the earliest REACHABLE onward connection. The
	 * destination tile then reads over it instead of the booked train the
	 * traveller can no longer catch - a booked 15:02 that departs before your
	 * arrival is not your arrival time.
	 */
	const missedRescue = urgentTransfer?.tier === 'missed' ? rescues[urgentTransfer.fromLegIndex] : undefined
	const reachableOption = missedRescue?.kind === 'done' && missedRescue.value.complete
		? (missedRescue.value.options[0] ?? null)
		: null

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
	const boardingLeg = nearTerm && progress.phase !== 'arrived'
		? (legs[progress.activeLegIndex] ?? null)
		: null
	const boardingHasSequence = hasSequence[progress.activeLegIndex] === true
	const [sequence, setSequence] = useState<CoachSequence | null>(null)

	useEffect(() => {
		setSequence(null)
		if (!boardingHasSequence) return
		if (!wagenreihungApi || !boardingLeg?.fromExtId || !boardingLeg.number) return
		let cancelled = false
		void wagenreihungApi
			.sequence({
				category: boardingLeg.category ?? boardingLeg.product,
				number: boardingLeg.number,
				evaNumber: boardingLeg.fromExtId,
				departure: boardingLeg.departure,
			})
			.then(found => {
				if (!cancelled) setSequence(found)
			})
			.catch(() => {
				/* No carriage order is the ordinary case, not an error. */
			})
		return () => { cancelled = true }
	}, [wagenreihungApi, boardingHasSequence, boardingLeg?.fromExtId, boardingLeg?.number, boardingLeg?.departure])

	/** The traveller's own boarding stop, for the row shown before departure. */
	const boardingStop = stopOf(runs[0], legs[0]?.from ?? '')
	/** The seat booked for the train currently being ridden or boarded. */
	const activeReservation = reservations?.[progress.activeLegIndex] ?? null
	const activeRun = runs[progress.activeLegIndex] ?? lastRuns.current[progress.activeLegIndex] ?? null
	useEffect(() => {
		if (!activeRun || mapPrepared.current) return
		const prepare = () => {
			mapPrepared.current = true
			void preloadJourneyTrainMap().catch(() => { mapPrepared.current = false })
		}
		// Local assets only. No map-host request or WebGL context until opening.
		if ('requestIdleCallback' in window) {
			const idle = window.requestIdleCallback(prepare, { timeout: 1200 })
			return () => window.cancelIdleCallback(idle)
		}
		const timer = setTimeout(prepare, 300)
		return () => clearTimeout(timer)
	}, [activeRun])
	const activeStopIndex = activeRun ? nextStopIndex(activeRun.stops, Date.now()) : undefined
	const activeStop = activeRun && activeStopIndex !== undefined ? activeRun.stops[activeStopIndex] : null
	const destinationDelay = delays[legs.length - 1]?.arrivalDelayMin ?? null
	const finalLeg = legs[legs.length - 1]
	const finalRun = runs[legs.length - 1] ?? null
	const finalStopIndex = finalRun && finalLeg ? indexOfStopByName(finalRun.stops, finalLeg.to) : -1
	const finalStop = finalStopIndex >= 0 ? (finalRun?.stops[finalStopIndex] ?? null) : null
	const plannedFinalArrival = finalStop?.arrival ?? finalLeg?.arrival ?? null
	const finalArrival = finalStop?.arrivalActual ?? (plannedFinalArrival !== null && destinationDelay !== null
		? new Date(Date.parse(plannedFinalArrival) + destinationDelay * 60_000).toISOString()
		: plannedFinalArrival)
	const finalDestination = finalStop?.name ?? finalLeg?.to ?? 'deinem Ziel'
	const finalCancelled = finalStop?.cancelled === true || finalLeg?.cancelled === true
	const hasLiveArrival = destinationDelay !== null
		|| (finalStop?.arrivalActual !== null && finalStop?.arrivalActual !== undefined)
	const staleLive = updatedAt !== null && !liveAnswered
	const arrivalSource = hasLiveArrival ? (staleLive ? 'Letzte DB-Prognose' : 'Aktuelle DB-Ankunft') : 'Geplante Ankunft'
	const bookedFinalLeg = bookedLegs?.[bookedLegs.length - 1] ?? finalLeg
	const reachableArrival = finalCancelled ? null : (reachableOption?.arrival ?? null)
	const reachableDelayMin = reachableArrival && bookedFinalLeg
		? Math.round((Date.parse(reachableArrival) - Date.parse(bookedFinalLeg.arrival)) / 60_000)
		: null
	/*
	 * How far the expected arrival stands from the booked one - the baseline
	 * passenger rights count from (8a, 2026-09-18). Only with a live figure, and
	 * never for a cancelled destination, which has no arrival to measure.
	 */
	const expectedArrival = reachableArrival ?? (hasLiveArrival ? finalArrival : null)
	const rightsDelayMin = !finalCancelled && expectedArrival && bookedFinalLeg
		? Math.round((Date.parse(expectedArrival) - Date.parse(bookedFinalLeg.arrival)) / 60_000)
		: null
	const liveArrivalBound = useMemo(() => {
		if (!source?.liveArrivalModel || destinationDelay === null || !finalLeg || !finalRun
			|| finalStopIndex < 0 || finalCancelled) return null
		const firstDeparture = finalRun.stops.find(stop => stop.departure)?.departure
		if (!firstDeparture) return null
		const scheduledArrivalMs = Date.parse(finalLeg.arrival)
		const plannedElapsed = Math.round((scheduledArrivalMs - Date.parse(firstDeparture)) / 60_000)
		const minutesUntilScheduledArrival = Math.round((scheduledArrivalMs - Date.now()) / 60_000)
		const day = new Date(`${finalLeg.arrival.slice(0, 10)}T12:00:00Z`).getUTCDay()
		const window = liveArrivalWindow(source.liveArrivalModel, {
			forecastDelay: destinationDelay,
			minutesUntilScheduledArrival,
			plannedElapsed,
			destinationStopIndex: finalStopIndex + 1,
			arrivalHour: Number(finalLeg.arrival.slice(11, 13)),
			isWeekend: day === 0 || day === 6 ? 1 : 0,
			isRegional: finalLeg.product === 'REGIONAL' || finalLeg.product === 'SBAHN' ? 1 : 0,
		})
		if (!window || window.p90DelayMinutes - destinationDelay < 2) return null
		return shift(finalLeg.arrival, window.p90DelayMinutes)
	}, [source?.liveArrivalModel, destinationDelay, finalLeg, finalRun, finalStopIndex, finalCancelled])
	/*
	 * Stable per train and stop and independent of live data, so a re-schedule
	 * replaces the pending alarm rather than stacking a second one, and the id
	 * is the same on every open of this screen. An adopted alternative changes
	 * the leg, so the alarm follows the new train at once, not one poll later.
	 */
	const alarmId = finalLeg ? arrivalAlarmIdForLeg(finalLeg) : null
	const reminderKey = journeyId ? `journey:${journeyId}` : alarmId
	const alarmLead = alarmId !== null && reminderKey !== null ? (chosenLead?.id === alarmId ? chosenLead.minutes : arrivalReminderMinutes(reminderKey)) : 5
	const alarmDue = arrivalAlarmAt(finalArrival, alarmLead, Date.now()) !== null
	const finalPlatform = finalStop?.platformActual ?? finalStop?.platform ?? finalLeg?.toPlatform ?? null

	useEffect(() => {
		if (!onLiveArrival || !finalArrival || !hasLiveArrival || finalCancelled) return
		onLiveArrival(finalArrival, destinationDelay)
	}, [onLiveArrival, finalArrival, hasLiveArrival, finalCancelled, destinationDelay])

	/*
	 * The reminder outlives this screen: Fahrten unmounts on every tab change
	 * and the app may restart, while the OS keeps the alarm. Read it back, or
	 * the box shows "off" for an alarm that will still fire - and a later "on"
	 * from here could never cancel it.
	 */
	useEffect(() => {
		if (alarmId === null || finalCancelled || alarmTouchedRef.current) return
		if (alarmOptedOut(alarmId)) {
			setAlarmOn(false)
			return
		}
		let stale = false
		void isArrivalAlarmPending(alarmId).then(pending => {
			if (stale || !pending || alarmTouchedRef.current) return
			armedAlarmRef.current = alarmId
			setAlarmOn(true)
		})
		return () => { stale = true }
	}, [alarmId, finalCancelled])

	const toggleAlarm = useCallback(() => {
		alarmTouchedRef.current = true
		if (alarmId !== null) rememberAlarmOptOut(alarmId, alarmOn)
		setAlarmHint(null)
		setAlarmOn(!alarmOn)
	}, [alarmOn, alarmId])

	const sendArrival = useCallback(async () => {
		const firstLeg = legs[0]
		if (!firstLeg || !finalLeg || !finalArrival) return
		const outcome = await openShareSheet(
			shareArrival(firstLeg.from, finalLeg.to, finalArrival, finalRun?.line ?? finalLeg.line),
		)
		setArrivalShareOutcome(outcome)
	}, [legs, finalLeg, finalArrival, finalRun?.line])

	useEffect(() => {
		if (alarmId === null) return
		const cancelPending = () => {
			const ids = new Set([alarmId, armedAlarmRef.current])
			armedAlarmRef.current = null
			for (const id of ids) if (id !== null) void cancelArrivalAlarm(id)
		}
		if (!alarmOn || finalCancelled) {
			cancelPending()
			return
		}
		const at = arrivalAlarmAt(finalArrival, alarmLead, Date.now())
		if (at === null) {
			cancelPending()
			return
		}
		let stale = false
		void (async () => {
			// Fail-open: without the permission the card still shows the live
			// arrival, and one line says why no reminder will come.
			let permission = await notificationPermission()
			if (permission === 'prompt') permission = await requestNotificationPermission()
			if (stale) return
			// 'unsupported' is the browser build (fixtures, desktop with native
			// props): the line stays, the schedule call itself is a no-op there.
			if (permission === 'denied' || permission === 'prompt') {
				setAlarmHint('Ohne Mitteilungen keine Erinnerung \u2013 einschalten in den Systemeinstellungen.')
				return
			}
			setAlarmHint(null)
			// A new train or stop gets a new id; the alarm for the old one must go,
			// or the traveller is woken for a train they are no longer on.
			if (armedAlarmRef.current !== null && armedAlarmRef.current !== alarmId) {
				void cancelArrivalAlarm(armedAlarmRef.current)
			}
			armedAlarmRef.current = alarmId
			void scheduleArrivalAlarm(
				alarmId,
				`Bald in ${finalStop?.name ?? finalLeg?.to ?? 'deinem Ziel'}`,
				`${finalRun?.line ?? finalLeg?.line ?? 'Dein Zug'} kommt gegen ${formatClock(finalArrival ?? '')} an`
					+ `${finalPlatform ? ` \u00b7 Gleis ${finalPlatform}` : ''}.`,
				new Date(at),
				locale,
			)
		})()
		return () => { stale = true }
	}, [alarmOn, alarmId, alarmLead, finalArrival, finalCancelled, finalStop?.name, finalRun?.line, finalLeg?.to, finalLeg?.line, finalPlatform, locale])

	/**
	 * The onward search from change `i` of `plan` to the destination, keyed by
	 * `i`. -1 searches from the origin: a single cancelled train has no change
	 * to leave from. The booked onward train is excluded, so the list can never
	 * offer the train the traveller cannot catch.
	 */
	const runRescue = useCallback(async (i: number, plan: Leg[] = legs) => {
		const inLeg = i >= 0 ? plan[i] : null
		const outLeg = plan[i + 1]
		const destLeg = plan[plan.length - 1]
		if (!outLeg || !destLeg) return
		setRescues(current => ({ ...current, [i]: { kind: 'loading' } }))
		const after = inLeg
			? rescueSearchTime(inLeg.arrival, delays[i]?.arrivalDelayMin ?? 0)
			: rescueSearchTime(outLeg.departure, 0)
		// The baseline is when riding on ACTUALLY reaches the destination - the
		// planned arrival plus the onward/dest leg's own delay - or an alternative
		// that beats the plan but not the late reality would be wrongly discarded.
		const destDelayMin = delays[legs.length - 1]?.arrivalDelayMin ?? 0
		const baselineMs = new Date(destLeg.arrival).getTime() + destDelayMin * 60_000
		const result = await findRescue(
			api,
			inLeg ? inLeg.to : outLeg.from,
			destLeg.to,
			after,
			new Date(baselineMs).toISOString(),
			{ line: outLeg.line, departure: outLeg.departure },
			options,
			{ transfer: inLeg ? inLeg.toExtId : outLeg.fromExtId, destination: destLeg.toExtId },
		)
		setRescues(current => ({ ...current, [i]: { kind: 'done', value: result } }))
	}, [legs, delays, api, options])

	const firstLeg = legs[0] ?? null
	const journeyRoute = firstLeg && finalLeg ? `${firstLeg.from} \u2192 ${finalLeg.to}` : title
	// "Heute" is earned by the travel day, not by being open: the companion now
	// opens itself on that day (2026-09 design, 2a), and the head says why.
	const travelDayToday = firstLeg !== null
		&& firstLeg.departure.slice(0, 10) === todayInBerlin(new Date())
	const companionStatus = progress.phase === 'before'
		? travelDayToday ? 'Heute \u00b7 Bevorstehende Fahrt' : 'Bevorstehende Fahrt'
		: progress.phase === 'arrived' ? 'Fahrt beendet' : 'Heute unterwegs'
	const lines = Array.from(new Set(legs.map(leg => leg.line)))

	// A cancelled final train: the rescue leaves from the change before it, or
	// from the origin when it is the only train.
	const cancelIndex = legs.length - 2
	const cancelRescue = finalCancelled ? rescues[cancelIndex] : undefined
	// The re-pick after an adopted alternative searches the BOOKED change again.
	const repickRescue = rerouted ? rescues[rerouteIndex] : undefined
	const listedRescue = finalCancelled
		? cancelRescue
		: currentTransfer && transferAtRisk(currentTransfer.tier)
			? rescues[currentTransfer.fromLegIndex]
			: repickRescue
	const listedVariant: 'earlier' | 'reachable' = finalCancelled || rerouted
		|| currentTransfer?.tier === 'missed' ? 'reachable' : 'earlier'
	const listedStation = finalCancelled
		? (cancelIndex >= 0 ? legs[cancelIndex].to : legs[0]?.from ?? '')
		: rerouted && bookedLegs
			? (rerouteIndex >= 0 ? bookedLegs[rerouteIndex].to : bookedLegs[0]?.from ?? '')
			: currentTransfer?.station ?? ''
	const listedIndex = finalCancelled ? cancelIndex : rerouted ? rerouteIndex : currentTransfer?.fromLegIndex ?? -1
	const followedOption: RescueOption | null = listedRescue?.kind === 'done'
		? (adoptedLeg
			? listedRescue.value.options.find(option =>
				option.line === adoptedLeg.line && option.departure === adoptedLeg.departure) ?? null
			: reachableOption)
		: null

	const transferCard = (index: number, urgent: boolean): ReactNode => {
		const transfer = transfers[index]
		const arriving = legs[transfer.fromLegIndex]
		const onward = legs[transfer.fromLegIndex + 1]
		if (!arriving || !onward) return null
		const arrivingStop = stopOf(runs[transfer.fromLegIndex], arriving.to)
		const onwardStop = stopOf(runs[transfer.fromLegIndex + 1], onward.from)
		const corridor = sharedCorridorAhead(
			runs[transfer.fromLegIndex]?.stops ?? [],
			runs[transfer.fromLegIndex + 1]?.stops ?? [],
			transfer.station,
		)
		return (
			<TransferCard
				corridor={corridor}
				transfer={transfer}
				urgent={urgent}
				arrivalDelayMin={delays[transfer.fromLegIndex]?.arrivalDelayMin ?? 0}
				departureDelayMin={delays[transfer.fromLegIndex + 1]?.departureDelayMin ?? 0}
				arrivalPlatform={arrivingStop?.platformActual ?? arrivingStop?.platform ?? arriving.toPlatformActual ?? arriving.toPlatform}
				departurePlatform={onwardStop?.platformActual ?? onwardStop?.platform ?? onward.fromPlatformActual ?? onward.fromPlatform}
				arrivingLeg={arriving}
				onwardLeg={onward}
				state={rescues[transfer.fromLegIndex]}
				onSearch={() => { void runRescue(transfer.fromLegIndex) }}
			/>
		)
	}

	/**
	 * The ridden leg as a progress strip (4b, 2026-09 design): travelled stops
	 * filled, the current one ringed, the destination open. It answers "how far
	 * along am I" without opening the route map, and only exists while riding -
	 * before departure there is no progress to show.
	 */
	/** Sitting in the train: the ride view reorders around the live facts (4b). */
	const riding = progress.phase === 'riding' || progress.phase === 'transfer'

	const progressStops = (() => {
		if (!riding) return []
		if (!activeRun || activeStopIndex === undefined) return []
		const activeLeg = legs[progress.activeLegIndex]
		if (!activeLeg) return []
		const board = indexOfStopByName(activeRun.stops, activeLeg.from)
		const alight = indexOfStopByName(activeRun.stops, activeLeg.to)
		if (board < 0 || alight <= board) return []
		/*
		 * Nothing left to show once the train is at its last stop for this leg:
		 * the ring would sit on the destination and repeat its name. The next
		 * stop row and the arrival tile already carry that moment.
		 */
		if (activeStopIndex >= alight) return []
		return activeRun.stops.slice(board, alight + 1).map((stop, index) => ({
			name: stop.name,
			passed: board + index < activeStopIndex,
			current: board + index === activeStopIndex,
		}))
	})()

	/** The stops still ahead on the active train, then the final destination (FD1). */
	const nextStops: Array<{ name: string, time: ReactNode, platform: string | null }> = []
	if (activeRun && activeStopIndex !== undefined && progress.phase !== 'arrived') {
		const activeLeg = legs[progress.activeLegIndex]
		const alight = activeLeg ? indexOfStopByName(activeRun.stops, activeLeg.to) : -1
		const end = alight >= activeStopIndex ? alight : activeRun.stops.length - 1
		for (const stop of activeRun.stops.slice(activeStopIndex, end + 1)) {
			const iso = stop.arrival ?? stop.departure
			const actual = stop.arrivalActual ?? stop.departureActual
			const delay = iso && actual ? Math.round((Date.parse(actual) - Date.parse(iso)) / 60_000) : 0
			nextStops.push({
				name: stop.name,
				time: iso ? clockWithDelay(iso, Math.max(0, delay)) : null,
				platform: stop.platformActual ?? stop.platform,
			})
		}
		if (finalLeg && progress.activeLegIndex < legs.length - 1 && !finalCancelled) {
			nextStops.push({
				name: finalLeg.to,
				time: clockWithDelay(finalLeg.arrival, Math.max(0, destinationDelay ?? 0)),
				platform: finalPlatform,
			})
		}
	}

	const position = activeRun ? estimateTrainPosition(activeRun, Date.now(), runReceivedAt[progress.activeLegIndex] ?? null) : null
	const previousName = position?.previousIndex !== null && position?.previousIndex !== undefined ? activeRun?.stops[position.previousIndex]?.name : null
	const nextName = position?.nextIndex !== null && position?.nextIndex !== undefined ? activeRun?.stops[position.nextIndex]?.name : null
	const locationLabel = position?.point && position.state === 'between' && previousName && nextName
		? (locale === 'en' ? `Between ${previousName} and ${nextName}` : `Zwischen ${previousName} und ${nextName}`)
		: null
	const reservationLabel = (() => {
		const reservation = reservations?.[progress.activeLegIndex]
		if (!reservation) return null
		return [reservation.coach ? `${locale === 'en' ? 'Coach' : 'Wagen'} ${reservation.coach}` : null,
			reservation.seats ? `${locale === 'en' ? 'Seat' : 'Platz'} ${reservation.seats}` : null].filter(Boolean).join(' \u00b7 ') || null
	})()
	const reminderDescription = alarmHint ?? (alarmOn ? `${alarmLead} Minuten vor Ankunft` : 'Aus')
	const reminderControl = native && finalArrival && alarmDue && !finalCancelled ? (
		<button className="jc-reminder-control" type="button" aria-label={`Ausstiegserinnerung ${reminderDescription}`} onClick={() => setAlarmSheetOpen(true)}>
			<BellIcon /><span><strong>{'Ausstiegs\u00aderinnerung'}</strong>{' '}<span className="caption" aria-live="polite">
				{reminderDescription}
			</span></span><ChevronIcon />
		</button>
	) : null
	const reminderSheet = (
		<Sheet open={alarmSheetOpen} title="Erinnerung vor Ankunft" close="done" onClose={() => setAlarmSheetOpen(false)}>
			<div className="jc-reminder-settings">
				{ARRIVAL_REMINDER_MINUTES.map(minutes => <button type="button" key={minutes}
					className={`jc-reminder-choice${alarmLead === minutes ? ' is-selected' : ''}`}
					aria-pressed={alarmLead === minutes}
					disabled={arrivalAlarmAt(finalArrival, minutes, Date.now()) === null}
					onClick={() => {
						if (alarmId === null || reminderKey === null) return
						alarmTouchedRef.current = true
						setChosenLead({ id: alarmId, minutes })
						rememberArrivalReminderMinutes(reminderKey, minutes)
					}}>{minutes} Minuten vor Ankunft</button>)}
				<button type="button" aria-label={alarmOn ? 'Erinnerung ausschalten' : 'Erinnerung einschalten'} onClick={toggleAlarm}>
					{alarmOn ? 'Erinnerung ausschalten' : 'Erinnerung einschalten'}
				</button>
				{alarmHint && <p className="notice">{alarmHint}</p>}
			</div>
		</Sheet>
	)
	useEffect(() => {
		if (mapSelection && mapSelection.index !== progress.activeLegIndex) setMapSelection(null)
	}, [mapSelection, progress.activeLegIndex])
	useEffect(() => {
		onRegisterBack?.(() => {
			if (alarmSheetOpen) { setAlarmSheetOpen(false); return true }
			if (mapSelection) { setMapSelection(null); return true }
			return false
		})
		return () => onRegisterBack?.(null)
	}, [alarmSheetOpen, mapSelection, onRegisterBack])
	if (mapSelection) {
		const run = runs[mapSelection.index] ?? lastRuns.current[mapSelection.index] ?? mapSelection.run
		const receivedAt = runReceivedAt[mapSelection.index] ?? mapSelection.receivedAt
		return <>
				<JourneyTrainMapView run={run} receivedAt={receivedAt}
					destination={finalDestination} arrival={finalCancelled ? null : finalArrival}
					reminder={reminderControl} onShare={() => void sendArrival()} shareLabel={shareButtonLabel(arrivalShareOutcome, 'Ankunft teilen', 'Ankunft kopiert')}
					onBack={() => setMapSelection(null)} />
			{reminderSheet}
		</>
	}

	return (
		<>
		<div className="jc" role="region" aria-label={`Reise ${title}`}>
			<header className="run-head">
				<div className="jc-head-copy">
					<p className="journey-live-label caption">
						<span className="journey-live-dot" aria-hidden="true" />
						{companionStatus}
						{rerouted && <> {'\u00b7'} Alternative aktiv</>}
					</p>
					<h2>{journeyRoute}</h2>
					{firstLeg && finalLeg && (
						<p className="caption jc-head-meta">
							{rerouted && adoptedLeg
								? (
									<>
										jetzt &uuml;ber {lines.map((line, index) => (
											<span key={line}>
												{index > 0 && ' \u2192 '}
												{line === adoptedLeg.line ? <strong>{line}</strong> : line}
											</span>
										))}
									</>
								)
								: (
									<>
										<span className="num">{hhmm(firstLeg.departure)}&ndash;{hhmm(finalLeg.arrival)}</span> Uhr
										{lines.length > 0 && <> &middot; {lines.join(' \u2192 ')}</>}
									</>
								)}
						</p>
					)}
				</div>
				<button type="button" className="icon-button" aria-label={'Schlie\u00dfen'} onClick={onClose}>
					<CloseIcon />
				</button>
			</header>

			<div className="jc-body">
				{/* The destination stays first so the screen answers the journey's
				    main question before the next stop and any urgent action. */}
				{finalArrival && finalLeg && (
					<div
						className={`jc-arrival${finalCancelled ? ' is-cancelled' : ''}`}
						role="group"
						aria-label={finalCancelled
							? `Ankunft in ${finalDestination} entf\u00e4llt`
							: reachableArrival || rerouted
								? `Voraussichtliche Ankunft in ${finalDestination}`
								: `${arrivalSource} in ${finalDestination}`}
						aria-live="polite"
					>
						{finalCancelled
							? (
								<>
									<span className="jc-arrival-label">Am Ziel &middot; {finalDestination}</span>
									<strong className="jc-arrival-status">Ankunft entf&auml;llt</strong>
									<span className="jc-arrival-note">Pr&uuml;fe die Hinweise und eine alternative Verbindung.</span>
								</>
							)
							: (
								<>
									<span className="jc-arrival-label">
										{reachableArrival || rerouted
											? 'Voraussichtlich am Ziel'
											: arrivalSource}
										{' \u00b7 '}{finalDestination}
									</span>
									<strong className="jc-arrival-time num">
										{reachableArrival
											/* The booked train is unreachable - strike its planned
											   arrival and read the next reachable connection. */
											? <><s className="jc-arrival-planned">{formatClock(bookedFinalLeg.arrival)}</s> <span>{formatClock(reachableArrival)}</span></>
											: destinationDelay !== null && destinationDelay > 0
												? <><s className="jc-arrival-planned">{formatClock(finalLeg.arrival)}</s> <span>{formatClock(finalArrival)}</span></>
												: <span>{formatClock(finalArrival)}</span>}
									</strong>
									<span className="jc-arrival-status-line">
										{reachableArrival
											? (
												<>
													{reachableDelayMin !== null && reachableDelayMin > 0 && <>+{reachableDelayMin} min {'\u00b7'} </>}
													&uuml;ber die n&auml;chste erreichbare Verbindung
												</>
											)
											: (
												<>
													{rerouted && adoptedLeg && <>{adoptedLeg.line} {'\u00b7'} </>}
													{arrivalDelayLabel(destinationDelay, riding)}
												</>
											)}
									</span>
									{staleLive && hasLiveArrival && <span className="jc-arrival-note jc-arrival-freshness">Letzter Stand {updatedAt} &middot; Aktualisierung fehlt</span>}
									{/* The model's planning bound as its own row (2026-08 design).
									    It is a bound around DB's time for the BOOKED train, so it
									    goes quiet while the tile reads the reachable alternative.
									    It never reaches an alarm. */}
									{liveArrivalBound && !reachableArrival && (
										<span className="jc-arrival-row">
											<span>Planung mit Zeitreserve</span>
											<strong>9 von 10 Fahrten bis <span className="num">{liveArrivalBound}</span></strong>
										</span>
									)}
									{rerouted && bookedFinalLeg && (
										<span className="jc-arrival-row">
											<span>Gebuchte Ankunft</span>
											<strong>
												<span className="num">{formatClock(bookedFinalLeg.arrival)}</span>
												{' \u00b7 '}bleibt Grundlage f&uuml;r Fahrgastrechte
											</strong>
										</span>
									)}
									{rerouted && adoptedLeg && progress.activeLegIndex <= rerouteIndex + 1 && (
										<span className="jc-arrival-row">
											<span>Dein Zug</span>
											<strong>
												ab {adoptedLeg.from} {clockWithDelay(adoptedLeg.departure, delays[rerouteIndex + 1]?.departureDelayMin ?? 0)}
												{(adoptedLeg.fromPlatformActual ?? adoptedLeg.fromPlatform) && (
													<> {'\u00b7'} Gl. {adoptedLeg.fromPlatformActual ?? adoptedLeg.fromPlatform}</>
												)}
											</strong>
										</span>
									)}
									{reachableArrival && urgentTransfer && (
										<span className="jc-arrival-row">
											<span>Anschluss in {urgentTransfer.station}</span>
											<strong>nach aktuellem Stand nicht erreichbar</strong>
										</span>
									)}
									{/* Before boarding the useful fact is YOUR stop - station, time
									    and platform. The device showed the train's own next stop
									    (10:09, somewhere up the line) while the traveller was waiting
									    in Ulm for 10:47. Riding, it is the next stop ahead. */}
									{!reachableArrival && (progress.phase === 'before'
										? boardingStop && firstLeg && (
											<span className="jc-arrival-row">
												<span>Dein erster Zug</span>
												<strong>
													{firstLeg.from}
													{' \u00b7 '}
													<span className="num">
														{boardingStop.departureActual?.slice(11, 16)
															?? boardingStop.departure?.slice(11, 16)
															?? firstLeg.departure.slice(11, 16)}
													</span>
													{boardingStop.delayMinutes !== null && boardingStop.delayMinutes > 0 && <> (+{boardingStop.delayMinutes})</>}
													{(boardingStop.platformActual ?? boardingStop.platform ?? firstLeg.fromPlatform)
														? <> {'\u00b7'} Gl. {boardingStop.platformActual ?? boardingStop.platform ?? firstLeg.fromPlatform}</>
														: null}
												</strong>
											</span>
										)
										: activeRun && activeStop && (
											<span className="jc-arrival-row">
												<span>N&auml;chster Halt</span>
												<strong>
													{activeStop.name}
													{' \u00b7 '}
													<span className="num">
														{activeStop.arrivalActual?.slice(11, 16)
															?? activeStop.departureActual?.slice(11, 16)
															?? activeStop.arrival?.slice(11, 16)
															?? activeStop.departure?.slice(11, 16)}
													</span>
													{activeStop.delayMinutes !== null && activeStop.delayMinutes > 0 && <> (+{activeStop.delayMinutes})</>}
													{(activeStop.platformActual ?? activeStop.platform)
														? <> {'\u00b7'} Gl. {activeStop.platformActual ?? activeStop.platform}</>
														: null}
												</strong>
											</span>
										))}
									{/* Where you actually sit, from your own DB order (2026-09). Only for
									    the train being ridden or boarded, so a multi-leg booking never
									    shows another leg's seat. */}
									{activeReservation && (activeReservation.coach || activeReservation.seats) && (
										<span className="jc-arrival-row">
											<span>Dein Platz</span>
											<strong>
												{activeReservation.coach && <>Wagen {activeReservation.coach}</>}
												{activeReservation.coach && activeReservation.seats ? ' \u00b7 ' : null}
												{activeReservation.seats}
											</strong>
										</span>
									)}
								</>
							)}
						{/* The question everyone on a late train asks, answered plainly
						    (8a): how late, and from when a claim becomes possible. Last in
						    the tile - the connection and the seat decide what to do now,
						    this only says what may follow. No colour and no amount: the
						    estimate belongs to the recorded arrival (F7). Quiet below half
						    an hour. */}
						{rightsDelayMin !== null && rightsDelayMin >= RIGHTS_ROW_FROM_MIN && (
							<span className="jc-arrival-row">
								<span>Fahrgastrechte</span>
								<strong>
									<span className="num">+{delayLabel(rightsDelayMin)}</span>
									{' \u00b7 '}{`ab ${DELAY_25_MIN} min am Ziel m\u00f6glich`}
								</strong>
							</span>
						)}
					</div>
				)}

				{/* The answer to "muss ich noch etwas tun?" said where the travel day
				    starts: nothing - the app follows by itself (2a, 2026-09 design). */}
				{progress.phase === 'before' && !finalCancelled && finalArrival
					&& !(destinationDelay !== null && destinationDelay > 0) && (
					<p className="caption jc-auto-note">
						<span className="journey-live-dot" aria-hidden="true" />
						<span>
							{native
								? 'Bahnsparer begleitet von selbst und meldet sich bei Versp\u00e4tung oder Ausfall \u2013 auch im Hintergrund.'
								: 'Bahnsparer zeigt hier Live-Zeiten, sobald DB sie liefert.'}
						</span>
					</p>
				)}

				{progressStops.length >= 3 && (
					<div
						className="jc-progress"
						role="group"
						aria-label={`Halt ${progressStops.findIndex(one => one.current) + 1} von ${progressStops.length}`}
					>
						<div className="jc-progress-track" aria-hidden="true">
							{progressStops.map((stop, index) => (
								<span key={`${stop.name}-${index}`} className="jc-progress-cell">
									{index > 0 && <span className={`jc-progress-line${stop.passed || stop.current ? ' is-done' : ''}`} />}
									<span className={`jc-progress-dot${stop.passed ? ' is-passed' : ''}${stop.current ? ' is-current' : ''}${index === progressStops.length - 1 ? ' is-last' : ''}`} />
								</span>
							))}
						</div>
						<div className="jc-progress-labels">
							<span className="caption">{progressStops[0].name}</span>
							{progressStops.some(one => one.current) && (
								<strong className="caption">{progressStops.find(one => one.current)?.name}</strong>
							)}
							<span className="caption">{progressStops[progressStops.length - 1].name}</span>
						</div>
					</div>
				)}

				{finalCancelled && finalLeg && (
					<>
						<p className="notice is-warn">
							<AlertIcon /> {finalLeg.line} f&auml;llt zwischen {finalLeg.from} und {finalLeg.to} aus.
						</p>
						{cancelRescue?.kind !== 'done' && (
							<button
								type="button"
								className="book"
								disabled={cancelRescue?.kind === 'loading'}
								onClick={() => { void runRescue(cancelIndex) }}
							>
								{cancelRescue?.kind === 'loading' ? 'Suche \u2026' : 'Erreichbare Alternative suchen'}
							</button>
						)}
					</>
				)}

				{!finalCancelled && currentTransfer !== null && transferCard(currentTransferIndex, currentTransferIndex === urgentTransferIndex)}

				{rerouted && adoptedLeg && listedRescue?.kind !== 'done' && (
					<section className="card jc-adopted">
						<strong>Deine Fahrt folgt jetzt {adoptedLeg.line}</strong>
						<p className="caption">
								Zeiten, Gleise und Erinnerung folgen dieser Verbindung. Ticketg&uuml;ltigkeit entscheidet DB.
						</p>
						{bookedLegs && (
							<button
								type="button"
								className="book is-quiet"
								disabled={listedRescue?.kind === 'loading'}
								onClick={() => { void runRescue(rerouteIndex, bookedLegs) }}
							>
								{listedRescue?.kind === 'loading' ? 'Suche \u2026' : 'Andere Alternative w\u00e4hlen'}
							</button>
						)}
					</section>
				)}

				{listedRescue?.kind === 'done' && bookedFinalLeg && (
					<Alternatives
						result={listedRescue.value}
						variant={listedVariant}
						station={listedStation}
						bookedArrival={bookedFinalLeg.arrival}
						followed={followedOption}
						delays={source?.table ?? null}
						scoreOf={scoreOf}
						firstClass={options.firstClass}
						onFollow={onTakeAlternative
							? option => onTakeAlternative(listedIndex, option.connection)
							: undefined}
						onRetry={() => { void runRescue(listedIndex, rerouted && bookedLegs ? bookedLegs : legs) }}
					/>
				)}

				{destinationDelay !== null && destinationDelay > 0 && !finalCancelled && progress.phase !== 'arrived' && (
					<p className="notice">
						<InfoIcon />
						{native
							? <>Ab +5 min meldet sich Bahnsparer von selbst &ndash; auch im Hintergrund.</>
							: <>Ab +5 min zeigt Bahnsparer die &Auml;nderung hier.</>}
					</p>
				)}

				{/* The missed transfer card already answers the ticket question
				    inline, so the notice would say it twice. */}
				{isZugbindungLifted(destinationDelay) && urgentTransfer?.tier !== 'missed' && (
					<p className="notice is-warn">
						<AlertIcon />
						<span>
							<strong>Zugbindung voraussichtlich aufgehoben.</strong>{' '}
							Mit zuggebundenem Ticket ist dann eine andere Verbindung m&ouml;glich.
						</span>
					</p>
				)}

				{activeRun && (
					<div className="jc-location">
						{locationLabel && <strong>{locationLabel}</strong>}
						<button type="button" className="jc-tool-button" onClick={() => setMapSelection({ index: progress.activeLegIndex, run: activeRun, receivedAt: runReceivedAt[progress.activeLegIndex] ?? null })}>
							<MapIcon />Meinen Zug auf der Karte ansehen
						</button>
					</div>
				)}

				{reminderControl}

				<div className="jc-tool-actions">
					{finalArrival && !finalCancelled && <button type="button" className="jc-tool-button" aria-live="polite" onClick={() => void sendArrival()}>
						<ShareIcon />{shareButtonLabel(arrivalShareOutcome, 'Ankunft teilen', 'Ankunft kopiert')}
					</button>}
					<button type="button" className="jc-tool-button" onClick={onClose}><ChevronIcon up />Einklappen</button>
				</div>

				{nextStops.length > 0 && (
					<section className="card jc-stops" aria-label="N&auml;chste Halte">
						<strong>N&auml;chste Halte</strong>
						<ul>
							{nextStops.map((stop, index) => (
								<li key={`${stop.name}-${index}`}>
									<span>{stop.name}</span>
									<span className="caption">
										{stop.time}
										{stop.platform && <> {'\u00b7'} Gl. {stop.platform}</>}
									</span>
								</li>
							))}
						</ul>
					</section>
				)}

				<div className="jc-tools">
				{(sequence && boardingLeg || reservationLabel) && (
					<details className="jc-tool-disclosure">
						<summary><SeatIcon /><strong>Wagenreihung und Platz</strong><ChevronIcon /></summary>
						{reservationLabel && <p className="jc-tool-content">{reservationLabel}</p>}
						{sequence && boardingLeg && <WagonCard sequence={sequence} line={boardingLeg.line} firstClass={options.firstClass} />}
					</details>
				)}

				<details className="jc-tool-disclosure jc-legs-disclosure">
					<summary>
						<TrainIcon /><strong>Alle Z&uuml;ge und Gleise</strong>
						<span className="caption">{legs.length} {legs.length === 1 ? 'Zug' : 'Z\u00fcge'}</span><ChevronIcon />
					</summary>
					<ol className="jc-legs">
						{legs.map((leg, i) => {
							const dep = delays[i]?.departureDelayMin ?? 0
							const arr = delays[i]?.arrivalDelayMin ?? 0
							const current = (progress.phase === 'riding' || progress.phase === 'before') && progress.activeLegIndex === i
							const transferIndex = transfers.findIndex(one => one.fromLegIndex === i)
							const fromStop = stopOf(runs[i], leg.from)
							const toStop = stopOf(runs[i], leg.to)
							const fromPlatform = fromStop?.platformActual ?? fromStop?.platform ?? leg.fromPlatformActual ?? leg.fromPlatform
							const toPlatform = toStop?.platformActual ?? toStop?.platform ?? leg.toPlatformActual ?? leg.toPlatform
							const fromChanged = !!fromStop?.platformActual && fromStop.platformActual !== fromStop.platform
							const toChanged = !!toStop?.platformActual && toStop.platformActual !== toStop.platform
							const unreachable = transfers.find(one => one.fromLegIndex === i - 1)?.tier === 'missed'
							return (
								<li key={`${leg.line}-${i}`}>
									<div className={`jc-leg${current ? ' is-current' : ''}`}>
										<span className={`jc-line${unreachable ? ' is-unreachable' : ''}`}>{leg.line}</span>
										<div className="jc-leg-body">
											<p className="jc-stop">
												<span className="jc-time">
													<span className={dep ? 'jc-planned' : ''}>{hhmm(leg.departure)}</span>
													{dep ? <span>{shift(leg.departure, dep)}</span> : null}
												</span>
												{leg.from}
												{fromPlatform && (
													<span className={`jc-gleis${fromChanged ? ' is-changed' : ''}`}>
														Gl. {fromPlatform}
														{fromChanged && fromStop?.platform && (
															<span className="jc-gleis-was"> (statt {fromStop.platform})</span>
														)}
													</span>
												)}
												<DelayChip min={dep} />
											</p>
											<p className="jc-stop">
												<span className="jc-time">
													<span className={arr ? 'jc-planned' : ''}>{hhmm(leg.arrival)}</span>
													{arr ? <span>{shift(leg.arrival, arr)}</span> : null}
												</span>
												{leg.to}
												{toPlatform && (
													<span className={`jc-gleis${toChanged ? ' is-changed' : ''}`}>
														Gl. {toPlatform}
														{toChanged && toStop?.platform && (
															<span className="jc-gleis-was"> (statt {toStop.platform})</span>
														)}
													</span>
												)}
												<DelayChip min={arr} />
											</p>
											{unreachable && (
												<p className="caption jc-leg-unreachable">
													Dein gebuchter Zug &middot; nach aktuellem Stand nicht erreichbar.
												</p>
											)}
										</div>
									</div>
									{transferIndex >= 0 && transferIndex !== currentTransferIndex && transferCard(transferIndex, false)}
								</li>
							)
						})}
					</ol>
				</details>

				{activeRun && (
					<details className="jc-tool-disclosure jc-route-disclosure">
						<summary>
							<MapIcon /><strong className="is-closed">{'Strecken\u00adverlauf anzeigen'}</strong>
							<strong className="is-open">{'Strecken\u00adverlauf ausblenden'}</strong><ChevronIcon />
						</summary>
						<RouteMap run={activeRun} currentIndex={activeStopIndex} />
					</details>
				)}

				</div>

				{liveTerm && (updatedAt && !liveAnswered
					? <p className="caption jc-note">Keine neuen Live-Daten &middot; letzter Stand {updatedAt}.</p>
					: updatedAt
					? (
						<p className="caption jc-note">
								Stand {updatedAt} &middot; {nearTerm ? <>alle 30&#8239;s</> : <>alle 5 Minuten</>}
								{' \u00b7 '}DB-Live-Zeiten ohne Gew&auml;hr {'\u00b7'} Ankunft danach erfasst
						</p>
					)
					: refreshed
						? (
							/*
							 * Never blame DB for a question the app did not ask. The
							 * departure board only reaches about an hour ahead
							 * (measured 2026-09-01), so further out the honest
							 * sentence names when live times start.
							 */
							<p className="caption jc-note">
								{nearTerm
									? <>F&uuml;r diesen Zug liegen bei DB noch keine Live-Daten vor. Die App pr&uuml;ft alle 30&#8239;s erneut.</>
									: <>Live-Zeiten erscheinen etwa eine Stunde vor der Abfahrt. Bis dahin gilt der Fahrplan.</>}
							</p>
						)
						: <p className="caption jc-note">Live-Daten werden geladen &hellip;</p>)}
			</div>
		</div>
		{reminderSheet}
		</>
	)
}
