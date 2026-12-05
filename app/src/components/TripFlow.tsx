import { useCallback, useEffect, useMemo, useState, type ReactNode, type RefObject } from 'react'
import { DayResults } from './DayResults.js'
export { DayHead } from './DayHead.js'
import { ConnectionPicker, type PickerSort } from './ConnectionPicker.js'
import { TripPairs } from './TripPairs.js'
import { TripSummary, type SummaryLeg } from './TripSummary.js'
import { NamedDayWatch, type WatchDay } from './WatchCta.js'
import { InfoIcon } from './Icons.js'
import { weakestLeg } from './ConnectionRow.js'
import { useScoreSource } from './TripPanels.js'
import { ALL_WEEKDAYS, daysBetween, todayInBerlin, weekdayIndex } from '../lib/calendar.js'
import type { ComparisonRange } from '../lib/day-view.js'
import type { DayViewPreference } from '../lib/settings.js'
import type { ComparisonLoadStatus } from './useDayComparison.js'
import { naiveTotal } from '../lib/return-trip.js'
import { cheapestUnderFilters, filterConnections, formatEuro } from '../lib/filters.js'
import { shortDate } from '../lib/labels.js'
import {
	connectionMatchesHiddenOperator, filterHiddenOperatorIntervals,
} from '../lib/operator-registry.js'
import type { DbApi } from '../lib/db-api.js'
import type { VendoApi } from '../lib/db-vendo.js'
import type { OperatorProvider, OperatorTrip } from '../lib/operators.js'
import type { ReservationProviderRegistry } from '../lib/reservation-provider-registry.js'
import type { SellerQuoteRegistry } from '../lib/seller-registry.js'
import type {
	CalendarCell, Connection, FareFilters, FareInterval, FareOptions, Station,
} from '../lib/types.js'

/**
 * A trip, one question at a time, ending where it is booked.
 *
 * The flow walks the step rail the whole Suche tab shares. Day and train are
 * separate questions on separate screens when the traveller is flexible - a
 * calendar with a connection list underneath answered both at once and read
 * as neither. For a round trip the Tag and Zug steps run once per direction,
 * with a banner naming the leg, before the one summary where anything is
 * booked. A fixed date omits the day question because the form already answered
 * it. A one-way search walks the same path with one leg.
 */

type LegKey = 'outbound' | 'inbound'

/** One direction as the flow sees it: its route, its grid, its messages. */
export interface FlowLeg {
	key: LegKey
	origin: Station
	destination: Station
	cells: CalendarCell[]
	/** DB's own explanations for this direction, which differ per leg. */
	messages: string[]
	/** The travel day this leg was about, for a "Fester Termin" search. */
	namedDay?: string
	/** Days that already carry a watch of their own on this leg's route. */
	watchedDays: Set<string>
	/**
	 * The same leg to or from the SECOND station the traveller named.
	 *
	 * Absent for the overwhelming majority of searches. Present, the day's list
	 * spends one request on it and offers its cheapest connection as one row -
	 * the calendar is deliberately NOT scanned twice (bahnsparer-db-api.md).
	 */
	alternative?: { origin: Station, destination: Station }
	/**
	 * The cheapest complete independently discovered fare for each day, but
	 * only when it beats DB or DB has no complete fare.
	 */
	operatorFares?: Record<string, OperatorTrip>
	/** Search-local day comparison state; absent for old/fixed-date callers. */
	range?: ComparisonRange
	weekdays?: readonly number[]
}

/** What one flow step asks: a travel day, its trains, or the final overview. */
export interface FlowStepRef {
	kind: 'day' | 'zug' | 'summary'
	legIndex: number
}

/**
 * The step list for a search: unanswered Tag questions, Zug per leg, summary.
 *
 * Exported so the app can map the compact rail onto the flow's finer leg steps.
 * The rail shows "Tag" once when at least one leg still has a day question.
 */
export const flowStepsOf = (legCount: number, namedDays: readonly boolean[] = []): FlowStepRef[] => [
	...Array.from({ length: legCount }, (_, index) => [
		...(namedDays[index] ? [] : [{ kind: 'day' as const, legIndex: index }]),
		{ kind: 'zug' as const, legIndex: index },
	]).flat(),
	{ kind: 'summary' as const, legIndex: legCount - 1 },
]

/**
 * Whether the calendar and the connection list share the screen (2026-08
 * design, D1): from 64 rem the Tag and Zug questions of one leg render side
 * by side. Below that they stay sequential steps.
 */
const WIDE_QUERY = '(min-width: 64rem)'
const useWideLayout = (): boolean => {
	const [wide, setWide] = useState(() =>
		typeof matchMedia === 'function' && matchMedia(WIDE_QUERY).matches)
	useEffect(() => {
		if (typeof matchMedia !== 'function') return
		const query = matchMedia(WIDE_QUERY)
		const update = (): void => setWide(query.matches)
		update()
		query.addEventListener('change', update)
		return () => query.removeEventListener('change', update)
	}, [])
	return wide
}

