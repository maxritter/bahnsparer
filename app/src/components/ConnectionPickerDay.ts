import { useEffect, useMemo, useRef, useState, type DependencyList, type Dispatch, type SetStateAction } from 'react'
import type { DbApi } from '../lib/db-api.js'
import { isGermanBahnCard } from '../lib/fare-bahncard.js'
import { deutschlandTicketCanCover } from '../lib/dticket.js'
import { hasFlixLeg } from '../lib/flix-db-fares.js'
import type { ExistingTicket } from '../lib/journeys.js'
import type { OperatorTrip } from '../lib/operators.js'
import { foregroundPool } from '../lib/throttle.js'
import { allTravellersHaveDeutschlandTicket, hasDeutschlandTicket } from '../lib/types.js'
import type { CalendarCell, Connection, FareInterval, FareOptions, Station } from '../lib/types.js'
import { withDeferredFares } from './ConnectionPickerDays.js'
import {
	confirmedDeutschlandTicketIntervals, mergeDeutschlandTicketIntervals, retainCoveredSelection,
	retainsCoveredSelection,
} from './ConnectionPickerDticket.js'
import { settleWhileCurrent, useDayRequest } from './ConnectionPickerRequests.js'
import { errorOf, type Async } from './TripPanels.js'

const NO_INTERVALS: FareInterval[] = []

type LoadDay = (from: string, to: string, query: FareOptions) => Promise<FareInterval[]>

/** The comparison with the second station the traveller named, when they named one. */
export interface AlternativeDay {
	intervals: FareInterval[] | null
	loading: boolean
	error: boolean
	retry: () => void
}

export interface PickerDay {
	anyDeutschlandTicket: boolean
	allDeutschlandTicket: boolean
	hasBahnCard: boolean
	earliest: number | null
	usable: (connection: { departure: string }) => boolean
	needsDetail: boolean
	loading: boolean
	loadError: string | null
	baseIntervals: FareInterval[]
	intervals: FareInterval[]
	listIntervals: FareInterval[]
	dayCoveredByDeutschlandTicket: boolean
	dticketLoading: boolean
	deferredFares: Record<string, Async<number>>
	setDeferredFares: Dispatch<SetStateAction<Record<string, Async<number>>>>
	firstClass: { intervals: FareInterval[] | null, loading: boolean, failed: boolean, retry: () => void }
	paid: { intervals: FareInterval[] | null, loading: boolean, failed: boolean, retry: () => void }
	alternative: AlternativeDay
}

/** A first-class day's unknown totals, kept as explicitly unconfirmed quotes. */
const withUnconfirmedQuotes = (intervals: FareInterval[]): FareInterval[] => intervals.map(interval => ({
	...interval,
	connections: interval.connections.map(connection => connection.price === null &&
		typeof connection.fareQuotedPrice === 'number' && !hasFlixLeg(connection)
		? { ...connection, price: connection.fareQuotedPrice, firstClassFareChecked: false } : connection),
}))

/** Only the departures the cutoff still allows. */
const onlyUsable = (
	intervals: FareInterval[],
	usable: (connection: { departure: string }) => boolean,
): FareInterval[] => intervals.map(interval => ({
	...interval,
	connections: interval.connections.filter(usable),
}))

const keepsCoveredSelection = (anyDeutschlandTicket: boolean, selected: Connection | null): selected is Connection =>
	anyDeutschlandTicket && selected !== null && retainsCoveredSelection(selected)

/** The day with the D-Ticket probe's answer merged in, or confirmed on a D-Ticket-only day. */
const combinedDayIntervals = ({
	intervals, dticketIntervals, isoDay, options, anyDeutschlandTicket, allDeutschlandTicket, selected,
}: {
	intervals: FareInterval[]
	dticketIntervals: FareInterval[] | null
	isoDay: string
	options: FareOptions
	anyDeutschlandTicket: boolean
	allDeutschlandTicket: boolean
	selected: Connection | null
}): FareInterval[] => {
	if (options.deutschlandTicketOnly) {
		return confirmedDeutschlandTicketIntervals(intervals, allDeutschlandTicket, options.firstClass)
	}
	if (dticketIntervals) {
		return mergeDeutschlandTicketIntervals(intervals, dticketIntervals, isoDay, allDeutschlandTicket)
	}
	return keepsCoveredSelection(anyDeutschlandTicket, selected)
		? retainCoveredSelection(intervals, selected)
		: intervals
}

