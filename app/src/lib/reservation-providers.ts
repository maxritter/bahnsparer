import { CURRENCY_CODE } from './reservation-providers-ecb.js'
import { mixedProviderResult, type ProviderRow, type TrainResult } from './reservation-providers-mix.js'
import type { Leg } from './types.js'

export { compareReservationPrices } from './reservation-providers-compare.js'
export { createEcbCurrencyConverter } from './reservation-providers-ecb.js'

export interface Money {
	amount: number
	currency: string
}

export interface ReservationRequest {
	train: Leg
	firstClass: boolean
	/** The comparison is deliberately per seat; party-specific booking stays with the provider. */
	seats: number
}

export interface ReservationBooking {
	url: string
	precision: 'fare'
	/** The provider either accepts an exact public link or is prepared in a controlled same-origin WebView. */
	automation: 'direct-link' | 'same-origin-webview'
}

export type ReservationProviderQuote =
	| { kind: 'available', price: Money, booking: ReservationBooking }
	| { kind: 'unavailable' }

export interface ReservationProvider {
	id: string
	name: string
	experimental: boolean
	supports (request: ReservationRequest): boolean
	quote (request: ReservationRequest): Promise<ReservationProviderQuote>
}

export interface CurrencyRate {
	currency: string
	unitsPerEuro: number
	observedOn: string
}

export interface EuroAmount {
	amount: number
	rate: CurrencyRate | null
}

export interface CurrencyConverter {
	toEuro (money: Money): Promise<EuroAmount | null>
}

interface ProviderResultBase {
	providerId: string
	providerName: string
	experimental: boolean
}

/** One train's share of a provider's quote; a journey with a transfer has two. */
export interface ReservationTrainQuote {
	train: Leg
	price: Money
	priceEur: number | null
	booking: ReservationBooking
	/** Present on freshly quoted results, required for a mixed-provider checkout. */
	providerId?: string
	providerName?: string
	rate?: CurrencyRate | null
}

export type ReservationProviderResult =
	| ProviderResultBase & {
		kind: 'available'
		/** The sum over every reservable train of the connection. */
		price: Money
		priceEur: number | null
		rate: CurrencyRate | null
		/** A mixed EUR total may contain multiple independently converted currencies. */
		approximate?: boolean
		/** The first train's checkout; `trains` carries one per train. */
		booking: ReservationBooking
		trains: ReservationTrainQuote[]
	}
	| ProviderResultBase & { kind: 'unavailable' }
	| ProviderResultBase & { kind: 'error', message: string }

export type DbReservationReference =
	| { kind: 'available', priceEur: number }
	| { kind: 'unavailable' }
	| { kind: 'error', message: string }

export interface ReservationComparison {
	reference: DbReservationReference
	providers: ReservationProviderResult[]
	best: Extract<ReservationProviderResult, { kind: 'available' }> | null
	savingEur: number | null
	savingPercent: number | null
}

const errorMessage = (error: unknown): string =>
	error instanceof Error ? error.message : 'Unbekannter Fehler'

type EuroConversion = (money: Money) => Promise<EuroAmount | null>
type TrainSupport = { kind: 'supported' } | Exclude<TrainResult, { kind: 'available' }>

const rateMatches = (rate: CurrencyRate | null, currency: string): boolean =>
	!rate || (rate.currency === currency && Number.isFinite(rate.unitsPerEuro) && rate.unitsPerEuro > 0)

const usableUnit = (unit: EuroAmount | null, currency: string): unit is EuroAmount =>
	unit !== null && Number.isFinite(unit.amount) && unit.amount >= 0 && rateMatches(unit.rate, currency)

/** Share one rate lookup per currency, including in-flight and failed lookups. */
const sharedConversion = (converter: CurrencyConverter): EuroConversion => {
	const conversions = new Map<string, Promise<EuroAmount | null>>()
	return async money => {
		if (!conversions.has(money.currency)) {
			const unitLookup = Promise.resolve()
				.then(() => converter.toEuro({ amount: 1, currency: money.currency }))
				.catch(() => null)
			conversions.set(money.currency, unitLookup)
		}
		const unit = (await conversions.get(money.currency)) ?? null
		if (!usableUnit(unit, money.currency)) {
			return null
		}
		const amount = unit.rate ? money.amount / unit.rate.unitsPerEuro : money.amount * unit.amount
		return Number.isFinite(amount) && amount >= 0 ? { amount, rate: unit.rate } : null
	}
}

