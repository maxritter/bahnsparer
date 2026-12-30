// Compare one complete operator fare with DB's fare for the same journey.
//
// Party and class support are provider concerns. Callers reach this module only
// after `activeOperators` has selected providers that can price the requested
// configuration, so this layer must not apply Flix-specific restrictions again.

import type { OperatorOriginalPrice, OperatorPriceApproximation } from './operators.js'
import type { FareOptions } from './types.js'

export type OperatorComparisonBlocker = 'party' | 'first-class' | 'partial-fare'

export type OperatorComparisonCaveat = 'bahncard'

export interface OperatorDaySummary {
	price: number | null
	originalPrice?: OperatorOriginalPrice
	priceApproximation?: OperatorPriceApproximation
	departure: string | null
	arrival: string | null
	durationMs: number | null
	changes: number | null
	operators: string[]
	departureStation: string | null
	arrivalStation: string | null
	/** True when the quoted operator fare already includes a seat reservation. */
	seatIncluded?: boolean
}

export type OperatorComparison =
	| { kind: 'none' }
	| { kind: 'blocked', blocker: OperatorComparisonBlocker }
	| {
		kind: 'only-operator' | 'carrier-only'
		operator: OperatorDaySummary
		operatorPrice: number
		caveats: OperatorComparisonCaveat[]
	}
	| {
		kind: 'cheaper' | 'dearer' | 'level'
		operator: OperatorDaySummary
		operatorPrice: number
		dbPrice: number
		/** Positive when the operator is cheaper, negative when DB is cheaper. */
		saving: number
		caveats: OperatorComparisonCaveat[]
	}

export const emptyOperatorDay = (): OperatorDaySummary => ({
	price: null,
	departure: null,
	arrival: null,
	durationMs: null,
	changes: null,
	operators: [],
	departureStation: null,
	arrivalStation: null,
})

/** True when DB's side of the comparison contains a card discount. */
export const hasBahnCard = (options: FareOptions): boolean =>
	options.travellers.some(traveller => traveller.bahncard !== null)

const NOISE = 0.01

const comparisonKind = (saving: number): 'cheaper' | 'dearer' | 'level' => {
	if (saving > NOISE) {
		return 'cheaper'
	}
	if (saving < -NOISE) {
		return 'dearer'
	}
	return 'level'
}

export const compareOperatorDay = (
	dbPrice: number | null,
	dbPartial: boolean,
	operator: OperatorDaySummary,
	options: FareOptions,
	endToEnd = true,
): OperatorComparison => {
	if (operator.price === null) {
		return { kind: 'none' }
	}
	if (dbPartial) {
		return { kind: 'blocked', blocker: 'partial-fare' }
	}

	const caveats: OperatorComparisonCaveat[] = hasBahnCard(options) ? ['bahncard'] : []
	if (!endToEnd) {
		return { kind: 'carrier-only', operator, operatorPrice: operator.price, caveats }
	}
	if (dbPrice === null) {
		return { kind: 'only-operator', operator, operatorPrice: operator.price, caveats }
	}

	const saving = Number((dbPrice - operator.price).toFixed(2))
	return { kind: comparisonKind(saving), operator, operatorPrice: operator.price, dbPrice, saving, caveats }
}

export const bestOperatorSaving = (
	comparisons: Record<string, OperatorComparison>,
): { isoDay: string, saving: number } | null => {
	let best: { isoDay: string, saving: number } | null = null
	for (const isoDay of Object.keys(comparisons)) {
		const comparison = comparisons[isoDay]
		if (comparison.kind !== 'cheaper') {
			continue
		}
		if (best === null || comparison.saving > best.saving) {
			best = { isoDay, saving: comparison.saving }
		}
	}
	return best
}
