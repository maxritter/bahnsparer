import { useCallback, useMemo, useState, type ReactNode, type RefObject } from 'react'
export { DayHead } from './DayHead.js'
import type { PickerSort } from './ConnectionPicker.js'
import { weakestLeg } from './ConnectionRow.js'
import { useScoreSource } from './TripPanels.js'
import type { DayViewPreference } from '../lib/settings.js'
import type { ComparisonLoadStatus } from './useDayComparison.js'
import { naiveTotal } from '../lib/return-trip.js'
import { filterHiddenOperatorIntervals } from '../lib/operator-registry.js'
import type { DbApi } from '../lib/db-api.js'
import type { VendoApi } from '../lib/db-vendo.js'
import type { OperatorProvider } from '../lib/operators.js'
import type { ReservationProviderRegistry } from '../lib/reservation-provider-registry.js'
import type { SellerQuoteRegistry } from '../lib/seller-registry.js'
import type { Connection, FareFilters, FareInterval, FareOptions } from '../lib/types.js'
import { useTripChoices } from './TripFlowChoices.js'
import {
	currentStepOf, isFixedDayUnavailable, isPickerReady, isStuck, isStuckInCalendar, usePickerAvailability,
} from './TripFlowCurrent.js'
import { cellsWithProviderFares } from './TripFlowDays.js'
import { useReviewMilestone, useWideFold } from './TripFlowEffects.js'
import { useMediaQuery } from './useMediaQuery.js'
import { LegScreen, StuckNotice, TripNav, forwardLabelOf } from './TripFlowStage.js'
import { isReviewableSummary, summaryLegsOf } from './TripFlowSummary.js'
import { SummaryStep } from './TripFlowSummaryStep.js'
import { flowStepsOf, type FlowLeg, type LegKey } from './TripFlowTypes.js'

export { flowStepsOf, stageOfStep, type FlowLeg, type FlowStepRef } from './TripFlowTypes.js'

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

/**
 * Whether the calendar and the connection list share the screen (2026-08
 * design, D1): from 64 rem the Tag and Zug questions of one leg render side
 * by side. Below that they stay sequential steps.
 */
const WIDE_QUERY = '(min-width: 64rem)'

interface TripFlowProps {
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
}