const supportOf = (provider: ReservationProvider, request: ReservationRequest): TrainSupport => {
	try {
		return provider.supports(request) ? { kind: 'supported' } : { kind: 'unavailable' }
	} catch (error) {
		return { kind: 'error', message: errorMessage(error) }
	}
}

const validPrice = (price: Money): boolean =>
	Number.isFinite(price.amount) && price.amount >= 0 && CURRENCY_CODE.test(price.currency)

const quoteTrain = async (
	provider: ReservationProvider,
	request: ReservationRequest,
	support: TrainSupport,
	convert: EuroConversion,
): Promise<TrainResult> => {
	if (support.kind !== 'supported') {
		return support
	}
	try {
		const quote = await provider.quote(request)
		if (quote.kind !== 'available') {
			return quote
		}
		if (!validPrice(quote.price)) {
			return { kind: 'unavailable' }
		}
		const euro = await convert(quote.price)
		return { kind: 'available', quote: {
			train: request.train, price: quote.price, priceEur: euro?.amount ?? null,
			booking: quote.booking, providerId: provider.id, providerName: provider.name,
			rate: euro?.rate ?? null,
		} }
	} catch (error) {
		return { kind: 'error', message: errorMessage(error) }
	}
}

/** Every train quoted by one provider, or null when it supports none of them. */
const quoteProvider = async (
	provider: ReservationProvider,
	requests: ReservationRequest[],
	convert: EuroConversion,
): Promise<ProviderRow | null> => {
	const pairs = requests.map(train => ({ train, support: supportOf(provider, train) }))
	if (pairs.every(({ support }) => support.kind === 'unavailable')) {
		return null
	}
	const trains = await Promise.all(pairs.map(({ train, support }) =>
		quoteTrain(provider, train, support, convert)))
	return { provider, trains }
}

/** One provider's whole-journey result: every train available in one currency, or why not. */
const providerResult = async (
	{ provider, trains }: ProviderRow,
	trainCount: number,
	convert: EuroConversion,
): Promise<ReservationProviderResult> => {
	const base: ProviderResultBase = {
		providerId: provider.id,
		providerName: provider.name,
		experimental: provider.experimental,
	}
	const failure = trains.find(train => train.kind === 'error')
	if (failure?.kind === 'error') {
		return { ...base, ...failure }
	}
	const available = trains.flatMap(train => train.kind === 'available' ? [train.quote] : [])
	const [first] = available
	if (!first || available.length !== trainCount) {
		return { ...base, kind: 'unavailable' as const }
	}
	const currency = first.price.currency
	if (available.some(quote => quote.price.currency !== currency)) {
		return { ...base, kind: 'error' as const, message: 'Zugpreise in unterschiedlichen Devisen' }
	}
	const price: Money = {
		amount: available.reduce((sum, quote) => sum + quote.price.amount, 0),
		currency,
	}
	const euro = await convert(price)
	const rate = euro?.rate ?? null
	return {
		...base,
		kind: 'available' as const,
		price,
		priceEur: euro?.amount ?? null,
		rate,
		booking: first.booking,
		trains: available,
	}
}

/**
 * Ask every supporting reservation provider while keeping failures independent.
 *
 * Quote each eligible provider/train pair once. Whole-provider offers and an
 * optional cheaper mix both cover EVERY train, against DB's one journey fee.
 * Each train remains one continuous reservation; no intermediate seat changes.
 */
export const quoteReservationProviders = async (
	providers: ReservationProvider[],
	request: ReservationRequest | ReservationRequest[],
	converter: CurrencyConverter,
): Promise<ReservationProviderResult[]> => {
	const requests = Array.isArray(request) ? request : [request]
	if (requests.length === 0) {
		return []
	}
	const convert = sharedConversion(converter)
	const rows = await Promise.all(providers.map(provider => quoteProvider(provider, requests, convert)))
	const active = rows.filter(row => row !== null)
	const results = await Promise.all(active.map(row => providerResult(row, requests.length, convert)))
	const mixed = mixedProviderResult(active, requests.length, results)
	if (mixed) {
		results.push(mixed)
	}
	return results
}
