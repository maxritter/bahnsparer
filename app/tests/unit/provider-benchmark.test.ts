import { describe, expect, it } from 'vitest'
import {
	benchmarkSummary, type ProviderBenchmarkObservation,
} from '../../src/lib/provider-benchmark.js'

const observation = (
	id: string,
	over: Partial<ProviderBenchmarkObservation> = {},
): ProviderBenchmarkObservation => ({
	id,
	kind: 'ticket',
	providerId: 'sample',
	providerName: 'Sample Rail',
	corridor: 'A-B',
	departure: `2026-10-${id.padStart(2, '0')}T08:00:00+02:00`,
	exactMatch: true,
	automaticBooking: true,
	partyTotalComplete: true,
	itineraryComplete: true,
	termsAtLeastAsGood: true,
	referenceResult: 'priced',
	referenceEur: 100,
	candidate: { amount: 80, currency: 'EUR', approximateEur: 80 },
	providerResult: 'priced',
	...over,
})

describe('provider savings benchmark statistics', () => {
	it('separates comparable savings, cheaper wins and provider-only coverage', () => {
		const rows: ProviderBenchmarkObservation[] = [
			observation('1', { candidate: { amount: 80, currency: 'EUR', approximateEur: 80 } }),
			observation('2', { candidate: { amount: 90, currency: 'EUR', approximateEur: 90 } }),
			observation('3', { candidate: { amount: 110, currency: 'EUR', approximateEur: 110 } }),
			observation('4', { referenceResult: 'unavailable', referenceEur: null, candidate: {
				amount: 60, currency: 'EUR', approximateEur: 60,
			} }),
			observation('5', { providerResult: 'unavailable', candidate: null }),
		]

		const summary = benchmarkSummary(rows)

		expect(summary).toMatchObject({
			total: 5,
			comparable: 3,
			cheaper: 2,
			coverage: 1,
			unavailable: 1,
			cheaperSharePercent: 66.67,
			conditionalSavingEur: { count: 2, min: 10, median: 15, mean: 15, max: 20 },
			conditionalSavingPercent: { count: 2, min: 10, median: 15, mean: 15, max: 20 },
			allComparableBenefitEur: { count: 3, min: 0, median: 10, mean: 10, max: 20 },
			allCheckedBenefitEur: { count: 4, min: 0, median: 5, mean: 7.5, max: 20 },
			availabilityPercent: 80,
		})
	})

	it('never turns a failed DB reference into provider-only coverage', () => {
		const summary = benchmarkSummary([
			observation('1', { referenceResult: 'error', referenceEur: null }),
		])
		expect(summary).toMatchObject({ coverage: 0, comparable: 0, referenceFailed: 1 })
	})

	it('excludes incomplete, inexact, worse-term and non-automatic claims', () => {
		const rows = [
			observation('1'),
			observation('2', { exactMatch: false }),
			observation('3', { automaticBooking: false }),
			observation('4', { partyTotalComplete: false }),
			observation('5', { itineraryComplete: false }),
			observation('6', { termsAtLeastAsGood: false }),
			observation('7', { providerResult: 'error', candidate: null }),
		]

		const summary = benchmarkSummary(rows)

		expect(summary.comparable).toBe(1)
		expect(summary.cheaper).toBe(1)
		expect(summary.ineligible).toBe(5)
		expect(summary.failed).toBe(1)
	})

	it('keeps known disadvantages in the traveller-choice view and out of the strict control', () => {
		const rows = [
			observation('1', {
				termsKnown: true,
				termsAtLeastAsGood: false,
				termTradeoffs: [{
					kind: 'exchange', reference: 'permitted-with-fee', candidate: 'not-permitted',
				}],
			}),
			observation('2', { termsKnown: false, termsAtLeastAsGood: false }),
		]

		expect(benchmarkSummary(rows)).toMatchObject({ comparable: 0, cheaper: 0, ineligible: 2 })
		expect(benchmarkSummary(rows, { termsMode: 'known-tradeoffs' })).toMatchObject({
			comparable: 1, cheaper: 1, ineligible: 1,
		})
	})

	it('reports quartiles and deterministic median confidence bounds for large samples', () => {
		const rows = Array.from({ length: 20 }, (_, index) => observation(String(index + 1), {
			referenceEur: 100,
			candidate: { amount: 99 - index, currency: 'EUR', approximateEur: 99 - index },
		}))

		const summary = benchmarkSummary(rows, { bootstrapSamples: 2_000, seed: 42 })

		expect(summary.conditionalSavingEur).toMatchObject({
			count: 20, min: 1, p25: 5.75, median: 10.5, p75: 15.25, max: 20,
		})
		expect(summary.conditionalSavingEur.median95).toEqual({ low: 6.5, high: 14.5 })
	})

	it('groups results by kind and provider without mixing coverage into savings', () => {
		const rows = [
			observation('1', { providerId: 'pkp', providerName: 'PKP' }),
			observation('2', {
				providerId: 'es', providerName: 'European Sleeper',
				referenceResult: 'unavailable', referenceEur: null,
			}),
			observation('3', {
				kind: 'seat', providerId: 'cd-seat', providerName: '\u010cD', referenceEur: 5.5,
				candidate: { amount: 74, currency: 'CZK', approximateEur: 3.07 },
			}),
		]

		const summary = benchmarkSummary(rows)

		expect(summary.byKind.ticket).toMatchObject({ comparable: 1, cheaper: 1, coverage: 1 })
		expect(summary.byKind.seat).toMatchObject({ comparable: 1, cheaper: 1, coverage: 0 })
		expect(summary.byProvider.map(group => group.providerId)).toEqual(['cd-seat', 'es', 'pkp'])
	})
})
