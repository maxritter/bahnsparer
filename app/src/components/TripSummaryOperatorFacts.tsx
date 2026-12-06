import type { ReactElement } from 'react'
import type { CompletedOperatorJourney } from '../lib/completed-operator-journey.js'
import type { DTicketOffer } from '../lib/dticket.js'
import { formatClock, formatEuro } from '../lib/filters.js'
import type { LongDistancePart } from '../lib/journey-part.js'
import type { OperatorComparison } from '../lib/operator-compare.js'
import type { Connection } from '../lib/types.js'
import { operatorLabel, type Async } from './TripPanels.js'
import { RUNNING, textAnswer } from './TripSummaryCheckRow.js'
import { FAILED_RESULT, isPending, type SummaryLeg } from './TripSummaryShared.js'

export type PricedComparison = Extract<OperatorComparison, { operator: unknown }>

/** A comparison that names an operator and its price. */
export const pricedComparison = (state: Async<OperatorComparison>): PricedComparison | null => {
	if (state.kind !== 'ready' || state.value.kind === 'none' || state.value.kind === 'blocked') {
		return null
	}
	return state.value
}

const approximately = (value: PricedComparison): string => value.operator.priceApproximation ? 'ca. ' : ''

const pricedResult = (value: PricedComparison): ReactElement => {
	const label = operatorLabel(value.operator.operators)
	if (value.kind === 'cheaper') {
		return <>{'\u2212'}{approximately(value)}{formatEuro(value.saving)} {'\u20ac'}</>
	}
	if (value.kind === 'dearer') {
		return <>{label} {approximately(value)}{formatEuro(Math.abs(value.saving))} {'\u20ac'} teurer</>
	}
	return <>{label} {approximately(value)}{formatEuro(value.operatorPrice)} {'\u20ac'}</>
}

/** Weitere Anbieter: FlixTrain and the like, priced for the same day. */
export const operatorResult = (state: Async<OperatorComparison>): ReactElement => {
	if (state.kind === 'error') {
		return textAnswer(FAILED_RESULT)
	}
	if (isPending(state)) {
		return RUNNING
	}
	if (state.kind === 'ready' && state.value.kind === 'blocked') {
		return textAnswer('kein Vergleich m\u00f6glich')
	}
	const value = pricedComparison(state)
	return value ? pricedResult(value) : textAnswer('kein anderer Anbieter an diesem Tag')
}

/** The departure and price behind a cheaper operator, as the row's caption. */
export const cheaperNote = (value: PricedComparison): ReactElement => {
	const { departure, arrival } = value.operator
	return (
		<>{operatorLabel(value.operator.operators)}{departure && arrival && <> {'\u00b7'} {approximately(value)}{formatEuro(value.operatorPrice)} {'\u20ac'} {'\u00b7'} {formatClock(departure)}{'\u2013'}{formatClock(arrival)}</>}</>
	)
}

export interface PartFacts {
	total: number | null
	reference: number | null
	saving: number | null
	hit: boolean
}

/*
 * The corridor completed with the DB feeder (2026-09-06): only that total
 * may stand against the through fare. Until the tap, the row carries the
 * corridor price and names the part it is for.
 */
export const partFacts = ({ partJourney, dticket, connection, leg }: {
	partJourney: Async<CompletedOperatorJourney[]>
	dticket: Async<DTicketOffer>
	connection: Connection | null
	leg: SummaryLeg
}): PartFacts => {
	const complete = partJourney.kind === 'ready'
		? partJourney.value.find(journey => journey.fare.kind === 'complete') ?? null
		: null
	const total = complete?.fare.kind === 'complete' ? complete.fare.total : null
	const reference = (dticket.kind === 'ready' ? dticket.value.price : null) ?? connection?.price ?? leg.dayPrice
	const saving = total === null || reference === null
		? null
		: Number((reference - total).toFixed(2))
	return { total, reference, saving, hit: saving !== null && saving > 0.01 }
}

const settledPartResult = (saving: number, hit: boolean): ReactElement => {
	if (hit) {
		return <>{'\u2212'}{formatEuro(saving)} {'\u20ac'}</>
	}
	if (saving < -0.01) {
		return <>Gesamtreise {formatEuro(-saving)} {'\u20ac'} teurer</>
	}
	return textAnswer('Gesamtreise gleich teuer')
}

/** The completed corridor's verdict; null while it has not been asked. */
export const partResult = (partJourney: Async<CompletedOperatorJourney[]>, facts: PartFacts): ReactElement | null => {
	if (partJourney.kind === 'idle') {
		return null
	}
	if (partJourney.kind === 'loading') {
		return RUNNING
	}
	if (partJourney.kind === 'error') {
		return textAnswer(FAILED_RESULT)
	}
	if (partJourney.kind === 'none' || facts.total === null || facts.saving === null) {
		return textAnswer('Gesamtpreis unbekannt')
	}
	return settledPartResult(facts.saving, facts.hit)
}

export const partNote = (part: LongDistancePart, facts: PartFacts, operator: string | null): ReactElement => {
	if (facts.total !== null && facts.reference !== null) {
		return <>{operator} {'\u00b7'} Gesamtreise {formatEuro(facts.total)} {'\u20ac'} statt {formatEuro(facts.reference)} {'\u20ac'}</>
	}
	return <>nur {part.origin.name} {'\u2192'} {part.destination.name}</>
}