/** The rail stage (1 Tag, 2 Zug, 3 Buchen) a flow step belongs to. */
export const stageOfStep = (ref: FlowStepRef): 1 | 2 | 3 =>
	ref.kind === 'day' ? 1 : ref.kind === 'zug' ? 2 : 3

/** The cheapest priced day of a leg, ignoring days it may not use. */
const cheapestDay = (
	cells: CalendarCell[],
	providerFares: Record<string, OperatorTrip> = {},
	minDay?: string,
): string | undefined => {
	let best: { isoDay: string, price: number } | null = null
	for (const cell of cells) {
		const provider = providerFares[cell.isoDay]
		const price = provider && (cell.partial || typeof cell.price !== 'number' || provider.price < cell.price) ? provider.price : cell.price
		if (cell.past || cell.skipped || (!provider && cell.partial) || typeof price !== 'number') continue
		if (minDay !== undefined && cell.isoDay < minDay) continue
		if (best === null || price < best.price) best = { isoDay: cell.isoDay, price }
	}
	return best?.isoDay
}

const cellsWithProviderFares = (leg: FlowLeg): CalendarCell[] => leg.cells.map(cell => {
	const provider = leg.operatorFares?.[cell.isoDay]
	return provider && !cell.past && !cell.skipped &&
		(cell.partial || typeof cell.price !== 'number' || provider.price < cell.price) ? {
		...cell,
		price: provider.price,
		partial: false,
		durationMs: provider.durationMs,
		changes: provider.changes,
	} : cell
})

/** A fixed date whose DB response contains neither a price nor a connection. */
const FixedDayEmpty = ({ leg, onEditSearch, onWatch }: {
	leg: FlowLeg
	onEditSearch: () => void
	/**
	 * Watch this day for its first fare (7a, 2026-09-18). Handed in only where
	 * checks run in the background and the day still lies ahead; a day without
	 * a price is a dead end only if the single way out is back to the form.
	 */
	onWatch?: (() => void) | undefined
}) => (
	<section className="fixed-day-empty" aria-labelledby="fixed-day-empty-title">
		<h3 id="fixed-day-empty-title">Keine Preise f&uuml;r diesen Reisetag</h3>
		{leg.messages.length > 0
			? leg.messages.map(message => (
				<p key={message} className="notice"><InfoIcon /> {message}</p>
			))
			: (
				<p className="notice">
					<InfoIcon /> DB liefert f&uuml;r diesen Reisetag keinen Preis f&uuml;r diese Strecke.
				</p>
			)}
		<p className="muted">
			Start, Ziel oder Datum pr&uuml;fen. Bei Bus und Tram kann eine Suche ab dem n&auml;chsten Bahnhof helfen.
		</p>
		<button type="button" className="is-primary is-block" onClick={onEditSearch}>
			Suche &auml;ndern
		</button>
		{leg.namedDay && leg.watchedDays.has(leg.namedDay)
			? <p className="caption fixed-day-empty-watch">Dieser Tag wird beobachtet. Du findest den Preisalarm unter Preise.</p>
			: onWatch && (
				<>
					<button type="button" className="is-block" onClick={onWatch}>Diesen Tag beobachten</button>
					{/* No promise about when: background checks have no fixed schedule. */}
					<p className="caption fixed-day-empty-watch">Bahnsparer meldet den ersten Preis, den eine Pr&uuml;fung findet.</p>
				</>
			)}
	</section>
)

