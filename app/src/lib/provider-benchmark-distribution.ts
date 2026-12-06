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

export const round = (value: number): number => Number(value.toFixed(2))

const quantile = (sorted: readonly number[], probability: number): number => {
	if (sorted.length === 0) {
		return 0
	}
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

export const distribution = (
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
