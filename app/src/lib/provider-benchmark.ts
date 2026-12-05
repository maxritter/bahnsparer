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

export interface BenchmarkDistribution {
	count: number
	min: number
	p25: number
	median: number
	mean: number
	p75: number
	max: number
	median95: { low: number, high: number } | null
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

const round = (value: number): number => Number(value.toFixed(2))

const quantile = (sorted: readonly number[], probability: number): number => {
	if (sorted.length === 0) return 0
	const position = (sorted.length - 1) * probability
	const lower = Math.floor(position)
	const upper = Math.ceil(position)
	const left = sorted[lower] ?? 0
	const right = sorted[upper] ?? left
	return left + (right - left) * (position - lower)
}

const randomGenerator = (seed: number): (() => number) => {
	let state = seed >>> 0
	return () => {
		state += 0x6d2b79f5
		let value = state
		value = Math.imul(value ^ value >>> 15, value | 1)
		value ^= value + Math.imul(value ^ value >>> 7, value | 61)
		return ((value ^ value >>> 14) >>> 0) / 4_294_967_296
	}
}

const distribution = (
	values: readonly number[],
	bootstrapSamples: number,
	seed: number,
): BenchmarkDistribution => {
	const sorted = values.filter(Number.isFinite).sort((left, right) => left - right)
	if (sorted.length === 0) {
		return { count: 0, min: 0, p25: 0, median: 0, mean: 0, p75: 0, max: 0, median95: null }
	}
	let median95: BenchmarkDistribution['median95'] = null
	if (sorted.length >= 10 && bootstrapSamples > 0) {
		const random = randomGenerator(seed)
		const medians: number[] = []
		for (let sample = 0; sample < bootstrapSamples; sample += 1) {
			const drawn = Array.from({ length: sorted.length }, () =>
				sorted[Math.floor(random() * sorted.length)] ?? 0).sort((left, right) => left - right)
			medians.push(quantile(drawn, 0.5))
		}
		medians.sort((left, right) => left - right)
		median95 = { low: round(quantile(medians, 0.025)), high: round(quantile(medians, 0.975)) }
	}
	return {
		count: sorted.length,
		min: round(sorted[0] ?? 0),
		p25: round(quantile(sorted, 0.25)),
		median: round(quantile(sorted, 0.5)),
		mean: round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length),
		p75: round(quantile(sorted, 0.75)),
		max: round(sorted.at(-1) ?? 0),
		median95,
	}
}

const eligible = (
	row: ProviderBenchmarkObservation,
	termsMode: NonNullable<ProviderBenchmarkOptions['termsMode']>,
): boolean =>
	row.providerResult === 'priced' && row.exactMatch && row.automaticBooking &&
	row.partyTotalComplete && row.itineraryComplete &&
	(termsMode === 'strict' ? row.termsAtLeastAsGood : row.termsKnown !== false) &&
	row.candidate !== null && Number.isFinite(row.candidate.amount) && row.candidate.amount > 0 &&
	/^[A-Z]{3}$/.test(row.candidate.currency)

const candidateEur = (row: ProviderBenchmarkObservation): number | null => {
	if (!row.candidate) return null
	const value = row.candidate.currency === 'EUR'
		? row.candidate.amount
		: row.candidate.approximateEur
	return value !== null && Number.isFinite(value) && value > 0 ? value : null
}

const summarize = (
	rows: readonly ProviderBenchmarkObservation[],
	bootstrapSamples: number,
	seed: number,
	termsMode: NonNullable<ProviderBenchmarkOptions['termsMode']>,
): ProviderBenchmarkGroupSummary => {
	let comparable = 0
	let cheaper = 0
	let coverage = 0
	let unavailable = 0
	let failed = 0
	let referenceFailed = 0
	let ineligible = 0
	const cheaperEur: number[] = []
	const cheaperPercent: number[] = []
	const allBenefit: number[] = []
	const checkedBenefit: number[] = []
	for (const row of rows) {
		if (row.referenceResult === 'error') referenceFailed += 1
		if (row.providerResult === 'unavailable') {
			unavailable += 1
			if (row.referenceResult === 'priced' && row.referenceEur !== null &&
				Number.isFinite(row.referenceEur) && row.referenceEur > 0) {
				checkedBenefit.push(0)
			}
			continue
		}
		if (row.providerResult === 'error') {
			failed += 1
			continue
		}
		if (!eligible(row, termsMode)) {
			ineligible += 1
			continue
		}
		const alternative = candidateEur(row)
		if (alternative === null) {
			ineligible += 1
			continue
		}
		if (row.referenceResult === 'error') {
			continue
		}
		if (row.referenceResult === 'unavailable' && row.referenceEur === null) {
			coverage += 1
			continue
		}
		if (row.referenceResult !== 'priced' || row.referenceEur === null ||
			!Number.isFinite(row.referenceEur) || row.referenceEur <= 0) {
			ineligible += 1
			continue
		}
		comparable += 1
		const saving = row.referenceEur - alternative
		const benefit = Math.max(0, saving)
		allBenefit.push(benefit)
		checkedBenefit.push(benefit)
		if (saving > 0.005) {
			cheaper += 1
			cheaperEur.push(saving)
			cheaperPercent.push((saving / row.referenceEur) * 100)
		}
	}
	return {
		total: rows.length,
		comparable,
		cheaper,
		coverage,
		unavailable,
		failed,
		referenceFailed,
		ineligible,
		cheaperSharePercent: comparable > 0 ? round((cheaper / comparable) * 100) : null,
		availabilityPercent: comparable + coverage + unavailable > 0
			? round(((comparable + coverage) / (comparable + coverage + unavailable)) * 100)
			: null,
		conditionalSavingEur: distribution(cheaperEur, bootstrapSamples, seed),
		conditionalSavingPercent: distribution(cheaperPercent, bootstrapSamples, seed + 1),
		allComparableBenefitEur: distribution(allBenefit, bootstrapSamples, seed + 2),
		allCheckedBenefitEur: distribution(checkedBenefit, bootstrapSamples, seed + 3),
	}
}

/** Compute claim-safe aggregate, per-kind and per-provider benchmark results. */
export const benchmarkSummary = (
	rows: readonly ProviderBenchmarkObservation[],
	{
		bootstrapSamples = 5_000, seed = 20_260_824, termsMode = 'strict',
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
