import { describe, expect, it } from 'vitest'
import {
	buildProviderBenchmarkPublication, parseProviderBenchmarkCheckpoint,
	validateProviderBenchmarkPublicationCohorts,
} from '../../scripts/provider-benchmark-report-lib.js'
import { benchmarkSummary, type ProviderBenchmarkObservation } from '../../src/lib/provider-benchmark.js'

const row = (id: string, providerId = 'sample'): ProviderBenchmarkObservation => ({
	id, kind: 'ticket', providerId, providerName: providerId,
	corridor: 'A - B', departure: `2026-10-${id.padStart(2, '0')}T08:00:00+02:00`,
	exactMatch: true, automaticBooking: true, partyTotalComplete: true,
	itineraryComplete: true, termsKnown: true, termsAtLeastAsGood: true, termTradeoffs: [],
	referenceResult: 'priced', referenceEur: 100,
	candidate: { amount: 80, currency: 'EUR', approximateEur: 80 }, providerResult: 'priced',
})

const checkpoint = (providerId: string, observations: ProviderBenchmarkObservation[]) => ({
	schemaVersion: 1,
	collectedAt: '2026-08-25T08:00:00.000Z', completed: true,
	target: observations.length, providerId, configSha256: 'a'.repeat(64),
	observationCount: observations.length,
	summary: benchmarkSummary(observations, { termsMode: 'known-tradeoffs' }),
	strictSummary: benchmarkSummary(observations),
	observations,
})

describe('provider benchmark publication', () => {
	it('accepts only complete self-consistent checkpoints and recomputes the aggregate', () => {
		const left = parseProviderBenchmarkCheckpoint(checkpoint('left', [row('1', 'left')]))
		const right = parseProviderBenchmarkCheckpoint(checkpoint('right', [row('2', 'right')]))
		const publication = buildProviderBenchmarkPublication([{
			path: 'left.json', sha256: 'b'.repeat(64), checkpoint: left,
		}, {
			path: 'right.json', sha256: 'c'.repeat(64), checkpoint: right,
		}])
		expect(publication).toMatchObject({
			sampleWindow: {
				from: '2026-10-01T08:00:00+02:00', to: '2026-10-02T08:00:00+02:00',
			},
			summary: { total: 2, comparable: 2, cheaper: 2, referenceFailed: 0 },
			strictSummary: { total: 2, comparable: 2, cheaper: 2, referenceFailed: 0 },
		})
	})

	it('rejects incomplete, altered and duplicate data', () => {
		expect(() => parseProviderBenchmarkCheckpoint({
			...checkpoint('sample', [row('1')]), completed: false,
		})).toThrow('incomplete')
		expect(() => parseProviderBenchmarkCheckpoint({
			...checkpoint('sample', [row('1')]), summary: benchmarkSummary([]),
		})).toThrow('does not match')
		const parsed = parseProviderBenchmarkCheckpoint(checkpoint('sample', [row('1')]))
		expect(() => buildProviderBenchmarkPublication([{
			path: 'one.json', sha256: 'b'.repeat(64), checkpoint: parsed,
		}, {
			path: 'two.json', sha256: 'c'.repeat(64), checkpoint: parsed,
		}])).toThrow('Duplicate')
	})

	it('requires every configured cohort at its full target and expected kind', () => {
		const left = parseProviderBenchmarkCheckpoint(checkpoint('left', [row('1', 'left')]))
		const seatRow = { ...row('2', 'seat'), kind: 'seat' as const }
		const seat = parseProviderBenchmarkCheckpoint(checkpoint('seat', [seatRow]))
		const config = {
			version: 1,
			ticketCohorts: [{ providerId: 'left', target: 1 }],
			coverageCohorts: [],
			seatCohorts: [{ providerId: 'seat', target: 1 }],
		}
		expect(() => validateProviderBenchmarkPublicationCohorts(
			config, 'a'.repeat(64), [left, seat],
		)).not.toThrow()
		expect(() => validateProviderBenchmarkPublicationCohorts(
			config, 'a'.repeat(64), [left],
		)).toThrow('incomplete')
		expect(() => validateProviderBenchmarkPublicationCohorts(
			{ ...config, ticketCohorts: [{ providerId: 'left', target: 2 }] },
			'a'.repeat(64), [left, seat],
		)).toThrow('does not match')
		expect(() => validateProviderBenchmarkPublicationCohorts(
			config, 'b'.repeat(64), [left, seat],
		)).toThrow('does not match')
	})

	it('accepts a valid unavailable seat observation with unknown terms', () => {
		const unavailable: ProviderBenchmarkObservation = {
			...row('3', 'seat'),
			kind: 'seat',
			automaticBooking: false,
			partyTotalComplete: false,
			itineraryComplete: false,
			termsKnown: false,
			termsAtLeastAsGood: false,
			referenceResult: 'priced',
			candidate: null,
			providerResult: 'unavailable',
		}
		expect(() => parseProviderBenchmarkCheckpoint(checkpoint('seat', [unavailable])))
			.not.toThrow()
	})
})
