import type { ProviderBenchmarkObservation } from '../src/lib/provider-benchmark.js'

export const SHA256_HEX = /^[a-f0-9]{64}$/

const RESULTS: ReadonlySet<unknown> = new Set(['priced', 'unavailable', 'error'])
const OBSERVATION_KINDS: ReadonlySet<unknown> = new Set(['ticket', 'seat'])
const TRADEOFF_KINDS: ReadonlySet<string> = new Set([
	'train-binding', 'validity', 'refund', 'exchange', 'seat-reservation', 'local-transit',
])
const MAX_TRADEOFF_TEXT = 80

export const record = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

export const nonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.length > 0

const positiveNumber = (value: unknown): boolean =>
	typeof value === 'number' && Number.isFinite(value) && value > 0

const instantString = (value: unknown): boolean =>
	typeof value === 'string' && Number.isFinite(Date.parse(value))

const validFx = (candidate: Record<string, unknown>): boolean => {
	if (candidate.currency === 'EUR') {
		return candidate.fx === undefined
	}
	const fx = candidate.fx
	if (!record(fx) || fx.source !== 'ECB') {
		return false
	}
	return typeof fx.observedOn === 'string' &&
		/^\d{4}-\d{2}-\d{2}$/.test(fx.observedOn) &&
		positiveNumber(fx.unitsPerEuro) &&
		fx.cardOrIssuerFxFeesExcluded === true
}

const shortText = (value: unknown): boolean => nonEmptyString(value) && value.length <= MAX_TRADEOFF_TEXT

const validTradeoff = (tradeoff: unknown): boolean =>
	record(tradeoff) &&
	TRADEOFF_KINDS.has(String(tradeoff.kind)) &&
	shortText(tradeoff.reference) &&
	shortText(tradeoff.candidate)

/** Seat rows either omit terms or report known terms without trade-offs. */
const validSeatTerms = (value: Record<string, unknown>): boolean => {
	if (value.termsKnown === undefined && value.termTradeoffs === undefined) {
		return true
	}
	return typeof value.termsKnown === 'boolean' &&
		Array.isArray(value.termTradeoffs) &&
		value.termTradeoffs.length === 0
}

const validTradeoffs = (value: Record<string, unknown>): boolean => {
	if (value.kind !== 'ticket') {
		return validSeatTerms(value)
	}
	if (typeof value.termsKnown !== 'boolean' || !Array.isArray(value.termTradeoffs)) {
		return false
	}
	return value.termTradeoffs.every(validTradeoff) &&
		(value.termTradeoffs.length === 0 || value.termsAtLeastAsGood === false)
}

const validApproximateEur = (value: unknown): boolean => value === null || positiveNumber(value)

const validPricedCandidate = (candidate: unknown): boolean => {
	if (!record(candidate) || !positiveNumber(candidate.amount)) {
		return false
	}
	return typeof candidate.currency === 'string' &&
		/^[A-Z]{3}$/.test(candidate.currency) &&
		validApproximateEur(candidate.approximateEur) &&
		validFx(candidate)
}

const consistentReference = (value: Record<string, unknown>): boolean => {
	if (!RESULTS.has(value.referenceResult)) {
		return false
	}
	return value.referenceResult === 'priced'
		? positiveNumber(value.referenceEur)
		: value.referenceEur === null
}

const consistentProvider = (value: Record<string, unknown>): boolean => {
	if (!RESULTS.has(value.providerResult)) {
		return false
	}
	const candidate = value.candidate
	return value.providerResult === 'priced'
		? candidate === null || validPricedCandidate(candidate)
		: candidate === null
}

const validIdentity = (value: Record<string, unknown>): boolean =>
	nonEmptyString(value.id) &&
	OBSERVATION_KINDS.has(value.kind) &&
	nonEmptyString(value.providerId) &&
	nonEmptyString(value.providerName)

const validJourney = (value: Record<string, unknown>): boolean =>
	nonEmptyString(value.corridor) && instantString(value.departure)

const FLAG_KEYS = [
	'exactMatch', 'automaticBooking', 'partyTotalComplete', 'itineraryComplete', 'termsAtLeastAsGood',
] as const

const validFlags = (value: Record<string, unknown>): boolean =>
	FLAG_KEYS.every(key => typeof value[key] === 'boolean')

export const validObservation = (value: unknown): value is ProviderBenchmarkObservation => {
	if (!record(value) || !validIdentity(value) || !validJourney(value)) {
		return false
	}
	return validFlags(value) &&
		validTradeoffs(value) &&
		consistentReference(value) &&
		consistentProvider(value)
}

const positiveInteger = (value: unknown): boolean => Number.isInteger(value) && (value as number) >= 1

const validCheckpointHeader = (value: Record<string, unknown>): boolean =>
	value.schemaVersion === 1 &&
	value.completed === true &&
	instantString(value.collectedAt) &&
	nonEmptyString(value.providerId)

const validObservationCounts = (value: Record<string, unknown>): boolean => {
	if (!Number.isInteger(value.observationCount) || !Array.isArray(value.observations)) {
		return false
	}
	return value.observationCount === value.observations.length &&
		value.target === value.observations.length &&
		value.observations.every(validObservation)
}

/** Structural checks for a completed provider checkpoint before its summaries are recomputed. */
export const validCheckpoint = (value: unknown): value is Record<string, unknown> & {
	providerId: string
	observations: ProviderBenchmarkObservation[]
} => {
	if (!record(value) || !validCheckpointHeader(value)) {
		return false
	}
	const configured = typeof value.configSha256 === 'string' &&
		SHA256_HEX.test(value.configSha256) &&
		positiveInteger(value.target)
	return configured &&
		validObservationCounts(value) &&
		record(value.summary) &&
		record(value.strictSummary)
}
