import {
	benchmarkSummary, type ProviderBenchmarkObservation, type ProviderBenchmarkSummary,
} from '../src/lib/provider-benchmark.js'
import {
	SHA256_HEX, nonEmptyString, record, validCheckpoint,
} from './provider-benchmark-report-lib-checks.js'

export interface ProviderBenchmarkCheckpointEnvelope {
	schemaVersion: number
	collectedAt: string
	completed: boolean
	target: number
	providerId: string
	configSha256: string
	observationCount: number
	summary: ProviderBenchmarkSummary
	strictSummary: ProviderBenchmarkSummary
	observations: ProviderBenchmarkObservation[]
}

export interface ProviderBenchmarkPublicationSource {
	path: string
	providerId: string
	target: number
	collectedAt: string
	sha256: string
}

export interface ProviderBenchmarkPublication {
	schemaVersion: 1
	collectedAt: string
	configSha256: string
	sampleWindow: { from: string, to: string }
	sources: ProviderBenchmarkPublicationSource[]
	/** Cheapest complete exact fare, including fully known disadvantages. */
	summary: ProviderBenchmarkSummary
	/** Control view limited to equal-or-better fare conditions. */
	strictSummary: ProviderBenchmarkSummary
	observations: ProviderBenchmarkObservation[]
}

export interface ProviderBenchmarkConfigCohort {
	providerId: string
	target: number
}

export interface ProviderBenchmarkPublicationConfig {
	version: number
	ticketCohorts: ProviderBenchmarkConfigCohort[]
	coverageCohorts: ProviderBenchmarkConfigCohort[]
	seatCohorts: ProviderBenchmarkConfigCohort[]
}

const canonical = (value: unknown): string => {
	if (Array.isArray(value)) {
		return `[${value.map(canonical).join(',')}]`
	}
	if (record(value)) {
		const entries = Object.keys(value).sort()
			.map(key => `${JSON.stringify(key)}:${canonical(value[key])}`)
		return `{${entries.join(',')}}`
	}
	return JSON.stringify(value)
}

export const parseProviderBenchmarkCheckpoint = (
	value: unknown,
): ProviderBenchmarkCheckpointEnvelope => {
	if (!validCheckpoint(value)) {
		throw new Error('Invalid or incomplete provider benchmark checkpoint')
	}
	const observations = value.observations
	if (new Set(observations.map(row => row.id)).size !== observations.length ||
		observations.some(row => row.providerId !== value.providerId)) {
		throw new Error('Invalid provider benchmark observation set')
	}
	const recomputed = benchmarkSummary(observations, { termsMode: 'known-tradeoffs' })
	const recomputedStrict = benchmarkSummary(observations)
	if (canonical(recomputed) !== canonical(value.summary) ||
		canonical(recomputedStrict) !== canonical(value.strictSummary)) {
		throw new Error('Stored provider benchmark summary does not match raw observations')
	}
	return value as unknown as ProviderBenchmarkCheckpointEnvelope
}

type CohortKind = 'ticket' | 'seat'

const validPublicationConfig = (config: ProviderBenchmarkPublicationConfig, configSha256: string): boolean =>
	config.version === 1 &&
	SHA256_HEX.test(configSha256) &&
	[config.ticketCohorts, config.coverageCohorts, config.seatCohorts].every(Array.isArray)

const validCohort = (cohort: ProviderBenchmarkConfigCohort): boolean =>
	Boolean(cohort) &&
	nonEmptyString(cohort.providerId) &&
	Number.isInteger(cohort.target) &&
	cohort.target >= 1

/** Sum configured targets per provider; one provider must not mix ticket and seat cohorts. */
const expectedCohorts = (
	config: ProviderBenchmarkPublicationConfig,
): Map<string, { kind: CohortKind, target: number }> => {
	const expected = new Map<string, { kind: CohortKind, target: number }>()
	const groups: Array<[ProviderBenchmarkConfigCohort[], CohortKind]> = [
		[config.ticketCohorts, 'ticket'],
		[config.coverageCohorts, 'ticket'],
		[config.seatCohorts, 'seat'],
	]
	for (const [cohorts, kind] of groups) {
		for (const cohort of cohorts) {
			if (!validCohort(cohort)) {
				throw new Error('Invalid provider benchmark publication cohort')
			}
			const current = expected.get(cohort.providerId)
			if (current && current.kind !== kind) {
				throw new Error('Provider benchmark kind is ambiguous')
			}
			expected.set(cohort.providerId, { kind, target: (current?.target ?? 0) + cohort.target })
		}
	}
	return expected
}

/** Reject cherry-picked, duplicate, undersized or wrong-kind publication cohorts. */
export const validateProviderBenchmarkPublicationCohorts = (
	config: ProviderBenchmarkPublicationConfig,
	configSha256: string,
	artifacts: readonly ProviderBenchmarkCheckpointEnvelope[],
): void => {
	if (!validPublicationConfig(config, configSha256)) {
		throw new Error('Invalid provider benchmark publication config')
	}
	const expected = expectedCohorts(config)
	if (expected.size === 0 || artifacts.length !== expected.size ||
		new Set(artifacts.map(artifact => artifact.providerId)).size !== artifacts.length) {
		throw new Error('Provider benchmark publication cohorts are incomplete or duplicated')
	}
	for (const artifact of artifacts) {
		const cohort = expected.get(artifact.providerId)
		const matches = cohort !== undefined &&
			artifact.configSha256 === configSha256 &&
			artifact.target === cohort.target &&
			artifact.observations.every(row => row.kind === cohort.kind)
		if (!matches) {
			throw new Error(`Provider benchmark publication cohort does not match config: ${artifact.providerId}`)
		}
	}
}

export const buildProviderBenchmarkPublication = (
	artifacts: Array<{
		path: string
		sha256: string
		checkpoint: ProviderBenchmarkCheckpointEnvelope
	}>,
): ProviderBenchmarkPublication => {
	if (artifacts.length === 0 || artifacts.some(artifact =>
		!artifact.path || !SHA256_HEX.test(artifact.sha256))) {
		throw new Error('Invalid provider benchmark publication sources')
	}
	const configHashes = new Set(artifacts.map(artifact => artifact.checkpoint.configSha256))
	if (configHashes.size !== 1) {
		throw new Error('Provider benchmark config hashes differ')
	}
	const observations = artifacts.flatMap(artifact => artifact.checkpoint.observations)
		.sort((left, right) => left.departure.localeCompare(right.departure) ||
			left.providerId.localeCompare(right.providerId) || left.id.localeCompare(right.id))
	if (new Set(observations.map(row => row.id)).size !== observations.length) {
		throw new Error('Duplicate provider benchmark observation id')
	}
	const departures = observations.map(row => row.departure).sort()
	const collected = artifacts.map(artifact => artifact.checkpoint.collectedAt).sort()
	return {
		schemaVersion: 1,
		collectedAt: collected.at(-1) as string,
		configSha256: [...configHashes][0] as string,
		sampleWindow: { from: departures[0] as string, to: departures.at(-1) as string },
		sources: artifacts.map(artifact => ({
			path: artifact.path,
			providerId: artifact.checkpoint.providerId,
			target: artifact.checkpoint.target,
			collectedAt: artifact.checkpoint.collectedAt,
			sha256: artifact.sha256,
		})).sort((left, right) => left.providerId.localeCompare(right.providerId)),
		summary: benchmarkSummary(observations, { termsMode: 'known-tradeoffs' }),
		strictSummary: benchmarkSummary(observations),
		observations,
	}
}