export const TripFlow = (props: TripFlowProps) => {
	const {
		legs, step, onStep, options, filters, operators, watchOffer, sectionRef,
		native = false, initialDayView = 'calendar',
	} = props
	const roundTrip = legs.length > 1
	const wide = useMediaQuery(WIDE_QUERY)
	const steps = useMemo(
		() => flowStepsOf(legs.length, legs.map(leg => leg.namedDay !== undefined)),
		[legs],
	)
	const summaryStep = steps.length - 1
	const current = steps[Math.min(step, summaryStep)]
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
	const rules = { filters, firstClass: options.firstClass, visibleIntervals, punctualOf }
	const choices = useTripChoices(legs, rules)
	const { chosen, chosenTrip, outboundDay, inboundDay, dayOf } = choices

	const goTo = (next: number): void => {
		onStep(next)
	}

	const previous = step > 0 ? steps[step - 1] : undefined
	const combined = wide && current.kind === 'day'
	useWideFold({ wide, current, previous, step, onStep })

	const summaryLegs = useMemo(() => summaryLegsOf(legs, {
		filters, firstClass: options.firstClass, operators, visibleIntervals, dayOf, chosen, chosenTrip,
	}), [
		legs, chosen, chosenTrip, outboundDay, inboundDay, filters, operators, visibleIntervals,
	])
	useReviewMilestone({
		active: current.kind === 'summary' && isReviewableSummary(summaryLegs),
		id: props.reviewMilestoneId,
		onReviewMilestone: props.onReviewMilestone,
	})

	const naive = useMemo(
		() => (roundTrip
			? naiveTotal(cellsWithProviderFares(legs[0]), cellsWithProviderFares(legs[1]))
			: null),
		[roundTrip, legs],
	)

	const here = currentStepOf(current, legs, choices)
	const currentLeg = here.leg
	const fixedDayUnavailable = isFixedDayUnavailable(current.kind, currentLeg, here.cell, here.providerFare)
	const { availability, onAvailability } = usePickerAvailability(here.pickerKey)
	const stuck = isStuck({
		availability,
		pickerKey: here.pickerKey,
		choice: here.choice,
		earliest: here.earliest,
		stuckInCalendar: isStuckInCalendar(currentLeg, here.cell, here.providerFare, here.earliest, rules),
	})

	// Side by side, the day's forward action skips the Zug step it already shows.
	const forwardStep = Math.min(step + (combined ? 2 : 1), summaryStep)
	const showsTrains = current.kind === 'zug' || combined
	const inboundOnScreen = currentLeg?.key === 'inbound'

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
			{currentLeg && (
				<LegScreen
					showsDay={current.kind === 'day'}
					showsTrains={showsTrains}
					combined={combined}
					day={{
						leg: currentLeg,
						currentDay: here.day,
						roundTrip,
						choices,
						view: dayView,
						onView: setDayView,
						options,
						operators,
						watchOffer,
						onDayWeekdays: props.onDayWeekdays,
						onLoadDays: props.onLoadDays,
						dayLoadStatus: props.dayLoadStatus,
						dayLoadBusy: props.dayLoadBusy ?? false,
						dayHorizon: props.dayHorizon ?? null,
						filters,
						onFilters: props.onFilters,
					}}
					trains={{
						leg: currentLeg,
						cell: here.cell,
						providerFare: here.providerFare,
						fixedDayUnavailable,
						choices,
						roundTrip,
						combined,
						native,
						notBefore: here.notBefore,
						api: props.api,
						operators,
						options,
						compareFirstClass: props.compareFirstClass,
						filters,
						ownsDeutschlandTicket: props.ownsDeutschlandTicket,
						onFilters: props.onFilters,
						sort: props.sort,
						onSort: props.onSort,
						onEditSearch: props.onEditSearch,
						onBackToDay: () => goTo(Math.max(0, step - 1)),
						onAvailability,
						onWatchDay: props.onWatchDay,
					}}
				/>
			)}

			{current.kind === 'zug' && watchOffer && (
				<section className="trip-follow">
					{watchOffer}
				</section>
			)}

			{current.kind === 'summary' && (
				<SummaryStep
					legs={legs}
					summaryLegs={summaryLegs}
					choices={choices}
					naive={naive}
					pairsOpen={pairsOpen}
					onPairsOpen={setPairsOpen}
					api={props.api}
					vendoApi={props.vendoApi}
					operators={operators}
					reservationRegistry={props.reservationRegistry}
					sellerRegistry={props.sellerRegistry}
					filters={filters}
					options={options}
					ownsDeutschlandTicket={props.ownsDeutschlandTicket}
					native={native}
					watchFilterNote={props.watchFilterNote}
					trackedKeys={props.trackedKeys}
					onTrackJourney={props.onTrackJourney}
					onUntrackJourney={props.onUntrackJourney}
					onTrackedFare={props.onTrackedFare}
					onWatchDay={props.onWatchDay}
					onUnwatchDay={props.onUnwatchDay}
					onGoTo={goTo}
					stepOfLeg={legIndex => steps.findIndex(ref => ref.legIndex === legIndex)}
				/>
			)}

			{stuck && !fixedDayUnavailable && !(showsTrains && inboundOnScreen) && <StuckNotice inbound={inboundOnScreen} />}

		</section>
		{current.kind !== 'summary' && !fixedDayUnavailable && (
			<TripNav
				label={forwardLabelOf({ current, next: steps[forwardStep], combined, currentDay: here.day })}
				disabled={here.day === undefined || !isPickerReady(here.cell, here.providerFare) || (stuck && showsTrains)}
				onForward={() => goTo(forwardStep)}
			/>
		)}
		</>
	)
}
