import { RateLimitError, type RequestPool } from './throttle.js'
import type { Leg, Transport } from './types.js'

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
	if (requests.length === 0) return []
	// Share one rate lookup per currency, including in-flight and failed lookups.
	const conversions = new Map<string, Promise<EuroAmount | null>>()
	const convert = async (money: Money): Promise<EuroAmount | null> => {
		if (!conversions.has(money.currency)) {
			conversions.set(money.currency, Promise.resolve().then(() => converter.toEuro({ amount: 1, currency: money.currency })).catch(() => null))
		}
		const unit = await conversions.get(money.currency)
		if (!unit || !Number.isFinite(unit.amount) || unit.amount < 0) return null
		if (unit.rate && (unit.rate.currency !== money.currency || !Number.isFinite(unit.rate.unitsPerEuro) || unit.rate.unitsPerEuro <= 0)) return null
		const amount = unit.rate ? money.amount / unit.rate.unitsPerEuro : money.amount * unit.amount
		return Number.isFinite(amount) && amount >= 0 ? { amount, rate: unit.rate } : null
	}
	type TrainResult = { kind: 'available', quote: ReservationTrainQuote } | { kind: 'unavailable' } | { kind: 'error', message: string }
	const rows = await Promise.all(providers.map(async provider => {
		const supported = requests.map(train => {
			try { return provider.supports(train) } catch (error) { return errorMessage(error) }
		})
		if (supported.every(value => value === false)) return null
		const trains: TrainResult[] = await Promise.all(requests.map(async (train, index): Promise<TrainResult> => {
			const support = supported[index]
			if (typeof support === 'string') return { kind: 'error', message: support }
			if (!support) return { kind: 'unavailable' }
			try {
				const quote = await provider.quote(train)
				if (quote.kind !== 'available') return quote
				if (!Number.isFinite(quote.price.amount) || quote.price.amount < 0 || !/^[A-Z]{3}$/.test(quote.price.currency)) {
					return { kind: 'unavailable' }
				}
				const euro = await convert(quote.price)
				return { kind: 'available', quote: {
					train: train.train, price: quote.price, priceEur: euro?.amount ?? null,
					booking: quote.booking, providerId: provider.id, providerName: provider.name,
					rate: euro?.rate ?? null,
				} }
			} catch (error) {
				return { kind: 'error', message: errorMessage(error) }
			}
		}))
		return { provider, trains }
	}))
	const active = rows.filter(row => row !== null)
	const results: ReservationProviderResult[] = await Promise.all(active
		.map(async ({ provider, trains }): Promise<ReservationProviderResult> => {
			const base: ProviderResultBase = {
				providerId: provider.id,
				providerName: provider.name,
				experimental: provider.experimental,
			}
			const failure = trains.find(train => train.kind === 'error')
			if (failure?.kind === 'error') return { ...base, ...failure }
			const available = trains.flatMap(train => train.kind === 'available' ? [train.quote] : [])
			if (available.length !== requests.length) return { ...base, kind: 'unavailable' as const }
			const currency = available[0]!.price.currency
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
				booking: available[0]!.booking,
				trains: available,
			}
		}))
	if (requests.length < 2) return results
	const cheapest = requests.map((_, index) => active
		.flatMap(row => {
			const train = row.trains[index]
			return train?.kind === 'available' && train.quote.priceEur !== null ? [train.quote] : []
		})
		.sort((left, right) => left.priceEur! - right.priceEur!)[0])
	if (cheapest.some(train => !train)) return results
	const trains = cheapest.filter((train): train is ReservationTrainQuote => train !== undefined)
	if (new Set(trains.map(train => train.providerId)).size < 2) return results
	const priceEur = trains.reduce((sum, train) => sum + train.priceEur!, 0)
	// A tie never adds more shops to the traveller's booking work.
	if (results.some(result => result.kind === 'available' && result.priceEur !== null && result.priceEur <= priceEur + 0.005)) return results
	results.push({
		kind: 'available', providerId: 'mixed', providerName: 'Kombination',
		experimental: active.some(row => row.provider.experimental && trains.some(train => train.providerId === row.provider.id)),
		price: { amount: priceEur, currency: 'EUR' }, priceEur, rate: null,
		approximate: trains.some(train => train.price.currency !== 'EUR'),
		booking: trains[0]!.booking, trains,
	})
	return results
}