/** Compare instants across midnight and Berlin's repeated hour at DST end. */
const useDepartureCutoff = (notBefore: string | undefined): {
	earliest: number | null
	usable: (connection: { departure: string }) => boolean
} => {
	const earliest = notBefore === undefined ? null : new Date(notBefore).getTime()
	const usable = useMemo(() => (connection: { departure: string }): boolean =>
		earliest === null || new Date(connection.departure).getTime() >= earliest,
	[earliest])
	return { earliest, usable }
}

/** A day restored from the stored summary knows its prices but not its trains. */
const useDayDetail = (
	fromCache: boolean | undefined,
	load: () => Promise<FareInterval[]>,
	deps: DependencyList,
): { loaded: FareInterval[] | null, loading: boolean, loadError: string | null } => {
	const [loaded, setLoaded] = useState<FareInterval[] | null>(null)
	const [loading, setLoading] = useState(false)
	const [loadError, setLoadError] = useState<string | null>(null)
	useEffect(() => {
		if (fromCache !== true) {
			return
		}
		setLoading(true)
		setLoadError(null)
		return settleWhileCurrent(load(), {
			answer: setLoaded,
			failure: error => setLoadError(errorOf(error)),
			done: () => setLoading(false),
		})
		// The caller names what the request depends on; `load` is rebuilt each render.
	}, deps)
	return { loaded, loading, loadError }
}

/*
 * The second station's own day, and the whole cost of the feature.
 *
 * ONE request, spent here rather than in the calendar. Scanning both stations
 * doubles the leg count, and a 14-day round trip then asks ~57 questions in
 * one burst - the measured point where DB's token bucket empties and answers
 * 429 (bahnsparer-db-api.md). Asked when a day is OPENED, the same trade the
 * first-class comparison above makes, the traveller pays for the comparison
 * only on the days they are actually considering.
 */
const useAlternativeDay = (
	alternative: { origin: Station, destination: Station } | undefined,
	loadDay: LoadDay,
	api: DbApi,
	isoDay: string,
	options: FareOptions,
): AlternativeDay => {
	const [intervals, setIntervals] = useState<FareInterval[] | null>(null)
	const [loading, setLoading] = useState(false)
	const [error, setError] = useState(false)
	const [attempt, setAttempt] = useState(0)
	const alternativeOriginId = alternative?.origin.id
	const alternativeDestinationId = alternative?.destination.id
	/*
	 * What has already been asked, so the question is asked ONCE.
	 *
	 * A ref, for the same reason the fare ladder above uses one: a state check
	 * cannot stop a second run that reads the same snapshot, and React's own
	 * development double-invocation is exactly that. The whole case for pricing
	 * the second station per opened day rather than per calendar day is a
	 * request budget, so spending two requests where the design promises one
	 * would give the promise away.
	 */
	const asked = useRef<string | null>(null)
	useEffect(() => {
		/*
		 * This one ordinary request cannot prove what a Deutschlandticket covers.
		 * The comparison row therefore qualifies its fare as "ohne D-Ticket" and
		 * sends the traveller to the existing coverage check after selection.
		 */
		if (!alternativeOriginId || !alternativeDestinationId) {
			asked.current = null
			setIntervals(null)
			setError(false)
			setLoading(false)
			return
		}
		const asking = JSON.stringify([alternativeOriginId, alternativeDestinationId, isoDay, attempt, options])
		if (asked.current === asking) {
			return
		}
		asked.current = asking

		setIntervals(null)
		setError(false)
		setLoading(true)
		/*
		 * The answer is claimed by the ref rather than by a per-run `cancelled`
		 * flag. A teardown flag would be set by the very re-run the guard above
		 * suppresses, and would then throw away the one request in flight - the
		 * row rendered empty for a day it had already paid for.
		 */
		const ifStillAsking = (apply: () => void): void => {
			if (asked.current === asking) {
				apply()
			}
		}
		void loadDay(alternativeOriginId, alternativeDestinationId, options)
			.then(answer => ifStillAsking(() => setIntervals(answer)))
			.catch(() => ifStillAsking(() => setError(true)))
			.finally(() => ifStillAsking(() => setLoading(false)))
		// The two ids rather than the object: a parent that rebuilds the pair each
		// render would otherwise re-ask for the same day on every keystroke.
	}, [api, isoDay, attempt, alternativeOriginId, alternativeDestinationId, options])

	return { intervals, loading, error, retry: () => setAttempt(current => current + 1) }
}