export const TripFlow = ({
	legs, api, vendoApi, operators, options, compareFirstClass, filters, ownsDeutschlandTicket,
	reservationRegistry, sellerRegistry,
	step, onStep, onWatchDay, onUnwatchDay, onTrackJourney, onUntrackJourney, onTrackedFare, trackedKeys, watchOffer,
	onFilters, onEditSearch, watchFilterNote, native = false, sectionRef,
	sort, onSort, reviewMilestoneId, onReviewMilestone, initialDayView = 'calendar', onDayWeekdays,
	onLoadDays, dayLoadStatus, dayLoadBusy = false, dayHorizon = null,
}: {
	/** One leg for a one-way search, two for a round trip, in travel order. */
	legs: FlowLeg[]
	api: DbApi
	/** Vendo client, so the summary's journey companion can resolve live delays. */
	vendoApi: VendoApi
	operators: OperatorProvider[]
	reservationRegistry?: ReservationProviderRegistry
	sellerRegistry?: SellerQuoteRegistry
	options: FareOptions
	compareFirstClass: boolean
	filters: FareFilters
	ownsDeutschlandTicket: boolean
	/**
	 * Which step is on screen, owned by the app.
	 *
	 * Held outside this component for one reason: Android's hardware Back has to
	 * unwind the wizard before it leaves the app. With the step private, reaching
	 * the summary and pressing Back closed the app from what looks like the
	 * middle of a booking.
	 */
	step: number
	onStep: (step: number) => void
	/** Watch one travel day; the summary passes the limit its row was given. */
	onWatchDay: (leg: LegKey, isoDay: string, threshold?: number) => Promise<void> | void
	/** Takes back an alarm the summary's switch laid in this session. */
	onUnwatchDay?: (leg: LegKey, isoDay: string) => Promise<void> | void
	/** Start recording the chosen connection, so its real arrival is measured. */
	onTrackJourney?: (connection: Connection) => void
	/** Takes back a journey the summary's switch recorded in this session. */
	onUntrackJourney?: (connection: Connection) => void
	/** Stores the stated fare for a just-tracked, priceless connection. */
	onTrackedFare?: (connection: Connection, fare: number) => void
	/** Departure instants already tracked, so the button can say so. */
	trackedKeys?: string[]
	/**
	 * The price-watch offer for this search, rendered inside the flow rather
	 * than as a second card below it - so Zug and Buchen both carry the same
	 * next step instead of hiding it under the fold.
	 */
	watchOffer?: ReactNode
	/** Last day DB is currently selling, shown beside the calendar. */
	/** Enables the Zug step's filter sheet. */
	onFilters?: (next: FareFilters) => void
	/** The order the Zug list opens in, kept across days and searches. */
	sort?: PickerSort
	onSort?: (next: PickerSort) => void
	/** Opens the search form when a fixed date needs to change. */
	onEditSearch: () => void
	/** One sentence on which active filters a stored watch carries. */
	watchFilterNote?: string | null
	/** Android or iOS: the only platforms with background checks to promise. */
	native?: boolean
	/** The flow's own element, so the app can scroll each new step to the top. */
	sectionRef?: RefObject<HTMLElement | null>
	/** One search run, used to count a completed value moment only once. */
	reviewMilestoneId?: number
	onReviewMilestone?: (id: number) => void
	initialDayView?: DayViewPreference
	onDayWeekdays?: (leg: LegKey, weekdays: readonly number[]) => void
	onLoadDays?: (leg: LegKey, until: string, minDay?: string) => Promise<void>
	dayLoadStatus?: Partial<Record<LegKey, ComparisonLoadStatus>>
	dayLoadBusy?: boolean
	dayHorizon?: string | null
}) => {
	const roundTrip = legs.length > 1
	const wide = useWideLayout()
	const steps = useMemo(
		() => flowStepsOf(legs.length, legs.map(leg => leg.namedDay !== undefined)),
		[legs],
	)
	const summaryStep = steps.length - 1
	const current = steps[Math.min(step, summaryStep)]
	// Only what the traveller chose here. Everything else is derived, so a new
	// scan cannot leave the summary pointing at a day the grid no longer holds.
	const [pickedDay, setPickedDay] = useState<Partial<Record<LegKey, string>>>({})
	const [chosen, setChosen] = useState<Partial<Record<LegKey, Connection>>>({})
	/**
	 * The competing-operator departure chosen for a leg, when one was.
	 *
	 * Never set at the same time as `chosen` for the same leg - a leg is bought
	 * from one vendor or the other, and holding both would let the summary show
	 * a total nobody can pay in one checkout.
	 */
	const [chosenTrip, setChosenTrip] = useState<Partial<Record<LegKey, OperatorTrip>>>({})
	const [pickerAvailability, setPickerAvailability] = useState<{ key: string, available: boolean } | null>(null)
	const [pairsOpen, setPairsOpen] = useState(false)
	const [dayView, setDayView] = useState(initialDayView)
	const { table: delays } = useScoreSource()
	// One lookup for the whole flow, so a filter on punctuality means the same
	// thing here as it does in the list the traveller chose from.
	const punctualOf = useMemo(
		() => (connection: Connection): number | null => weakestLeg(connection, delays),
		[delays],
	)
	const visibleIntervals = useCallback((intervals: FareInterval[]): FareInterval[] =>
		filterHiddenOperatorIntervals(intervals, operators, filters.hiddenOperators),
	[operators, filters.hiddenOperators])

	const validPickedDay = (leg: FlowLeg): string | undefined => {
		const picked = pickedDay[leg.key]
		return leg.cells.some(cell => cell.isoDay === picked && !cell.past && !cell.skipped) ? picked : undefined
	}
	const outboundDay = validPickedDay(legs[0]) ?? legs[0].namedDay ?? cheapestDay(
		legs[0].cells, legs[0].operatorFares,
	)
	const inboundLeg = legs[1]
	const pickedInbound = inboundLeg ? validPickedDay(inboundLeg) : undefined
	const inboundDay = inboundLeg
		? (pickedInbound && (outboundDay === undefined || pickedInbound >= outboundDay) ? pickedInbound : undefined)
			?? inboundLeg.namedDay
			// Never before the outbound leaves: the default has to obey the same rule
			// the grid enforces one step later, or the summary opens on an impossible
			// trip.
			?? cheapestDay(inboundLeg.cells, inboundLeg.operatorFares, outboundDay)
		: undefined
	const dayOf = (key: LegKey): string | undefined => (key === 'inbound' ? inboundDay : outboundDay)

	const cellOf = (leg: FlowLeg): CalendarCell | undefined =>
		leg.cells.find(candidate => candidate.isoDay === dayOf(leg.key))

	/**
	 * Choosing a day drops the train chosen on the previous one.
	 *
	 * A connection belongs to its date - carrying it forward would show the
	 * summary an 08:14 departure under a day it does not run on, and book it.
	 */
	const chooseDay = useCallback((key: LegKey, isoDay: string): void => {
		setPickedDay(current => {
			const next = { ...current, [key]: isoDay }
			// A return that now falls before the outbound is no longer a choice the
			// traveller made; dropping it re-derives the cheapest legal day instead
			// of carrying an impossible pair into the summary.
			if (key === 'outbound' && next.inbound !== undefined && next.inbound < isoDay) delete next.inbound
			return next
		})
		setChosen(current => {
			const next = { ...current }
			delete next[key]
			// The return's train was chosen for a day that may no longer be the
			// return's day, so it goes with it.
			if (key === 'outbound') delete next.inbound
			return next
		})
		setChosenTrip(current => {
			const next = { ...current }
			delete next[key]
			if (key === 'outbound') delete next.inbound
			return next
		})
	}, [])

	/**
	 * Drops a chosen train the filters no longer allow.
	 *
	 * The picker does this for the leg on screen, but a choice made two steps ago
	 * belongs to an unmounted picker - and the filter bar stays reachable the
	 * whole time. Without this, tightening a filter on the summary leaves the
	 * booking link pointing at a train the traveller's own filters exclude.
	 */
	useEffect(() => {
		setChosen(current => {
			let changed = false
			const next = { ...current }
			for (const leg of legs) {
				const picked = next[leg.key]
				if (!picked) continue
				const day = leg.cells.find(candidate => candidate.isoDay === dayOf(leg.key))
				const intervals = day?.intervals ?? []
				/*
				 * D-Ticket rows are loaded by ConnectionPicker beside the calendar
				 * response, so the parent cell deliberately does not contain them.
				 * Include the chosen covered row while revalidating result-level
				 * filters; otherwise any harmless rerender replaces that explicit
				 * choice with the ordinary calendar fare before the overview opens.
				 * The picker still validates against its complete combined day list
				 * while mounted, and this copy keeps absolute and relative filters
				 * enforceable after it unmounts.
				 */
				/*
				 * A first-class row is loaded by ConnectionPicker from its own
				 * request and is not in the calendar cell either, for the same
				 * reason as the D-Ticket row below it. Without it here, choosing the
				 * day's cheapest first-class connection inside a second-class search
				 * survived exactly until the next rerender - it is not in the
				 * second-class intervals, so it read as "no longer on offer" and was
				 * silently replaced by the second-class recommendation.
				 */
				/*
				 * And a connection to the SECOND station the traveller named, for
				 * the third time the same reason: it comes from the picker's own
				 * request against a different route, so it is in no interval of this
				 * leg's cell. Without it here, choosing it survived until the next
				 * rerender and was replaced by the named station's recommendation -
				 * silently rebooking the traveller to the other town.
				 */
				/*
				 * And a day read from the fare cache, for the fourth time: its cell
				 * is a day summary without connection payloads (history.ts stores
				 * summaries only), so the picker loads the trains itself and none
				 * of them is in `intervals`. Without it here, any rebuild of
				 * `legs` - the watch reload on every app resume, a new price alert -
				 * read the chosen train as gone and Buchen fell back to "Keine
				 * einzelne Verbindung" (Pixel 7a, 2026-09-18).
				 */
				const cellHasTrains = intervals.some(interval => interval.connections.length > 0)
				const separatelyLoaded = !cellHasTrains ||
					picked.deutschlandTicketCovered === true ||
					picked.firstClass === true ||
					picked.endpoints !== undefined
				const candidates = separatelyLoaded
					? [...intervals, {
						from: picked.departure,
						to: picked.arrival,
						price: picked.price,
						isBest: false,
						partial: picked.hasPartialPrice,
						connections: [picked],
					}]
					: intervals
				const allowed = filterConnections(
					// The class the FARE was quoted for, so an occupancy filter reads
					// the same figure the row it is filtering was labelled with.
					visibleIntervals(candidates), filters,
					picked.firstClass === true || options.firstClass, punctualOf,
				)
				if (allowed.includes(picked)) continue
				changed = true
				// Replaced rather than merely dropped: the picker re-derives a default
				// for the leg on screen, but a leg two steps back has no picker mounted
				// and the summary would fall back to a whole-day link for a day the
				// traveller had already chosen a train on.
				const best = cheapestUnderFilters(
					visibleIntervals(day?.intervals ?? []), filters, options.firstClass,
				)
				if (best?.connection) next[leg.key] = best.connection
				else delete next[leg.key]
			}
			return changed ? next : current
		})
	}, [legs, filters, options.firstClass, punctualOf, outboundDay, inboundDay, visibleIntervals])

	/**
	 * A provider excluded after its train was chosen must also leave the summary.
	 *
	 * The provider picker for an earlier step is unmounted, so it cannot clear its
	 * own selection. Replace it with the best DB connection for the same day when
	 * one exists; otherwise leave the leg unchosen rather than booking a provider
	 * the traveller explicitly excluded.
	 */
	useEffect(() => {
		const excluded = legs.filter(leg => {
			const trip = chosenTrip[leg.key]
			return trip !== undefined && filters.hiddenOperators.includes(trip.providerId)
		})
		if (excluded.length === 0) return

		setChosenTrip(current => {
			const next = { ...current }
			for (const leg of excluded) delete next[leg.key]
			return next
		})
		setChosen(current => {
			const next = { ...current }
			for (const leg of excluded) {
				const day = leg.cells.find(candidate => candidate.isoDay === dayOf(leg.key))
				const best = cheapestUnderFilters(
					visibleIntervals(day?.intervals ?? []), filters, options.firstClass,
				)
				if (best?.connection) next[leg.key] = best.connection
				else delete next[leg.key]
			}
			return next
		})
	}, [chosenTrip, filters, legs, options.firstClass, outboundDay, inboundDay, visibleIntervals])

	const chooseConnection = useCallback((key: LegKey, connection: Connection | null): void => {
		setChosen(current => {
			if (connection === null) {
				const next = { ...current }
				delete next[key]
				return next
			}
			return { ...current, [key]: connection }
		})
		// Choosing a DB train un-chooses the competing one for this leg, or the
		// summary would carry two answers to one question.
		if (connection !== null) {
			setChosenTrip(current => {
				const next = { ...current }
				delete next[key]
				return next
			})
		}
	}, [])

	const chooseTrip = useCallback((key: LegKey, trip: OperatorTrip | null): void => {
		setChosenTrip(current => {
			if (trip === null) {
				const next = { ...current }
				delete next[key]
				return next
			}
			return { ...current, [key]: trip }
		})
		if (trip !== null) {
			setChosen(current => {
				const next = { ...current }
				delete next[key]
				return next
			})
		}
	}, [])

	const goTo = (next: number): void => {
		onStep(next)
	}

	/**
	 * Side by side, one leg's Tag and Zug are one screen (2026-08 design, D1).
	 * The DAY step is that screen; a Zug step that follows a day step folds
	 * back onto it. Only ever backwards, so Android Back never bounces forward.
	 */
	const previous = step > 0 ? steps[step - 1] : undefined
	const combined = wide && current.kind === 'day'
	useEffect(() => {
		if (wide && current.kind === 'zug' && previous?.kind === 'day' && previous.legIndex === current.legIndex) {
			onStep(step - 1)
		}
	}, [wide, current, previous, step, onStep])

	const summaryLegs = useMemo((): SummaryLeg[] => legs.map(leg => {
		const isoDay = dayOf(leg.key)
		const cell = leg.cells.find(candidate => candidate.isoDay === isoDay)
		const picked = chosen[leg.key] ?? null
		const intervals = visibleIntervals(cell?.intervals ?? [])
		const best = cheapestUnderFilters(intervals, filters, options.firstClass)
		const connection = picked !== null &&
			!connectionMatchesHiddenOperator(picked, operators, filters.hiddenOperators)
			? picked
			: best?.connection ?? null
		/*
		 * The stations the chosen connection was actually priced between.
		 *
		 * Resolved HERE, once, rather than at each of the summary's own uses:
		 * the booking link, the split check, the operator comparison and the
		 * journey it can track all read these two fields, and every one of them
		 * has to be about the journey the traveller picked. Absent - which is
		 * every search naming one station - this is the leg's own pair.
		 */
		const booked = connection?.endpoints ?? { origin: leg.origin, destination: leg.destination }
		return {
			key: leg.key,
			origin: booked.origin,
			destination: booked.destination,
			isoDay: isoDay ?? '',
			connection,
			operatorTrip: chosenTrip[leg.key],
			dayPrice: best?.price ?? (cell?.fromCache && filters.hiddenOperators.length === 0 &&
				typeof cell.price === 'number' ? cell.price : null),
		}
	}), [
		legs, chosen, chosenTrip, outboundDay, inboundDay, filters, operators, visibleIntervals,
	])
	const reviewableSummary = summaryLegs.length > 0 && summaryLegs.every(leg =>
		leg.isoDay !== '' && (leg.operatorTrip !== undefined || (
			leg.connection !== null && leg.connection.price !== null && !leg.connection.hasPartialPrice
		)))
	useEffect(() => {
		if (current.kind !== 'summary' || !reviewableSummary ||
			reviewMilestoneId === undefined || !onReviewMilestone) return
		const timer = setTimeout(() => {
			// A dialog opened during the pause owns attention; a later completed
			// search is a better rating moment than competing with it.
			if (document.querySelector('dialog[open]')) return
			onReviewMilestone(reviewMilestoneId)
		}, 2_000)
		return () => clearTimeout(timer)
	}, [current.kind, onReviewMilestone, reviewMilestoneId, reviewableSummary])

	const naive = useMemo(
		() => (roundTrip
			? naiveTotal(cellsWithProviderFares(legs[0]), cellsWithProviderFares(legs[1]))
			: null),
		[roundTrip, legs],
	)
	/**
	 * What the two CHOSEN DAYS cost at their own cheapest, which is the only
	 * figure comparable with `naiveTotal`.
	 *
	 * Not the chosen trains: picking a dearer departure raises that sum above the
	 * naive one without the trip order having anything to do with it, and the
	 * note underneath would then blame a chronology problem that does not exist.
	 */
	const pairedDayTotal = summaryLegs.every(leg => typeof leg.dayPrice === 'number')
		? summaryLegs.reduce((sum, leg) => sum + (leg.dayPrice as number), 0)
		: null

	const currentLeg = current.kind === 'summary' ? undefined : legs[current.legIndex]
	const currentDay = currentLeg ? dayOf(currentLeg.key) : undefined
	const currentCell = currentLeg ? cellOf(currentLeg) : undefined
	const currentRange = currentLeg?.range ?? {
		from: currentLeg?.cells.find(cell => !cell.past)?.isoDay ?? todayInBerlin(),
		until: currentLeg?.cells.filter(cell => !cell.past).at(-1)?.isoDay ?? todayInBerlin(),
	}
	const currentProviderFare = currentLeg && currentDay
		? currentLeg.operatorFares?.[currentDay] ?? null
		: null
	const fixedDayUnavailable = current.kind === 'zug' &&
		currentLeg?.namedDay !== undefined &&
		currentCell !== undefined && !currentCell.past &&
		typeof currentCell.price !== 'number' && currentProviderFare === null &&
		currentCell.fareUnavailable !== true &&
		currentCell.fromCache !== true
	/**
	 * The day has a fare but no train this leg may take.
	 *
	 * The case that makes it real: an overnight outbound arrives on the NEXT day,
	 * so a return dated that same day passes the day rule while every one of its
	 * departures is still before the traveller lands. Advancing then priced a
	 * trip nobody can take, and the summary fell back to a whole-day booking link
	 * for it. It also covers a day whose every connection a filter excluded.
	 */
	const notBefore = currentLeg?.key === 'inbound'
		? (chosen.outbound?.arrival ?? chosenTrip.outbound?.arrival)
		: undefined
	const earliest = notBefore === undefined ? null : new Date(notBefore).getTime()
	const pickerKey = `${currentLeg?.key}-${currentDay}-${notBefore ?? ''}`
	const onPickerAvailability = useCallback((available: boolean): void => {
		setPickerAvailability(previous => previous?.key === pickerKey && previous.available === available
			? previous : { key: pickerKey, available })
	}, [pickerKey])
	const stuckInCalendar = currentLeg !== undefined &&
		currentProviderFare === null &&
		typeof currentCell?.price === 'number' &&
		// A cached day has prices but no trains until its one request lands;
		// judging it now would call every restored day unbookable.
		currentCell.fromCache !== true &&
		filterConnections(
			visibleIntervals(currentCell.intervals ?? []), filters, options.firstClass, punctualOf,
		).every(connection =>
			(earliest !== null && new Date(connection.departure).getTime() < earliest))
	// The picker also knows refreshed days and separately loaded provider,
	// D-Ticket and class comparisons, which are absent from the calendar cell.
	const currentChoice = currentLeg ? chosen[currentLeg.key] ?? chosenTrip[currentLeg.key] : undefined
	const stuck = earliest !== null && pickerAvailability?.key === pickerKey
		? !pickerAvailability.available || !currentChoice ||
			new Date(currentChoice.departure).getTime() < earliest
		: stuckInCalendar

	// Side by side, the day's forward action skips the Zug step it already shows.
	const forwardStep = Math.min(step + (combined ? 2 : 1), summaryStep)
	const next = steps[forwardStep]
	const forwardLabel = current.kind === 'day' && !combined
		? currentDay === undefined
			? 'W\u00e4hle einen Reisetag'
			: `Verbindungen am ${shortDate(currentDay)} zeigen`
		: next.kind !== 'summary' && next.legIndex !== current.legIndex
			? 'Weiter zur R\u00fcckfahrt'
			: <>Weiter zur &Uuml;bersicht</>
	const showsTrains = current.kind === 'zug' || combined

	/** The chosen days as the summary offers to watch them (2026-08 design, P8). */
	const watchDays: WatchDay[] = summaryLegs.map(leg => ({
		leg: leg.key,
		isoDay: leg.isoDay,
		price: leg.dayPrice ?? leg.connection?.price ?? null,
		from: leg.origin.name,
		to: leg.destination.name,
		watched: legs.find(one => one.key === leg.key)?.watchedDays.has(leg.isoDay) ?? false,
	}))

	return (
		<>
		{/*
		  * No card around the steps (2026-09-05 audit, 1b): the day head, the
		  * sort row, the bands and the connection cards sit directly on the
		  * page. Each step names its direction and route itself, once.
		  */}
		<section
			ref={sectionRef}
			className={`trip-flow${combined ? ' is-wide' : ''}`}
			aria-label="Suchergebnis"
		>
			{current.kind !== 'summary' && currentLeg && (
				<>
					<div className={combined ? 'flow-wide' : undefined}>
						{current.kind === 'day' && (
							<div className="flow-wide-day">
								<DayResults
									origin={currentLeg.origin.name}
									destination={currentLeg.destination.name}
									direction={roundTrip ? currentLeg.key === 'outbound' ? 'Hinfahrt' : 'R\u00fcckfahrt' : null}
									range={currentRange}
									cells={currentLeg.cells}
									alternative={currentLeg.alternative ? (currentLeg.key === 'inbound' ? currentLeg.alternative.origin.name : currentLeg.alternative.destination.name) : null}
									view={dayView}
									onView={setDayView}
									weekdays={currentLeg.weekdays ?? ALL_WEEKDAYS}
									onWeekdays={weekdays => {
										if (currentDay && !weekdays.includes(weekdayIndex(currentDay))) {
											setPickedDay(previous => {
												const next = { ...previous }
												delete next[currentLeg.key]
												return next
											})
											setChosen(previous => {
												const next = { ...previous }
												delete next[currentLeg.key]
												if (currentLeg.key === 'outbound') delete next.inbound
												return next
											})
											setChosenTrip(previous => {
												const next = { ...previous }
													delete next[currentLeg.key]
												if (currentLeg.key === 'outbound') delete next.inbound
												return next
											})
										}
										onDayWeekdays?.(currentLeg.key, weekdays)
									}}
									{...(onLoadDays ? { onLoad: (until: string, minDay?: string) => onLoadDays(currentLeg.key, until, minDay) } : {})}
									horizon={dayHorizon}
									busy={dayLoadBusy}
									{...(dayLoadStatus?.[currentLeg.key] ? { loadStatus: dayLoadStatus[currentLeg.key] } : {})}
									{...(currentLeg.operatorFares ? { operatorFares: currentLeg.operatorFares } : {})}
									day={currentDay}
									{...(currentLeg.key === 'inbound' && outboundDay ? { minDay: outboundDay } : {})}
									options={options}
									operators={operators}
									onPickDay={isoDay => chooseDay(currentLeg.key, isoDay)}
									// Side by side the offer stays in the calendar column; on a
									// phone it follows the primary action below (2026-09, 9b).
									{...(watchOffer ? { watchOffer } : {})}
								/>
							</div>
						)}

						{showsTrains && (
							<div className="flow-wide-trains">
								{fixedDayUnavailable
									? (
									<FixedDayEmpty
										leg={currentLeg}
										onEditSearch={onEditSearch}
										onWatch={native && currentLeg.namedDay && currentLeg.namedDay > todayInBerlin()
											? () => { void onWatchDay(currentLeg.key, currentLeg.namedDay as string) }
											: undefined}
									/>
								)
									: currentCell && !currentCell.past &&
								(typeof currentCell.price === 'number' || currentProviderFare !== null ||
									currentCell.fromCache === true || currentCell.fareUnavailable === true)
									? (
										<ConnectionPicker
											// Per day: the picker holds the day's own async state (loaded
											// connections, fare ladders). Without a remount, choosing a second
											// day would show the first day's answers under the new date.
											key={`${currentLeg.key}-${currentCell.isoDay}`}
											cell={currentCell}
											api={api}
											origin={currentLeg.origin}
											destination={currentLeg.destination}
											{...(currentLeg.alternative ? { alternative: currentLeg.alternative } : {})}
											filters={filters}
											options={options}
											compareFirstClass={compareFirstClass}
											ownsDeutschlandTicket={ownsDeutschlandTicket}
											selected={chosen[currentLeg.key] ?? null}
											selectedTrip={chosenTrip[currentLeg.key] ?? null}
											watched={currentLeg.watchedDays.has(currentCell.isoDay)}
											offerWatch={currentCell.isoDay !== currentLeg.namedDay}
											hideTitle
											{...(roundTrip ? { direction: currentLeg.key } : {})}
											{...(notBefore ? { notBefore } : {})}
											{...(onFilters ? { onFilters } : {})}
											{...(sort ? { sort } : {})}
											{...(onSort ? { onSort } : {})}
											editDayLabel={currentLeg.namedDay ? 'Datum \u00e4ndern' : 'Tag \u00e4ndern'}
											// Side by side the calendar is already on screen, so only a fixed
											// date keeps an edit action; a day is changed in the grid.
											{...(combined && !currentLeg.namedDay ? {} : {
												onEditDay: currentLeg.namedDay ? onEditSearch : () => goTo(Math.max(0, step - 1)),
											})}
											onSelect={connection => chooseConnection(currentLeg.key, connection)}
											onSelectTrip={trip => chooseTrip(currentLeg.key, trip)}
											{...(notBefore ? { onAvailability: onPickerAvailability } : {})}
											operators={operators}
											onWatchDay={isoDay => onWatchDay(currentLeg.key, isoDay)}
										/>
									)
									: (
										<p className="muted">
											W&auml;hle zuerst einen Tag mit Preis. Dann siehst du die Verbindungen.
										</p>
									)}
							</div>
						)}
					</div>
				</>
			)}

			{current.kind === 'zug' && watchOffer && (
				<section className="trip-follow">
					{watchOffer}
				</section>
			)}

			{current.kind === 'summary' && (
				summaryLegs.some(leg => leg.isoDay === '')
					? (
						<p className="muted">
							F&uuml;r diese Suche liegt noch kein Preis vor. Geh einen Schritt
							zur&uuml;ck und w&auml;hle einen Tag mit Preis.
						</p>
					)
					: (
						<>
							<TripSummary
								onTrackJourney={onTrackJourney}
								{...(onUntrackJourney ? { onUntrackJourney } : {})}
								onTrackedFare={onTrackedFare}
								trackedKeys={trackedKeys}
								watchOffer={(
									<NamedDayWatch
										days={watchDays}
										filterNote={watchFilterNote}
										native={native}
										schedule={native}
										title={null}
										onWatch={(day, threshold) => onWatchDay(day.leg, day.isoDay, threshold)}
										{...(onUnwatchDay ? { onUnwatch: (day: { leg: LegKey, isoDay: string }) => onUnwatchDay(day.leg, day.isoDay) } : {})}
									/>
								)}
								legs={summaryLegs}
								api={api}
								vendoApi={vendoApi}
								operators={operators}
								reservationRegistry={reservationRegistry}
								sellerRegistry={sellerRegistry}
								hiddenOperators={filters.hiddenOperators}
								options={options}
								ownsDeutschlandTicket={ownsDeutschlandTicket}
								nights={roundTrip && outboundDay && inboundDay
									? daysBetween(outboundDay, inboundDay)
									: null}
								onEdit={target => {
									// A flexible leg returns to its day; a fixed leg has no day
									// question and returns to its train list.
									const targetStep = steps.findIndex(ref => ref.legIndex === target)
									goTo(targetStep < 0 ? 0 : targetStep)
								}}
								/*
								 * After the trip and its follow-ups, before the foot: the
								 * traveller's own trip is the answer to the question they
								 * asked, and this is the check on it. It renders inside the
								 * summary so it stays above the sticky pay bar, not under it.
								 * Choosing a row is a real edit, so it lands them back on the
								 * outbound day step to pick trains for the new days - carrying
								 * the old ones forward would book a departure that does not
								 * run on the chosen date.
								 */
								pairs={roundTrip
									? (
										<>
											{/*
											  * Only worth saying when the pairing itself changed the
											  * answer - that is, when the two individually cheapest
											  * days are not a trip anyone can take.
											  */}
											{naive !== null && pairedDayTotal !== null && pairedDayTotal > naive + 0.01 && (
												<p className="caption">
													Die beiden einzeln g&uuml;nstigsten Tage k&auml;men auf {formatEuro(naive)} {'\u20ac'},
													dabei l&auml;ge die R&uuml;ckfahrt aber vor der Hinfahrt.
												</p>
											)}
											<details
												className="disclosure trip-pairs-disclosure"
												open={pairsOpen}
												onToggle={event => setPairsOpen(event.currentTarget.open)}
											>
												<summary>
													Andere Reisetage
													<span className="caption">G&uuml;nstige Kombinationen vergleichen</span>
												</summary>
												{pairsOpen && <TripPairs
													outbound={legs[0].cells}
													inbound={legs[1].cells}
													outboundDay={outboundDay}
													inboundDay={inboundDay}
													onPick={pair => {
														chooseDay('outbound', pair.outboundDay)
														chooseDay('inbound', pair.inboundDay)
														setPairsOpen(false)
														goTo(0)
													}}
												/>}
											</details>
										</>
									)
									: undefined}
							/>
						</>
					)
			)}

			{stuck && !(showsTrains && currentLeg?.key === 'inbound') && (
				<p className="notice is-warn">
					<InfoIcon />
						Keine passende Verbindung
						{currentLeg?.key === 'inbound' ? ' nach der Ankunft der Hinfahrt' : ' mit diesen Filtern'}.
						Anderen Tag w&auml;hlen.
				</p>
			)}

		</section>
		{/* Outside the card on purpose: a sticky element cannot leave its containing block, and when the card began near the fold the button was pinned to the card's top edge and hidden behind the tab bar (320 px, 200 % text). As a sibling, the scrolling column bounds it. */}
			{/*
			  * Forward only (2026-09-05 audit, 1b/2b): the step rail over the tab is
			  * the way back, so the bar carries one action and the summary none.
			  */}
			{current.kind !== 'summary' && !fixedDayUnavailable && (
				<div className="trip-nav">
					<button
						type="button"
						className="book"
						// Without a day there is nothing to carry forward. A stuck day
						// still opens its Zug step to explain the empty result, but
						// cannot carry an impossible trip into the summary.
						disabled={currentDay === undefined || (stuck && showsTrains)}
						onClick={() => goTo(forwardStep)}
					>
						{forwardLabel}
					</button>
				</div>
			)}
		</>
	)
}
