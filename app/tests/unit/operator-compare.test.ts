import { describe, expect, it } from 'vitest'
import {
	bestOperatorSaving, compareOperatorDay, emptyOperatorDay, hasBahnCard,
	type OperatorComparison, type OperatorDaySummary,
} from '../../src/lib/operator-compare.js'
import { defaultFareOptions, type FareOptions, type Traveller } from '../../src/lib/types.js'

const adult = (bahncard: Traveller['bahncard'] = null): Traveller => ({
	type: 'ERWACHSENER', bahncard, deutschlandTicket: false,
})

const withTravellers = (...travellers: Traveller[]): FareOptions => ({
	...defaultFareOptions(), travellers,
})

const operatorDay = (price: number): OperatorDaySummary => ({
	...emptyOperatorDay(),
	price,
	departure: '2026-08-22T08:00:00+02:00',
	arrival: '2026-08-22T13:00:00+02:00',
	durationMs: 5 * 3600_000,
	changes: 0,
	operators: ['Leo Express'],
	departureStation: 'Dresden Hbf',
	arrivalStation: 'Prag Hbf',
})

describe('operator fare comparison', () => {
	const options = withTravellers(adult())

	it('reports the measured saving in either direction', () => {
		const cheaper = compareOperatorDay(23.99, false, operatorDay(20.99), options)
		expect(cheaper.kind).toBe('cheaper')
		if (cheaper.kind === 'cheaper') expect(cheaper.saving).toBe(3)

		const dearer = compareOperatorDay(17.99, false, operatorDay(35.49), options)
		expect(dearer.kind).toBe('dearer')
		if (dearer.kind === 'dearer') expect(dearer.saving).toBe(-17.5)
	})

	it('treats a sub-cent difference as the same price', () => {
		expect(compareOperatorDay(20, false, operatorDay(20), options).kind).toBe('level')
		expect(compareOperatorDay(20, false, operatorDay(20.005), options).kind).toBe('level')
	})

	it('keeps a provider-only day separate from a numeric saving', () => {
		const result = compareOperatorDay(null, false, operatorDay(20.99), options)
		expect(result.kind).toBe('only-operator')
		expect(Object.prototype.hasOwnProperty.call(result, 'saving')).toBe(false)
	})

	it('rejects an incomplete DB comparison price', () => {
		const result = compareOperatorDay(39.99, true, operatorDay(20.99), options)
		expect(result).toEqual({ kind: 'blocked', blocker: 'partial-fare' })
	})

	it('does not reapply Flix party limits to a provider that supports youth', () => {
		const youth = withTravellers({
			type: 'JUGENDLICHER', age: 18, bahncard: null, deutschlandTicket: false,
		})
		expect(compareOperatorDay(35, false, operatorDay(20), youth).kind).toBe('cheaper')
	})

	it('keeps a BahnCard as a DB-only caveat instead of a blocker', () => {
		const card = { art: 'BAHNCARD50' as const, klasse: 'KLASSE_2' as const }
		const result = compareOperatorDay(15, false, operatorDay(20.99), withTravellers(adult(card)))
		expect(hasBahnCard(withTravellers(adult(card)))).toBe(true)
		if (result.kind === 'dearer') expect(result.caveats).toEqual(['bahncard'])
	})
})

describe('bestOperatorSaving', () => {
	const options = withTravellers(adult())

	it('finds the largest measured saving only', () => {
		const comparisons: Record<string, OperatorComparison> = {
			'2026-08-20': compareOperatorDay(30, false, operatorDay(28), options),
			'2026-08-21': compareOperatorDay(50, false, operatorDay(20), options),
			'2026-08-22': compareOperatorDay(20, false, operatorDay(40), options),
		}
		expect(bestOperatorSaving(comparisons)).toEqual({ isoDay: '2026-08-21', saving: 30 })
	})

	it('ignores absent and provider-only days', () => {
		const comparisons: Record<string, OperatorComparison> = {
			'2026-08-20': compareOperatorDay(20, false, operatorDay(40), options),
			'2026-08-21': compareOperatorDay(null, false, operatorDay(9), options),
			'2026-08-22': compareOperatorDay(30, false, emptyOperatorDay(), options),
		}
		expect(bestOperatorSaving(comparisons)).toBeNull()
	})
})
