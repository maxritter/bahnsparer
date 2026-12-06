// The cheaper mixed-provider offer across a journey's trains (`reservation-providers.ts`).

import { TIE_EUR } from './reservation-providers-compare.js'
import type {
	ReservationProvider, ReservationProviderResult, ReservationTrainQuote,
} from './reservation-providers.js'

export type TrainResult =
	| { kind: 'available', quote: ReservationTrainQuote }
	| { kind: 'unavailable' }
	| { kind: 'error', message: string }

/** One provider's answer for every train of the journey, in request order. */
export interface ProviderRow {
	provider: ReservationProvider
	trains: TrainResult[]
}

type EuroQuote = ReservationTrainQuote & { priceEur: number }

const hasEuroPrice = (quote: ReservationTrainQuote): quote is EuroQuote => quote.priceEur !== null

const euroQuoteOf = (train: TrainResult | undefined): EuroQuote | null =>
	train?.kind === 'available' && hasEuroPrice(train.quote) ? train.quote : null

/** The first provider's cheapest EUR quote for the train at `index`. */
const cheapestQuoteAt = (rows: ProviderRow[], index: number): EuroQuote | null => {
	let cheapest: EuroQuote | null = null
	for (const row of rows) {
		const quote = euroQuoteOf(row.trains[index])
		if (quote && (cheapest === null || quote.priceEur < cheapest.priceEur)) {
			cheapest = quote
		}
	}
	return cheapest
}

const isPresent = <T>(value: T | null): value is T => value !== null

const wholeProviderAtMost = (result: ReservationProviderResult, priceEur: number): boolean =>
	result.kind === 'available' && result.priceEur !== null && result.priceEur <= priceEur + TIE_EUR

const usesExperimental = (rows: ProviderRow[], trains: ReservationTrainQuote[]): boolean =>
	rows.some(row => row.provider.experimental && trains.some(train => train.providerId === row.provider.id))

/**
 * The cheapest provider per train, when that spreads over at least two shops
 * and beats every whole-provider offer. Null otherwise.
 */
export const mixedProviderResult = (
	rows: ProviderRow[],
	trainCount: number,
	results: ReservationProviderResult[],
): ReservationProviderResult | null => {
	if (trainCount < 2) {
		return null
	}
	const cheapest = Array.from({ length: trainCount }, (_, index) => cheapestQuoteAt(rows, index))
	const trains = cheapest.filter(isPresent)
	const [first] = trains
	if (!first || trains.length !== cheapest.length) {
		return null
	}
	if (new Set(trains.map(train => train.providerId)).size < 2) {
		return null
	}
	const priceEur = trains.reduce((sum, train) => sum + train.priceEur, 0)
	// A tie never adds more shops to the traveller's booking work.
	if (results.some(result => wholeProviderAtMost(result, priceEur))) {
		return null
	}
	return {
		kind: 'available', providerId: 'mixed', providerName: 'Kombination',
		experimental: usesExperimental(rows, trains),
		price: { amount: priceEur, currency: 'EUR' }, priceEur, rate: null,
		approximate: trains.some(train => train.price.currency !== 'EUR'),
		booking: first.booking, trains,
	}
}
