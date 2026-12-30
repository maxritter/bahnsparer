import { useLayoutEffect } from 'react'
import type { CompletedOperatorJourney } from '../lib/completed-operator-journey.js'
import type { DbApi } from '../lib/db-api.js'
import type { VendoApi } from '../lib/db-vendo.js'
import type { DTicketOffer } from '../lib/dticket.js'
import type { OperatorProvider } from '../lib/operators.js'
import type { ReservationProviderRegistry } from '../lib/reservation-provider-registry.js'
import type { SellerAuditOutcome } from '../lib/seller-audit.js'
import type { SellerQuoteRegistry } from '../lib/seller-registry.js'
import type { RequestPool } from '../lib/throttle.js'
import type { FareOptions } from '../lib/types.js'
import type { Async } from './TripPanels.js'
import { answeredCount } from './TripSummaryCheckCaption.js'
import { CheckGroup } from './TripSummaryCheckRow.js'
import { DticketCheckRow, PurchaseCheckRow } from './TripSummaryDticketRows.js'
import { CompletionCheckRow, MissedCheckRow } from './TripSummaryJourneyRows.js'
import { useLegCheckInputs } from './TripSummaryLegCheckInputs.js'
import { hasMissedCheck, legCheckGroup, legCheckKinds, type LegCheckState } from './TripSummaryLegCheckSummary.js'
import { useLegContext } from './TripSummaryLegContext.js'
import { useJourneyChecks } from './TripSummaryLegJourneyChecks.js'
import { useSavingsChecks } from './TripSummaryLegSavings.js'
import { useRunOnce } from './TripSummaryLegSavingsChecks.js'
import { OperatorCheckRow } from './TripSummaryOperatorRow.js'
import { SeatCheckRow } from './TripSummarySeatRow.js'
import { SellerCheckRow, SellersSkippedRow } from './TripSummarySellerRow.js'
import { LABELS, type SummaryLeg } from './TripSummaryShared.js'
import { BeyondBorderCheckRow } from './TripSummaryBeyondBorderRow.js'
import { SplitCheckRow } from './TripSummarySplitRow.js'

interface LegChecksProps {
	leg: SummaryLeg
	roundTrip: boolean
	/** Whether this leg has any row, so the card around the rows can hide when no leg has one. */
	onRows: (key: SummaryLeg['key'], has: boolean) => void
	/**
	 * How many of this leg's automatic checks have answered (1a, 2026-09-18).
	 * Counted from the same states the rows read, never from a clock: a failed
	 * check has answered too and keeps its retry.
	 */
	onProgress: (key: SummaryLeg['key'], done: number, total: number) => void
	api: DbApi
	vendoApi: VendoApi
	pool: RequestPool
	operators: OperatorProvider[]
	reservationRegistry: ReservationProviderRegistry
	sellerRegistry: SellerQuoteRegistry
	/** Provider ids the traveller switched off. */
	hiddenOperators: string[]
	options: FareOptions
	ownsDeutschlandTicket: boolean
	operatorCompletion: Async<CompletedOperatorJourney[]>
	selectedOperatorJourneyId: string | null
	dticket: Async<DTicketOffer>
	onDticket: (state: Async<DTicketOffer>) => void
	/** The parent's copy, which a booking refresh can replace after this row answered. */
	sellerAudit?: Async<SellerAuditOutcome>
	onSellerAudit: (state: Async<SellerAuditOutcome>) => void
	onOperatorCompletion: (state: Async<CompletedOperatorJourney[]>) => void
	onSelectOperatorJourney: (id: string) => void
}

/** Every hook of one leg's checks: what applies, the running checks and their progress. */
const useLegCheckState = (props: LegChecksProps): LegCheckState => {
	const { leg, roundTrip, operators, hiddenOperators, options, sellerRegistry } = props
	const once = useRunOnce()
	const context = useLegContext(leg, options, operators, hiddenOperators)
	const inputs = useLegCheckInputs({ leg, roundTrip, context, operators, hiddenOperators, sellerRegistry })
	const savings = useSavingsChecks({ ...props, once, context, inputs })
	const journeys = useJourneyChecks({
		...props,
		once,
		connection: context.connection,
		effectiveOptions: context.effectiveOptions,
		riskyTransfer: inputs.riskyTransfer,
		needsOperatorCompletion: context.needsOperatorCompletion,
		partOnly: inputs.partOnly,
		operatorBest: savings.operatorBest,
	})
	return { leg, context, inputs, savings, journeys, dticket: props.dticket, operatorCompletion: props.operatorCompletion }
}

