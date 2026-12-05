import {
	benchmarkSummary, type ProviderBenchmarkObservation, type ProviderBenchmarkSummary,
} from '../src/lib/provider-benchmark.js'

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

const record = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

const canonical = (value: unknown): string => {
	if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
	if (record(value)) return `{${Object.keys(value).sort()
		.map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
	return JSON.stringify(value)
}

const validFx = (candidate: Record<string, unknown>): boolean => {
	if (candidate.currency === 'EUR') return candidate.fx === undefined
	const fx = candidate.fx
	return record(fx) && fx.source === 'ECB' &&
		typeof fx.observedOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fx.observedOn) &&
		typeof fx.unitsPerEuro === 'number' && Number.isFinite(fx.unitsPerEuro) && fx.unitsPerEuro > 0 &&
		fx.cardOrIssuerFxFeesExcluded === true
}

const validTradeoffs = (value: Record<string, unknown>): boolean => {
	if (value.kind !== 'ticket') return (
		value.termsKnown === undefined && value.termTradeoffs === undefined
	) || typeof value.termsKnown === 'boolean' && Array.isArray(value.termTradeoffs) &&
		value.termTradeoffs.length === 0
	if (typeof value.termsKnown !== 'boolean' || !Array.isArray(value.termTradeoffs)) return false
	const allowed = new Set([
		'train-binding', 'validity', 'refund', 'exchange', 'seat-reservation', 'local-transit',
	])
	return value.termTradeoffs.every(tradeoff => record(tradeoff) && allowed.has(String(tradeoff.kind)) &&
		typeof tradeoff.reference === 'string' && tradeoff.reference.length > 0 && tradeoff.reference.length <= 80 &&
		typeof tradeoff.candidate === 'string' && tradeoff.candidate.length > 0 && tradeoff.candidate.length <= 80) &&
		(value.termTradeoffs.length === 0 || value.termsAtLeastAsGood === false)
}

const validObservation = (value: unknown): value is ProviderBenchmarkObservation => {
	if (!record(value)) return false
	const candidate = value.candidate
	const validCandidate = candidate === null || Boolean(record(candidate) &&
		typeof candidate.amount === 'number' && Number.isFinite(candidate.amount) && candidate.amount > 0 &&
		typeof candidate.currency === 'string' && /^[A-Z]{3}$/.test(candidate.currency) &&
			(candidate.approximateEur === null || typeof candidate.approximateEur === 'number' &&
				Number.isFinite(candidate.approximateEur) && candidate.approximateEur > 0) &&
			validFx(candidate))
	const referenceConsistent = value.referenceResult === 'priced'
		? typeof value.referenceEur === 'number' && Number.isFinite(value.referenceEur) && value.referenceEur > 0
		: value.referenceEur === null
	const providerConsistent = value.providerResult === 'priced' ? validCandidate : candidate === null
	return typeof value.id === 'string' && value.id.length > 0 &&
		(value.kind === 'ticket' || value.kind === 'seat') &&
		typeof value.providerId === 'string' && value.providerId.length > 0 &&
		typeof value.providerName === 'string' && value.providerName.length > 0 &&
		typeof value.corridor === 'string' && value.corridor.length > 0 &&
		typeof value.departure === 'string' && Number.isFinite(Date.parse(value.departure)) &&
		typeof value.exactMatch === 'boolean' && typeof value.automaticBooking === 'boolean' &&
			typeof value.partyTotalComplete === 'boolean' && typeof value.itineraryComplete === 'boolean' &&
			typeof value.termsAtLeastAsGood === 'boolean' &&
			validTradeoffs(value) &&
		(value.referenceResult === 'priced' || value.referenceResult === 'unavailable' ||
			value.referenceResult === 'error') &&
		referenceConsistent &&
		(value.providerResult === 'priced' || value.providerResult === 'unavailable' ||
			value.providerResult === 'error') && providerConsistent
}

export const parseProviderBenchmarkCheckpoint = (
	value: unknown,
): ProviderBenchmarkCheckpointEnvelope => {
	if (!record(value) || value.schemaVersion !== 1 || value.completed !== true ||
		typeof value.collectedAt !== 'string' || !Number.isFinite(Date.parse(value.collectedAt)) ||
		typeof value.providerId !== 'string' || value.providerId.length === 0 ||
		typeof value.configSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.configSha256) ||
		!Number.isInteger(value.target) || (value.target as number) < 1 ||
		!Number.isInteger(value.observationCount) || !Array.isArray(value.observations) ||
		value.observationCount !== value.observations.length || value.target !== value.observations.length ||
		value.observations.some(row => !validObservation(row)) || !record(value.summary) ||
		!record(value.strictSummary)) {
		throw new Error('Invalid or incomplete provider benchmark checkpoint')
	}
	const observations = value.observations as ProviderBenchmarkObservation[]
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

/** Reject cherry-picked, duplicate, undersized or wrong-kind publication cohorts. */
export const validateProviderBenchmarkPublicationCohorts = (
	config: ProviderBenchmarkPublicationConfig,
	configSha256: string,
	artifacts: readonly ProviderBenchmarkCheckpointEnvelope[],
): void => {
	if (config.version !== 1 || !/^[a-f0-9]{64}$/.test(configSha256) ||
		!Array.isArray(config.ticketCohorts) || !Array.isArray(config.coverageCohorts) ||
		!Array.isArray(config.seatCohorts)) {
		throw new Error('Invalid provider benchmark publication config')
	}
	const expected = new Map<string, { kind: 'ticket' | 'seat', target: number }>()
	const add = (cohort: ProviderBenchmarkConfigCohort, kind: 'ticket' | 'seat'): void => {
		if (!cohort || typeof cohort.providerId !== 'string' || cohort.providerId.length === 0 ||
			!Number.isInteger(cohort.target) || cohort.target < 1) {
			throw new Error('Invalid provider benchmark publication cohort')
		}
		const current = expected.get(cohort.providerId)
		if (current && current.kind !== kind) throw new Error('Provider benchmark kind is ambiguous')
		expected.set(cohort.providerId, { kind, target: (current?.target ?? 0) + cohort.target })
	}
	for (const cohort of config.ticketCohorts) add(cohort, 'ticket')
	for (const cohort of config.coverageCohorts) add(cohort, 'ticket')
	for (const cohort of config.seatCohorts) add(cohort, 'seat')
	if (expected.size === 0 || artifacts.length !== expected.size ||
		new Set(artifacts.map(artifact => artifact.providerId)).size !== artifacts.length) {
		throw new Error('Provider benchmark publication cohorts are incomplete or duplicated')
	}
	for (const artifact of artifacts) {
		const cohort = expected.get(artifact.providerId)
		if (!cohort || artifact.configSha256 !== configSha256 || artifact.target !== cohort.target ||
			artifact.observations.some(row => row.kind !== cohort.kind)) {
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
		!artifact.path || !/^[a-f0-9]{64}$/.test(artifact.sha256))) {
		throw new Error('Invalid provider benchmark publication sources')
	}
	const configHashes = new Set(artifacts.map(artifact => artifact.checkpoint.configSha256))
	if (configHashes.size !== 1) throw new Error('Provider benchmark config hashes differ')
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