/** Compare normalized provider quotes with DB's live reference fee. */
export const compareReservationPrices = (
	reference: DbReservationReference,
	providers: ReservationProviderResult[],
): ReservationComparison => {
	const dbPrice = reference.kind === 'available' && Number.isFinite(reference.priceEur) && reference.priceEur >= 0 ? reference.priceEur : null
	const normalized = providers
		.filter((result): result is Extract<ReservationProviderResult, { kind: 'available' }> =>
			result.kind === 'available' && result.priceEur !== null && Number.isFinite(result.priceEur) && result.priceEur >= 0)
		.sort((left, right) => (left.priceEur ?? Infinity) - (right.priceEur ?? Infinity))
	let best: Extract<ReservationProviderResult, { kind: 'available' }> | null = null
	if (dbPrice !== null) {
		best = normalized.find(result => (result.priceEur ?? Infinity) < dbPrice - 0.005) ?? null
	}
	const savingEur = best === null || best.priceEur === null || dbPrice === null
		? null
		: dbPrice - best.priceEur
	const savingPercent = savingEur !== null && dbPrice !== null && dbPrice > 0
		? Math.round((savingEur / dbPrice) * 100)
		: null
	return {
		reference,
		providers,
		best,
		savingEur,
		savingPercent,
	}
}

const ECB_ENDPOINT = (currency: string): string =>
	`https://data-api.ecb.europa.eu/service/data/EXR/D.${currency}.EUR.SP00.A` +
	'?format=csvdata&lastNObservations=5'
const MAX_RATE_AGE_MS = 7 * 24 * 60 * 60 * 1000
const CACHE_MS = 6 * 60 * 60 * 1000

const parseEcbRate = (csv: string, currency: string, now: Date): CurrencyRate | null => {
	let latest: CurrencyRate | null = null
	for (const line of csv.trim().split(/\r?\n/).slice(1)) {
		const columns = line.split(',')
		if (columns[2] !== currency || columns[3] !== 'EUR') continue
		const unitsPerEuro = Number(columns[7])
		const observedOn = columns[6]
		if (!observedOn || !Number.isFinite(unitsPerEuro) || unitsPerEuro <= 0) continue
		if (!latest || observedOn > latest.observedOn) latest = { currency, unitsPerEuro, observedOn }
	}
	if (!latest) return null
	const observedAt = Date.parse(`${latest.observedOn}T00:00:00Z`)
	if (!Number.isFinite(observedAt) || now.getTime() - observedAt > MAX_RATE_AGE_MS) return null
	return latest
}

/** ECB-backed conversion for provider currencies, cached for the app session. */
export const createEcbCurrencyConverter = ({
	transport, pool, now = () => new Date(),
}: {
	transport: Transport
	pool?: RequestPool
	now?: () => Date
}): CurrencyConverter => {
	const cached = new Map<string, { rate: CurrencyRate, fetchedAt: number }>()
	const fetchRate = async (currency: string): Promise<CurrencyRate | null> => {
		const current = now()
		const existing = cached.get(currency)
		if (existing && current.getTime() - existing.fetchedAt < CACHE_MS) return existing.rate
		const task = async (): Promise<CurrencyRate | null> => {
			const response = await transport({
				url: ECB_ENDPOINT(currency),
				method: 'GET',
				headers: { Accept: 'text/csv', 'Accept-Language': 'de' },
				body: null,
			})
			if (response.status === 429) throw new RateLimitError(response.status)
			if (response.status !== 200) throw new Error(`ECB -> HTTP ${response.status}`)
			return parseEcbRate(response.body, currency, current)
		}
		const rate = pool ? await pool.run(task) : await task()
		if (rate) cached.set(currency, { rate, fetchedAt: current.getTime() })
		return rate
	}

	return {
		async toEuro (money) {
			if (!Number.isFinite(money.amount) || money.amount < 0) return null
			if (money.currency === 'EUR') return { amount: money.amount, rate: null }
			if (!/^[A-Z]{3}$/.test(money.currency)) return null
			const rate = await fetchRate(money.currency)
			return rate ? { amount: money.amount / rate.unitsPerEuro, rate } : null
		},
	}
}