/**
 * Every check that costs a request, one row each, for one leg; the summary
 * gathers both legs' rows in its one Sparchecks card (2026-09 design, 2b).
 * The savings checks start on their own the moment the summary opens; the
 * missed-connection and connector checks run automatically too. Results stay
 * independent, so one unavailable source does not turn the whole answer into
 * a generic failure.
 */
export const LegChecks = (props: LegChecksProps) => {
	const { leg, roundTrip, ownsDeutschlandTicket, reservationRegistry, sellerRegistry, onRows, onProgress } = props
	const state = useLegCheckState(props)
	const { context, inputs, savings, journeys } = state
	const { connection, effectiveOptions } = context
	const hasRows = inputs.hasSavingsChecks || hasMissedCheck(state) || context.needsOperatorCompletion
	// Before paint, so the card around the rows never flashes empty.
	useLayoutEffect(() => {
		onRows(leg.key, hasRows)
	}, [hasRows, leg.key, onRows])
	const kinds = legCheckKinds(state)
	const answered = answeredCount(kinds)
	useLayoutEffect(() => {
		onProgress(leg.key, answered, kinds.length)
	}, [answered, kinds.length, leg.key, onProgress])
	if (!hasRows) {
		return null
	}
	const group = legCheckGroup(state, kinds)

	return (
		<CheckGroup grouped={roundTrip} label={LABELS[leg.key]} caption={group.line} open={group.open}>
			{context.needsOperatorCompletion && (
				<CompletionCheckRow
					completion={props.operatorCompletion}
					selectedId={props.selectedOperatorJourneyId}
					operatorBookHref={context.bookOperatorHref}
					options={effectiveOptions}
					ownsDeutschlandTicket={ownsDeutschlandTicket}
					onSelect={props.onSelectOperatorJourney}
					onRetry={() => void journeys.completeSelectedOperator()}
				/>
			)}

			{inputs.canSplit && (
				<SplitCheckRow
					split={savings.split}
					options={effectiveOptions}
					ownsDeutschlandTicket={ownsDeutschlandTicket}
					sellerRegistry={sellerRegistry}
					onRetry={() => void savings.checkSplit()}
				/>
			)}

			{inputs.canBeyondBorder && (
				<BeyondBorderCheckRow
					beyondBorder={savings.beyondBorder}
					origin={leg.origin}
					options={effectiveOptions}
					onRetry={() => void savings.checkBeyondBorder(
						props.dticket.kind === 'ready' ? props.dticket.value.price : connection?.price ?? null,
					)}
				/>
			)}

			{inputs.canDticket && (
				<DticketCheckRow
					leg={leg}
					dticket={props.dticket}
					covered={savings.covered}
					connection={connection}
					effectiveOptions={effectiveOptions}
					onRetry={() => void savings.checkDeutschlandTicket(inputs.canDticketPurchase)}
				/>
			)}

			{inputs.canPurchaseCheck && connection && (
				<PurchaseCheckRow
					purchase={savings.purchase}
					connection={connection}
					tickets={inputs.purchaseTickets}
					onRetry={() => void savings.checkPurchase()}
				/>
			)}

			{inputs.sellersSkipped !== null && <SellersSkippedRow reason={inputs.sellersSkipped} />}
			{inputs.canSellers && <SellerCheckRow seller={savings.seller} onRetry={() => void savings.checkSellers()} />}

			{inputs.reservationRequest && (
				<SeatCheckRow
					reservation={savings.reservation}
					requests={inputs.reservationRequest}
					connection={connection}
					checkout={reservationRegistry.checkout}
					dbBookingHref={inputs.dbReservationBookingHref}
					prepareBooking={savings.prepareReservationBooking}
					onRetry={() => void savings.checkReservation()}
				/>
			)}

			{inputs.canOperators && (
				<OperatorCheckRow
					leg={leg}
					context={context}
					inputs={inputs}
					state={{
						operatorComparison: savings.operatorComparison,
						operatorBest: savings.operatorBest,
						partJourney: journeys.partJourney,
						dticket: props.dticket,
					}}
					sellerRegistry={sellerRegistry}
					ownsDeutschlandTicket={ownsDeutschlandTicket}
					onRetry={() => void savings.checkOperators()}
					onRetryPart={() => void journeys.completePartJourney()}
				/>
			)}

			{connection && inputs.riskyTransfer && (
				<MissedCheckRow
					leg={leg}
					roundTrip={roundTrip}
					missed={journeys.missed}
					risky={inputs.riskyTransfer}
					onRetry={() => void journeys.checkMissed()}
				/>
			)}
		</CheckGroup>
	)
}
