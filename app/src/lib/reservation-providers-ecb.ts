// ECB reference rates for reservation provider currencies (`reservation-providers.ts`).

import { RateLimitError, type RequestPool } from './throttle.js'
import type { Transport } from './types.js'
import type { CurrencyConverter, CurrencyRate, EuroAmount, Money } from './reservation-providers.js'

const ECB_ENDPOINT = (currency: string): string =>
	`https://data-api.ecb.europa.eu/service/data/EXR/D.${currency}.EUR.SP00.A` +
	'?format=csvdata&lastNObservations=5'
const MAX_RATE_AGE_MS = 7 * 24 * 60 * 60 * 1000
const CACHE_MS = 6 * 60 * 60 * 1000

/** ISO 4217 code, as providers and the ECB both name currencies. */
export const CURRENCY_CODE = /^[A-Z]{3}$/

/** One CSV row's rate for `currency` against EUR, or null when it is another series or unusable. */
const ecbObservation = (line: string, currency: string): CurrencyRate | null => {
	const columns = line.split(',')
	if (columns[2] !== currency || columns[3] !== 'EUR') {
		return null
	}
	const unitsPerEuro = Number(columns[7])
	const observedOn = columns[6]
	if (!observedOn || !Number.isFinite(unitsPerEuro) || unitsPerEuro <= 0) {
		return null
	}
	return { currency, unitsPerEuro, observedOn }
}

const latestEcbObservation = (csv: string, currency: string): CurrencyRate | null => {
	let latest: CurrencyRate | null = null
	for (const line of csv.trim().split(/\r?\n/).slice(1)) {
		const observation = ecbObservation(line, currency)
		if (observation && (!latest || observation.observedOn > latest.observedOn)) {
			latest = observation
		}
	}
	return latest
}

const parseEcbRate = (csv: string, currency: string, now: Date): CurrencyRate | null => {
	const latest = latestEcbObservation(csv, currency)
	if (!latest) {
		return null
	}
	const observedAt = Date.parse(`${latest.observedOn}T00:00:00Z`)
	if (!Number.isFinite(observedAt) || now.getTime() - observedAt > MAX_RATE_AGE_MS) {
		return null
	}
	return latest
}

const requestEcbRate = async (transport: Transport, currency: string, now: Date): Promise<CurrencyRate | null> => {
	const response = await transport({
		url: ECB_ENDPOINT(currency),
		method: 'GET',
		headers: { Accept: 'text/csv', 'Accept-Language': 'de' },
		body: null,
	})
	if (response.status === 429) {
		throw new RateLimitError(response.status)
	}
	if (response.status !== 200) {
		throw new Error(`ECB -> HTTP ${response.status}`)
	}
	return parseEcbRate(response.body, currency, now)
}

const usableAmount = (money: Money): boolean => Number.isFinite(money.amount) && money.amount >= 0

interface EcbConverterOptions {
	transport: Transport
	pool?: RequestPool
	now?: () => Date
}

/** Rate lookups through the pool, each rate kept for `CACHE_MS`. */
const cachedRateFetcher = ({
	transport, pool, now = () => new Date(),
}: EcbConverterOptions): (currency: string) => Promise<CurrencyRate | null> => {
	const cached = new Map<string, { rate: CurrencyRate, fetchedAt: number }>()
	return async currency => {
		const current = now()
		const existing = cached.get(currency)
		if (existing && current.getTime() - existing.fetchedAt < CACHE_MS) {
			return existing.rate
		}
		const task = (): Promise<CurrencyRate | null> => requestEcbRate(transport, currency, current)
		const rate = pool ? await pool.run(task) : await task()
		if (rate) {
			cached.set(currency, { rate, fetchedAt: current.getTime() })
		}
		return rate
	}
}

/** ECB-backed conversion for provider currencies, cached for the app session. */
export const createEcbCurrencyConverter = (options: EcbConverterOptions): CurrencyConverter => {
	const fetchRate = cachedRateFetcher(options)
	return {
		async toEuro (money): Promise<EuroAmount | null> {
			if (!usableAmount(money)) {
				return null
			}
			if (money.currency === 'EUR') {
				return { amount: money.amount, rate: null }
			}
			if (!CURRENCY_CODE.test(money.currency)) {
				return null
			}
			const rate = await fetchRate(money.currency)
			return rate ? { amount: money.amount / rate.unitsPerEuro, rate } : null
		},
	}
}
