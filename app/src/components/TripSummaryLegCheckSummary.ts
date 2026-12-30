import type { CompletedOperatorJourney } from '../lib/completed-operator-journey.js'
import type { DTicketOffer } from '../lib/dticket.js'
import type { Async } from './TripPanels.js'
import { applicableKinds, checkGroupSummary } from './TripSummaryCheckCaption.js'
import { dticketFacts } from './TripSummaryDticketRows.js'
import type { useJourneyChecks } from './TripSummaryLegJourneyChecks.js'
import type { LegCheckInputs } from './TripSummaryLegCheckInputs.js'
import type { useLegContext } from './TripSummaryLegContext.js'
import type { SavingsChecks } from './TripSummaryLegSavings.js'
import { operatorRowFacts } from './TripSummaryOperatorRow.js'
import { reservationProviderNames } from './TripSummarySeat.js'
import { seatFacts, seatProgressKind } from './TripSummarySeatRow.js'
import { sellerFacts } from './TripSummarySellerRow.js'
import { beyondBorderBestOf } from './TripSummaryBeyondBorderRow.js'
import { splitBestOf } from './TripSummarySplitRow.js'
import type { SummaryLeg } from './TripSummaryShared.js'

export interface LegCheckState {
	leg: SummaryLeg
	context: ReturnType<typeof useLegContext>
	inputs: LegCheckInputs
	savings: SavingsChecks
	journeys: ReturnType<typeof useJourneyChecks>
	dticket: Async<DTicketOffer>
	operatorCompletion: Async<CompletedOperatorJourney[]>
}

const when = <T,>(applies: boolean, value: T): T | null => applies ? value : null

/** Whether the risky-change check applies: a chosen train with a change worth checking. */
export const hasMissedCheck = ({ context, inputs }: Pick<LegCheckState, 'context' | 'inputs'>): boolean =>
	context.connection !== null && inputs.riskyTransfer !== null

/** Every applicable check starts automatically and contributes to progress. */
export const legCheckKinds = (state: LegCheckState) => {
	const { context, inputs, savings, journeys } = state
	return applicableKinds([
		when(inputs.canSplit, savings.split.kind),
		when(inputs.canBeyondBorder, savings.beyondBorder.kind),
		when(inputs.canDticket, state.dticket.kind),
		when(inputs.canPurchaseCheck, savings.purchase.kind),
		when(hasMissedCheck(state), journeys.missed.kind),
		when(context.needsOperatorCompletion, state.operatorCompletion.kind),
		when(inputs.partOnly && savings.operatorBest !== null, journeys.partJourney.kind),
		when(inputs.canSellers, savings.seller.kind),
		when(inputs.reservationRequest !== null, seatProgressKind(savings.reservation)),
		when(inputs.canOperators, savings.operatorComparison.kind),
	])
}

/** The direction's one caption, from the same facts its rows show. */
export const legCheckGroup = (state: LegCheckState, kinds: ReturnType<typeof legCheckKinds>) => {
	const { leg, context, inputs, savings, journeys } = state
	const seat = seatFacts(savings.reservation)
	const seller = sellerFacts(savings.seller)
	const operator = operatorRowFacts(leg, context, inputs, {
		operatorComparison: savings.operatorComparison,
		operatorBest: savings.operatorBest,
		partJourney: journeys.partJourney,
		dticket: state.dticket,
	})
	const seatOffer = seat.hit ? null : seat.selected
	return checkGroupSummary({
		kinds,
		hits: [
			splitBestOf(savings.split) !== null && 'Split-Tickets',
			beyondBorderBestOf(savings.beyondBorder) !== null && 'Ticket \u00fcber Grenze',
			dticketFacts(state.dticket, context.connection).rest !== null && 'Deutschlandticket',
			seller.best !== null && 'Ticket-Shops',
			seat.hit && 'Sitzplatz',
			operator.hit && 'Weitere Anbieter',
		],
		offers: [
			seatOffer && `Sitzplatz \u00fcber ${reservationProviderNames(seatOffer)}`,
			seller.best === null && seller.coverage && `Ticket bei ${seller.coverage.quote.seller.name}`,
		],
	})
}
