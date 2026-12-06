import type { ReactNode } from 'react'
import { TripPairs } from './TripPairs.js'
import { TripSummary, type SummaryLeg } from './TripSummary.js'
import { NamedDayWatch } from './WatchCta.js'
import { daysBetween } from '../lib/calendar.js'
import { formatEuro } from '../lib/filters.js'
import type { DbApi } from '../lib/db-api.js'
import type { VendoApi } from '../lib/db-vendo.js'
import type { OperatorProvider } from '../lib/operators.js'
import type { ReservationProviderRegistry } from '../lib/reservation-provider-registry.js'
import type { SellerQuoteRegistry } from '../lib/seller-registry.js'
import type { Connection, FareFilters, FareOptions } from '../lib/types.js'
import type { TripChoices } from './TripFlowChoices.js'
import { pairedDayTotal, pairingRaisesTotal, watchDaysOf } from './TripFlowSummary.js'
import type { FlowLeg, LegKey } from './TripFlowTypes.js'

/**
 * After the trip and its follow-ups, before the foot: the
 * traveller's own trip is the answer to the question they
 * asked, and this is the check on it. It renders inside the
 * summary so it stays above the sticky pay bar, not under it.
 * Choosing a row is a real edit, so it lands them back on the
 * outbound day step to pick trains for the new days - carrying
 * the old ones forward would book a departure that does not
 * run on the chosen date.
 */
const RoundTripPairs = ({ outbound, inbound, choices, naive, pairedTotal, open, onOpen, onRestart }: {
	outbound: FlowLeg
	inbound: FlowLeg
	choices: TripChoices
	naive: number | null
	pairedTotal: number | null
	open: boolean
	onOpen: (open: boolean) => void
	onRestart: () => void
}) => (
	<>
		{/*
		  * Only worth saying when the pairing itself changed the
		  * answer - that is, when the two individually cheapest
		  * days are not a trip anyone can take.
		  */}
		{pairingRaisesTotal(naive, pairedTotal) && (
			<p className="caption">
				Die beiden einzeln g&uuml;nstigsten Tage k&auml;men auf {formatEuro(naive)} {'\u20ac'},
				dabei l&auml;ge die R&uuml;ckfahrt aber vor der Hinfahrt.
			</p>
		)}
		<details
			className="disclosure trip-pairs-disclosure"
			open={open}
			onToggle={event => onOpen(event.currentTarget.open)}
		>
			<summary>
				Andere Reisetage<span className="caption">G&uuml;nstige Kombinationen vergleichen</span>
			</summary>
			{open && <TripPairs
				outbound={outbound.cells}
				inbound={inbound.cells}
				outboundDay={choices.outboundDay}
				inboundDay={choices.inboundDay}
				onPick={pair => {
					choices.chooseDay('outbound', pair.outboundDay)
					choices.chooseDay('inbound', pair.inboundDay)
					onOpen(false)
					onRestart()
				}}
			/>}
		</details>
	</>
)

export interface SummaryStepProps {
	legs: FlowLeg[]
	summaryLegs: SummaryLeg[]
	choices: TripChoices
	naive: number | null
	pairsOpen: boolean
	onPairsOpen: (open: boolean) => void
	api: DbApi
	vendoApi: VendoApi
	operators: OperatorProvider[]
	reservationRegistry: ReservationProviderRegistry | undefined
	sellerRegistry: SellerQuoteRegistry | undefined
	filters: FareFilters
	options: FareOptions
	ownsDeutschlandTicket: boolean
	native: boolean
	watchFilterNote: string | null | undefined
	trackedKeys: string[] | undefined
	onTrackJourney: ((connection: Connection) => void) | undefined
	onUntrackJourney: ((connection: Connection) => void) | undefined
	onTrackedFare: ((connection: Connection, fare: number) => void) | undefined
	onWatchDay: (leg: LegKey, isoDay: string, threshold?: number) => Promise<void> | void
	onUnwatchDay: ((leg: LegKey, isoDay: string) => Promise<void> | void) | undefined
	/** Opens the step at this index. */
	onGoTo: (step: number) => void
	/** The first step of a leg, by leg index; -1 when there is none. */
	stepOfLeg: (legIndex: number) => number
}

const nightsOf = (roundTrip: boolean, choices: TripChoices): number | null => {
	const { outboundDay, inboundDay } = choices
	if (!roundTrip || !outboundDay || !inboundDay) {
		return null
	}
	return daysBetween(outboundDay, inboundDay)
}

const pairsOf = (props: SummaryStepProps): ReactNode => {
	const outbound = props.legs[0]
	const inbound = props.legs[1]
	if (inbound === undefined) {
		return undefined
	}
	return (
		<RoundTripPairs
			outbound={outbound}
			inbound={inbound}
			choices={props.choices}
			naive={props.naive}
			pairedTotal={pairedDayTotal(props.summaryLegs)}
			open={props.pairsOpen}
			onOpen={props.onPairsOpen}
			onRestart={() => props.onGoTo(0)}
		/>
	)
}

const SummaryWatch = (props: SummaryStepProps) => {
	const { onUnwatchDay, onWatchDay } = props
	return (
		<NamedDayWatch
			days={watchDaysOf(props.summaryLegs, props.legs)}
			filterNote={props.watchFilterNote}
			native={props.native}
			schedule={props.native}
			title={null}
			onWatch={(day, threshold) => onWatchDay(day.leg, day.isoDay, threshold)}
			{...(onUnwatchDay ? { onUnwatch: (day: { leg: LegKey, isoDay: string }) => onUnwatchDay(day.leg, day.isoDay) } : {})}
		/>
	)
}

/** The one overview where anything is booked. */
export const SummaryStep = (props: SummaryStepProps) => {
	const { summaryLegs, onUntrackJourney } = props
	if (summaryLegs.some(leg => leg.isoDay === '')) {
		return (
			<p className="muted">
				F&uuml;r diese Suche liegt noch kein Preis vor. Geh einen Schritt
				zur&uuml;ck und w&auml;hle einen Tag mit Preis.
			</p>
		)
	}
	return (
		<TripSummary
			onTrackJourney={props.onTrackJourney}
			{...(onUntrackJourney ? { onUntrackJourney } : {})}
			onTrackedFare={props.onTrackedFare}
			trackedKeys={props.trackedKeys}
			watchOffer={<SummaryWatch {...props} />}
			legs={summaryLegs}
			api={props.api}
			vendoApi={props.vendoApi}
			operators={props.operators}
			reservationRegistry={props.reservationRegistry}
			sellerRegistry={props.sellerRegistry}
			hiddenOperators={props.filters.hiddenOperators}
			options={props.options}
			ownsDeutschlandTicket={props.ownsDeutschlandTicket}
			nights={nightsOf(props.legs.length > 1, props.choices)}
			onEdit={target => {
				// A flexible leg returns to its day; a fixed leg has no day
				// question and returns to its train list.
				props.onGoTo(Math.max(props.stepOfLeg(target), 0))
			}}
			pairs={pairsOf(props)}
		/>
	)
}
