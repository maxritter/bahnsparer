import type { ReactElement } from 'react'
import type { CompletedOperatorJourney } from '../lib/completed-operator-journey.js'
import type { DTicketOffer } from '../lib/dticket.js'
import { formatClock } from '../lib/filters.js'
import { longDate } from '../lib/labels.js'
import type { OperatorComparison } from '../lib/operator-compare.js'
import type { OperatorTrip } from '../lib/operators.js'
import type { SellerQuoteRegistry } from '../lib/seller-registry.js'
import { OperatorPanel, operatorLabel, type Async } from './TripPanels.js'
import { CheckRow, retryAction, textAnswer } from './TripSummaryCheckRow.js'
import type { LegCheckInputs } from './TripSummaryLegCheckInputs.js'
import type { useLegContext } from './TripSummaryLegContext.js'
import {
	cheaperNote, operatorResult, partFacts, partNote, partResult, pricedComparison, type PartFacts,
} from './TripSummaryOperatorFacts.js'
import { OperatorJourneyPanel } from './TripSummaryOperatorJourney.js'
import { RETRY_LABEL, type SummaryLeg } from './TripSummaryShared.js'

type Comparison = Async<OperatorComparison>
type PartJourney = Async<CompletedOperatorJourney[]>

export interface OperatorRowState {
	operatorComparison: Comparison
	operatorBest: OperatorTrip | null
	partJourney: PartJourney
	dticket: Async<DTicketOffer>
}

/** Whether the operator row holds money: the completed corridor's, or the operator's own. */
export const operatorRowHit = (inputs: LegCheckInputs, comparison: Comparison, part: PartFacts): boolean => {
	if (inputs.partOnly) {
		return part.hit
	}
	return comparison.kind === 'ready' && comparison.value.kind === 'cheaper'
}

/** The facts the row and its direction's caption share. */
export const operatorRowFacts = (
	leg: SummaryLeg,
	context: ReturnType<typeof useLegContext>,
	inputs: LegCheckInputs,
	state: OperatorRowState,
) => {
	const part = partFacts({
		partJourney: state.partJourney, dticket: state.dticket, connection: context.connection, leg,
	})
	return { part, hit: operatorRowHit(inputs, state.operatorComparison, part) }
}

/*
 * The work behind an empty answer (3a, 2026-09-18): the operators queried,
 * never an estimate.
 */
const operatorWork = (inputs: LegCheckInputs, comparison: Comparison): string | null => {
	if (inputs.partOnly || comparison.kind !== 'ready' || inputs.operatorPool.length === 0) {
		return null
	}
	return comparison.value.kind === 'none' ? `${inputs.operatorPool.length} Anbieter gefragt` : null
}

const operatorNote = (
	inputs: LegCheckInputs,
	comparison: Comparison,
	part: PartFacts,
): ReactElement | null => {
	const priced = pricedComparison(comparison)
	if (priced && inputs.partOnly && inputs.part) {
		return partNote(inputs.part, part, operatorLabel(priced.operator.operators))
	}
	if (priced?.kind === 'cheaper' && !inputs.partOnly) {
		return cheaperNote(priced)
	}
	const work = operatorWork(inputs, comparison)
	return work === null ? null : textAnswer(work)
}

/** Prefer the provider that actually produced the fare, and hand it the trip so the shop opens on that departure's stops. */
const operatorBookHref = (
	leg: SummaryLeg,
	context: ReturnType<typeof useLegContext>,
	inputs: LegCheckInputs,
	operatorBest: OperatorTrip | null,
): string => {
	const owner = operatorBest
		? inputs.operatorPool.find(entry => entry.provider.id === operatorBest.providerId)
		: inputs.operatorPool[0]
	const link = owner
		? owner.provider.bookingLink(
			owner.route, leg.isoDay, context.effectiveOptions, operatorBest ?? undefined,
		)
		: null
	return link?.href || operatorBest?.booking?.href || ''
}

const bookingHint = (
	leg: SummaryLeg,
	context: ReturnType<typeof useLegContext>,
	inputs: LegCheckInputs,
	operatorBest: OperatorTrip | null,
): string | null => {
	if (!operatorBest || context.bookOperatorLink?.precision === 'fare') {
		return null
	}
	const from = inputs.partOnly && inputs.part ? inputs.part.origin.name : leg.origin.name
	return `W\u00e4hle dort ${from}, ${longDate(leg.isoDay)} und die Abfahrt ${formatClock(operatorBest.departure)} ab ${operatorBest.departureStation}.`
}

export const OperatorCheckRow = ({
	leg, context, inputs, state, sellerRegistry, ownsDeutschlandTicket, onRetry, onRetryPart,
}: {
	leg: SummaryLeg
	context: ReturnType<typeof useLegContext>
	inputs: LegCheckInputs
	state: OperatorRowState
	sellerRegistry: SellerQuoteRegistry
	ownsDeutschlandTicket: boolean
	onRetry: () => void
	onRetryPart: () => void
}) => {
	const { operatorComparison, operatorBest, partJourney } = state
	const { part, hit } = operatorRowFacts(leg, context, inputs, state)
	const note = operatorNote(inputs, operatorComparison, part)
	const verdict = inputs.partOnly ? partResult(partJourney, part) : null
	const retry = operatorComparison.kind === 'error' ? onRetry : null
	const partRetry = inputs.partOnly && partJourney.kind === 'error' ? onRetryPart : null
	const action = retry ?? partRetry
	return (
		<CheckRow
			label={<>Weitere Anbieter</>}
			result={verdict ?? operatorResult(operatorComparison)}
			hit={hit}
			applied={false}
			{...(note ? { note } : {})}
			{...(action ? { action: retryAction(RETRY_LABEL, action) } : {})}
		>
			{(operatorComparison.kind === 'ready' || operatorComparison.kind === 'none') && (
				<OperatorPanel
					state={operatorComparison}
					checkout={sellerRegistry.checkout}
					prepareHref={operatorBest
						? () => context.refreshOperatorBooking(operatorBest)
						: undefined}
					bookHref={() => operatorBookHref(leg, context, inputs, operatorBest)}
					bookingHint={bookingHint(leg, context, inputs, operatorBest)}
					omitted={inputs.omittedOperators}
				/>
			)}
			{inputs.partOnly && partJourney.kind !== 'idle' && (
				<OperatorJourneyPanel
					state={partJourney}
					selectedId={null}
					selectable={false}
					operatorBookHref={operatorBest?.booking?.href ?? null}
					options={context.effectiveOptions}
					ownsDeutschlandTicket={ownsDeutschlandTicket}
					onSelect={() => undefined}
					onRetry={onRetryPart}
				/>
			)}
		</CheckRow>
	)
}
