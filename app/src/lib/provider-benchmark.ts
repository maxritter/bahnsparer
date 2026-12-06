import { distribution, round, type BenchmarkDistribution } from './provider-benchmark-distribution.js'

export type { BenchmarkDistribution } from './provider-benchmark-distribution.js'

export type ProviderBenchmarkKind = 'ticket' | 'seat'
export type ProviderBenchmarkResult = 'priced' | 'unavailable' | 'error'
export type ProviderBenchmarkReferenceResult = 'priced' | 'unavailable' | 'error'

export interface ProviderBenchmarkMoney {
	amount: number
	currency: string
	/** ECB-normalized value used only when the native currency is not EUR. */
	approximateEur: number | null
	fx?: {
		source: 'ECB'
		observedOn: string
		unitsPerEuro: number
		cardOrIssuerFxFeesExcluded: true
	}
}

/** One immutable exact-connection observation from official live sources. */
export interface ProviderBenchmarkObservation {
	id: string
	kind: ProviderBenchmarkKind
	providerId: string
	providerName: string
	corridor: string
	departure: string
	exactMatch: boolean
	automaticBooking: boolean
	partyTotalComplete: boolean
	itineraryComplete: boolean
	/** Complete fare rules were identified; older checkpoints infer this from complete proof. */
	termsKnown?: boolean
	termsAtLeastAsGood: boolean
	termTradeoffs?: Array<{ kind: string, reference: string, candidate: string }>
	referenceResult: ProviderBenchmarkReferenceResult
	referenceEur: number | null
	candidate: ProviderBenchmarkMoney | null
	providerResult: ProviderBenchmarkResult
}

export interface ProviderBenchmarkGroupSummary {
	total: number
	comparable: number
	cheaper: number
	coverage: number
	unavailable: number
	failed: number
	referenceFailed: number
	ineligible: number
	cheaperSharePercent: number | null
	availabilityPercent: number | null
	conditionalSavingEur: BenchmarkDistribution
	conditionalSavingPercent: BenchmarkDistribution
	allComparableBenefitEur: BenchmarkDistribution
	/** User-experienced saving per successful check, including zero when the provider has no offer. */
	allCheckedBenefitEur: BenchmarkDistribution
}

export interface ProviderBenchmarkSummary extends ProviderBenchmarkGroupSummary {
	byKind: Record<ProviderBenchmarkKind, ProviderBenchmarkGroupSummary>
	byProvider: Array<ProviderBenchmarkGroupSummary & { providerId: string, providerName: string }>
}

export interface ProviderBenchmarkOptions {
	bootstrapSamples?: number
	seed?: number
	termsMode?: 'strict' | 'known-tradeoffs'
}

type TermsMode = NonNullable<ProviderBenchmarkOptions['termsMode']>

const positiveFinite = (value: number | null): value is number =>
	value !== null && Number.isFinite(value) && value > 0

const completeProof = (row: ProviderBenchmarkObservation): boolean =>
	row.exactMatch && row.automaticBooking && row.partyTotalComplete && row.itineraryComplete

const acceptableTerms = (row: ProviderBenchmarkObservation, termsMode: TermsMode): boolean =>
	termsMode === 'strict' ? row.termsAtLeastAsGood : row.termsKnown !== false

const validCandidate = (candidate: ProviderBenchmarkMoney | null): boolean =>
	candidate !== null && positiveFinite(candidate.amount) && /^[A-Z]{3}$/.test(candidate.currency)

const eligible = (row: ProviderBenchmarkObservation, termsMode: TermsMode): boolean =>
	row.providerResult === 'priced' && completeProof(row) &&
	acceptableTerms(row, termsMode) && validCandidate(row.candidate)

const candidateEur = (row: ProviderBenchmarkObservation): number | null => {
	if (!row.candidate) {
		return null
	}
	const value = row.candidate.currency === 'EUR'
		? row.candidate.amount
		: row.candidate.approximateEur
	return positiveFinite(value) ? value : null
}

/** DB's checked reference price, when it is a usable positive amount. */
const pricedReference = (row: ProviderBenchmarkObservation): number | null =>
	row.referenceResult === 'priced' && positiveFinite(row.referenceEur) ? row.referenceEur : null

/** Where one observation lands in the summary. */
type RowOutcome =
	| { kind: 'unavailable', checked: boolean }
	| { kind: 'failed' | 'ineligible' | 'reference-error' | 'coverage' }
	| { kind: 'comparable', reference: number, saving: number }

type Comparison = Extract<RowOutcome, { kind: 'comparable' }>