/**
 * The opened day's own intervals and every optional request around them: the
 * day detail, the D-Ticket probe, the first-class and paid comparisons and the
 * second station.
 */
export const usePickerDay = ({
	cell, api, origin, destination, alternative, options, compareFirstClass, selected, selectedTrip,
	existingTicket, notBefore, onSelectTrip,
}: {
	cell: CalendarCell
	api: DbApi
	origin: Station
	destination: Station
	alternative?: { origin: Station, destination: Station }
	options: FareOptions
	compareFirstClass: boolean
	selected: Connection | null
	selectedTrip: OperatorTrip | null
	existingTicket?: ExistingTicket
	notBefore?: string
	onSelectTrip: (trip: OperatorTrip | null) => void
}): PickerDay => {
	const [firstClassAttempt, setFirstClassAttempt] = useState(0)
	/** Fares DB delivers only on request, by `deferredFareKey`; see `withDeferredFares`. */
	const [deferredFares, setDeferredFares] = useState<Record<string, Async<number>>>({})
	const [paidAttempt, setPaidAttempt] = useState(0)
	const anyDeutschlandTicket = hasDeutschlandTicket(options.travellers)
	const allDeutschlandTicket = allTravellersHaveDeutschlandTicket(options.travellers)
	const hasBahnCard = options.travellers.some(traveller => isGermanBahnCard(traveller.bahncard))
	/*
	 * An ICE-only search probes only the verified Rostock-Stralsund section.
	 *
	 * DB does not honour `nurDeutschlandTicketVerbindungen` against a product
	 * selection with nothing covered in it - it answers the same unpriced ICEs -
	 * and the guard below rejects every one. Sending it anyway was one wasted
	 * request per opened day, against the budget in `bahnsparer-db-api.md`.
	 */
	const probeDeutschlandTicket = !existingTicket && anyDeutschlandTicket &&
		deutschlandTicketCanCover(options.products, origin.id, destination.id)
	const probeRuns = probeDeutschlandTicket && !options.deutschlandTicketOnly

	const { earliest, usable } = useDepartureCutoff(notBefore)
	useEffect(() => {
		if (selectedTrip !== null && !usable(selectedTrip)) {
			onSelectTrip(null)
		}
	}, [onSelectTrip, selectedTrip, usable])

	// Through the session pool, like every other foreground request. These
	// three - the D-Ticket probe, the day detail and the first-class
	// comparison - used to go straight at DB, so opening a handful of days
	// spent requests the calendar's own backoff never saw.
	const dayIntervals: LoadDay = async (from, to, query) => {
		const day = await foregroundPool().run(() => api.bestPriceForDay(from, to, cell.isoDay, query))
		return day.intervals
	}
	const { intervals: dticketIntervals, loading: dticketLoading } = useDayRequest(
		probeRuns,
		() => dayIntervals(origin.id, destination.id, { ...options, deutschlandTicketOnly: true }),
		[probeDeutschlandTicket, api, cell.isoDay, destination.id, options, origin.id],
		{
			// True from the FIRST render whenever the probe will run: effects fire after
			// paint, so starting at false let the ordinary fares render for a frame and
			// then flip to 0,00 once the probe answered - the flicker a tester reported
			// on 2026-08-20. The strip and the list below hold back while this is true.
			initialLoading: probeRuns,
			emptyOnFailure: true,
		},
	)
	const { loaded, loading, loadError } = useDayDetail(
		cell.fromCache,
		() => dayIntervals(origin.id, destination.id, options),
		[api, cell.isoDay, cell.fromCache, origin.id, destination.id, options],
	)

	const needsDetail = cell.fromCache === true && loaded === null
	const suppliedIntervals = loaded ?? cell.intervals ?? NO_INTERVALS
	// An unknown calendar total must not remove the journey from the opened
	// day's existing tariff-verification flow. Its original amount remains an
	// explicitly unconfirmed quote until that flow establishes the whole ticket.
	const baseIntervals = useMemo(
		() => (options.firstClass ? withUnconfirmedQuotes(suppliedIntervals) : suppliedIntervals),
		[suppliedIntervals, options.firstClass],
	)
	/*
	 * The day as DB answered it, plus the fares DB only delivers on request.
	 * Everything below - the D-Ticket merge, filters, counts, marks - reads
	 * this list, so a night train that arrived without a price is one row
	 * throughout: "Preis wird geprueft" first, its fare once recon answered.
	 * A Deutschlandticket-only day prices nothing here; it has its own path.
	 */
	const intervals = useMemo(
		() => (options.deutschlandTicketOnly ? baseIntervals : withDeferredFares(baseIntervals, deferredFares)),
		[baseIntervals, deferredFares, options.deutschlandTicketOnly],
	)
	const combinedIntervals = useMemo(
		() => combinedDayIntervals({
			intervals, dticketIntervals, isoDay: cell.isoDay, options, anyDeutschlandTicket, allDeutschlandTicket, selected,
		}),
		[
			allDeutschlandTicket, anyDeutschlandTicket, cell.isoDay, dticketIntervals, intervals,
			options.deutschlandTicketOnly, options.firstClass, selected,
		],
	)
	const listIntervals = useMemo(
		() => (earliest === null ? combinedIntervals : onlyUsable(combinedIntervals, usable)),
		[combinedIntervals, earliest, usable],
	)
	/**
	 * Whether the probe confirmed cover anywhere on this day.
	 *
	 * This is what makes a Verkehrsverbund first-class supplement even possible,
	 * so it is what gates VERBUND_NOTE on the comparison row - a day with no
	 * covered connection has nothing the supplement could ride on.
	 */
	const dayCoveredByDeutschlandTicket = useMemo(
		() => listIntervals.some(interval =>
			interval.connections.some(connection => connection.deutschlandTicketCovered === true)),
		[listIntervals],
	)

	const firstClass = useDayRequest(
		compareFirstClass && !options.firstClass,
		() => dayIntervals(origin.id, destination.id, { ...options, firstClass: true, deutschlandTicketOnly: false }),
		[api, cell.isoDay, compareFirstClass, destination.id, firstClassAttempt, options, origin.id],
	)
	const paid = useDayRequest(
		options.deutschlandTicketOnly,
		() => dayIntervals(origin.id, destination.id, { ...options, firstClass: false, deutschlandTicketOnly: false }),
		[api, cell.isoDay, destination.id, options, origin.id, paidAttempt],
	)
	const alternativeDay = useAlternativeDay(alternative, dayIntervals, api, cell.isoDay, options)

	return {
		anyDeutschlandTicket,
		allDeutschlandTicket,
		hasBahnCard,
		earliest,
		usable,
		needsDetail,
		loading,
		loadError,
		baseIntervals,
		intervals,
		listIntervals,
		dayCoveredByDeutschlandTicket,
		dticketLoading,
		deferredFares,
		setDeferredFares,
		firstClass: { ...firstClass, retry: () => setFirstClassAttempt(current => current + 1) },
		paid: { ...paid, retry: () => setPaidAttempt(current => current + 1) },
		alternative: alternativeDay,
	}
}
