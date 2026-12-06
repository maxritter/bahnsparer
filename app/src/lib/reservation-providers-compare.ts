// DB's reservation fee against the normalized provider quotes (`reservation-providers.ts`).

import type {
	DbReservationReference, ReservationComparison, ReservationProviderResult,
} from './reservation-providers.js'

type AvailableProviderResult = Extract<ReservationProviderResult, { kind: 'available' }>

/** Half a cent: below that two EUR totals are the same price. */
export const TIE_EUR = 0.005

const referencePrice = (reference: DbReservationReference): number | null =>
	reference.kind === 'available' && Number.isFinite(reference.priceEur) && reference.priceEur >= 0
		? reference.priceEur
		: null

const hasUsableEuroPrice = (
	result: ReservationProviderResult,
): result is AvailableProviderResult & { priceEur: number } =>
	result.kind === 'available' && result.priceEur !== null && Number.isFinite(result.priceEur) && result.priceEur >= 0

const savingPercentOf = (savingEur: number | null, dbPrice: number | null): number | null => {
	if (savingEur === null || dbPrice === null || dbPrice <= 0) {
		return null
	}
	return Math.round((savingEur / dbPrice) * 100)
}

/** Compare normalized provider quotes with DB's live reference fee. */
export const compareReservationPrices = (
	reference: DbReservationReference,
	providers: ReservationProviderResult[],
): ReservationComparison => {
	const dbPrice = referencePrice(reference)
	const normalized = providers
		.filter(hasUsableEuroPrice)
		.sort((left, right) => left.priceEur - right.priceEur)
	const best = dbPrice === null
		? null
		: normalized.find(result => result.priceEur < dbPrice - TIE_EUR) ?? null
	const savingEur = best === null || dbPrice === null ? null : dbPrice - best.priceEur
	return {
		reference,
		providers,
		best,
		savingEur,
		savingPercent: savingPercentOf(savingEur, dbPrice),
	}
}