const compareWithReference = (row: ProviderBenchmarkObservation, alternative: number): RowOutcome => {
	if (row.referenceResult === 'error') {
		return { kind: 'reference-error' }
	}
	if (row.referenceResult === 'unavailable' && row.referenceEur === null) {
		return { kind: 'coverage' }
	}
	const reference = pricedReference(row)
	return reference === null
		? { kind: 'ineligible' }
		: { kind: 'comparable', reference, saving: reference - alternative }
}

const classify = (row: ProviderBenchmarkObservation, termsMode: TermsMode): RowOutcome => {
	if (row.providerResult === 'unavailable') {
		return { kind: 'unavailable', checked: pricedReference(row) !== null }
	}
	if (row.providerResult === 'error') {
		return { kind: 'failed' }
	}
	const alternative = eligible(row, termsMode) ? candidateEur(row) : null
	return alternative === null ? { kind: 'ineligible' } : compareWithReference(row, alternative)
}

/** The saving a traveller sees on a successful check: zero when the provider had no offer. */
const checkedBenefit = (outcome: RowOutcome): number[] => {
	if (outcome.kind === 'comparable') {
		return [Math.max(0, outcome.saving)]
	}
	return outcome.kind === 'unavailable' && outcome.checked ? [0] : []
}

const percentOrNull = (part: number, whole: number): number | null =>
	whole > 0 ? round((part / whole) * 100) : null

const summarize = (
	rows: readonly ProviderBenchmarkObservation[],
	bootstrapSamples: number,
	seed: number,
	termsMode: TermsMode,
): ProviderBenchmarkGroupSummary => {
	const outcomes = rows.map(row => classify(row, termsMode))
	const count = (kind: RowOutcome['kind']): number =>
		outcomes.filter(outcome => outcome.kind === kind).length
	const comparisons = outcomes.filter((outcome): outcome is Comparison => outcome.kind === 'comparable')
	const cheaperRows = comparisons.filter(comparison => comparison.saving > 0.005)
	const comparable = comparisons.length
	const coverage = count('coverage')
	const unavailable = count('unavailable')
	return {
		total: rows.length,
		comparable,
		cheaper: cheaperRows.length,
		coverage,
		unavailable,
		failed: count('failed'),
		referenceFailed: rows.filter(row => row.referenceResult === 'error').length,
		ineligible: count('ineligible'),
		cheaperSharePercent: percentOrNull(cheaperRows.length, comparable),
		availabilityPercent: percentOrNull(comparable + coverage, comparable + coverage + unavailable),
		conditionalSavingEur: distribution(
			cheaperRows.map(comparison => comparison.saving), bootstrapSamples, seed),
		conditionalSavingPercent: distribution(
			cheaperRows.map(comparison => (comparison.saving / comparison.reference) * 100),
			bootstrapSamples,
			seed + 1,
		),
		allComparableBenefitEur: distribution(
			comparisons.map(comparison => Math.max(0, comparison.saving)), bootstrapSamples, seed + 2),
		allCheckedBenefitEur: distribution(outcomes.flatMap(checkedBenefit), bootstrapSamples, seed + 3),
	}
}

/** Compute claim-safe aggregate, per-kind and per-provider benchmark results. */
export const benchmarkSummary = (
	rows: readonly ProviderBenchmarkObservation[],
	{
		bootstrapSamples = 5000, seed = 20_260_824, termsMode = 'strict',
	}: ProviderBenchmarkOptions = {},
): ProviderBenchmarkSummary => {
	if (!Number.isInteger(bootstrapSamples) || bootstrapSamples < 0 || bootstrapSamples > 100_000) {
		throw new Error('Invalid bootstrap sample count')
	}
	if (termsMode !== 'strict' && termsMode !== 'known-tradeoffs') {
		throw new Error('Invalid benchmark fare-terms mode')
	}
	const providers = [...new Map(rows.map(row => [row.providerId, row.providerName])).entries()]
		.sort(([left], [right]) => left.localeCompare(right))
	return {
		...summarize(rows, bootstrapSamples, seed, termsMode),
		byKind: {
			ticket: summarize(rows.filter(row => row.kind === 'ticket'), bootstrapSamples, seed + 10, termsMode),
			seat: summarize(rows.filter(row => row.kind === 'seat'), bootstrapSamples, seed + 20, termsMode),
		},
		byProvider: providers.map(([providerId, providerName], index) => ({
			providerId,
			providerName,
			...summarize(
				rows.filter(row => row.providerId === providerId),
				bootstrapSamples,
				seed + 100 + index,
				termsMode,
			),
		})),
	}
}
