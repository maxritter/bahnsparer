import { ISO_CURRENCY, isoDayMs, parseEcbDailyRates } from './seller-fx-ecb.js'
import type { SellerMoney } from './seller-quotes.js'
import type { Transport } from './types.js'

export { parseEcbDailyRates } from './seller-fx-ecb.js'

/** The official ECB daily reference-rate feed. */
export const ECB_DAILY_RATES_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml'
/** Weekend-safe maximum age for a daily ECB observation. */
export const DEFAULT_ECB_MAX_AGE_DAYS = 7

const DAY_MS = 24 * 60 * 60 * 1000

/** One validated ECB table, quoted as foreign-currency units per euro. */
export interface EcbRateTable {
	source: 'ECB'
	baseCurrency: 'EUR'
	observedOn: string
	unitsPerEuro: Readonly<Record<string, number>>
}

/** The exact rate and provenance used for one seller conversion. */
export interface SellerFxAppliedRate {
	source: 'ECB'
	observedOn: string
	currency: string
	unitsPerEuro: number
}

/** An approximate euro value; card and issuer FX charges are deliberately absent. */
export interface SellerEuroApproximation {
	original: SellerMoney
	approximateEur: number
	rate: SellerFxAppliedRate
	cardOrIssuerFxFeesExcluded: true
}

/** A positive alternative-seller saving before any card or issuer FX charge. */
export interface SellerFxComparison {
	referenceEur: number
	seller: SellerMoney
	sellerApproximateEur: number
	beforeCardFee: number
	percent: number
	rate: SellerFxAppliedRate
	cardOrIssuerFxFeesExcluded: true
}

/** A classified reason why no currently usable ECB table was loaded. */
export interface EcbRateFailure {
	code: 'network' | 'http' | 'invalid-response' | 'stale'
	retryable: boolean
	status?: number
}

/** Loading either yields a validated current table or an explicit failure. */
export type EcbRateLoadResult =
	| { kind: 'success', table: EcbRateTable }
	| { kind: 'failure', failure: EcbRateFailure }

/** Session-scoped ECB conversion and saving comparison. */
export interface EcbRateProvider {
	rates (): Promise<EcbRateLoadResult>
	toApproximateEur (money: SellerMoney): Promise<SellerEuroApproximation | null>
	savingAgainstEuro (referenceEur: number, money: SellerMoney): Promise<SellerFxComparison | null>
}

const rateTableIsValid = (table: EcbRateTable): boolean => {
	if (table.source !== 'ECB' || table.baseCurrency !== 'EUR' || isoDayMs(table.observedOn) === null) {
		return false
	}
	const rates = table.unitsPerEuro
	if (!rates || typeof rates !== 'object' || rates.EUR !== 1) {
		return false
	}
	const entries = Object.entries(rates)
	return entries.length > 1 && entries.every(([currency, rate]) =>
		ISO_CURRENCY.test(currency) && Number.isFinite(rate) && rate > 0)
}

/** Whether a validated table is recent enough for a price comparison. */
export const ecbRateTableIsCurrent = (
	table: EcbRateTable,
	nowMs: number,
	maxAgeDays = DEFAULT_ECB_MAX_AGE_DAYS,
): boolean => {
	if (!rateTableIsValid(table) || !Number.isFinite(nowMs) || !Number.isFinite(maxAgeDays) || maxAgeDays < 0) {
		return false
	}
	const observedMs = isoDayMs(table.observedOn)
	if (observedMs === null) {
		return false
	}
	const ageMs = nowMs - observedMs
	return ageMs >= 0 && ageMs <= maxAgeDays * DAY_MS
}

const sellerMoneyIsValid = (money: SellerMoney): boolean =>
	Number.isFinite(money.amount) && money.amount >= 0 && ISO_CURRENCY.test(money.currency)

/** Convert seller money to approximate EUR with explicit ECB provenance and fee caveat. */
export const convertSellerMoneyToEur = (
	money: SellerMoney,
	table: EcbRateTable | null,
	nowMs: number,
	maxAgeDays = DEFAULT_ECB_MAX_AGE_DAYS,
): SellerEuroApproximation | null => {
	if (!sellerMoneyIsValid(money) || !table || !ecbRateTableIsCurrent(table, nowMs, maxAgeDays)) {
		return null
	}
	const unitsPerEuro = table.unitsPerEuro[money.currency]
	if (!Number.isFinite(unitsPerEuro) || unitsPerEuro <= 0) {
		return null
	}
	const approximateEur = money.amount / unitsPerEuro
	if (!Number.isFinite(approximateEur)) {
		return null
	}
	return {
		original: { amount: money.amount, currency: money.currency },
		approximateEur,
		rate: {
			source: 'ECB',
			observedOn: table.observedOn,
			currency: money.currency,
			unitsPerEuro,
		},
		cardOrIssuerFxFeesExcluded: true,
	}
}

/** Return only a proven positive saving before card or issuer FX fees. */
export const compareEurReferenceToSeller = (
	referenceEur: number,
	money: SellerMoney,
	table: EcbRateTable | null,
	nowMs: number,
	maxAgeDays = DEFAULT_ECB_MAX_AGE_DAYS,
): SellerFxComparison | null => {
	if (!Number.isFinite(referenceEur) || referenceEur <= 0) {
		return null
	}
	const conversion = convertSellerMoneyToEur(money, table, nowMs, maxAgeDays)
	if (!conversion) {
		return null
	}
	const beforeCardFee = referenceEur - conversion.approximateEur
	if (!Number.isFinite(beforeCardFee) || beforeCardFee <= 0) {
		return null
	}
	return {
		referenceEur,
		seller: conversion.original,
		sellerApproximateEur: conversion.approximateEur,
		beforeCardFee,
		percent: (beforeCardFee / referenceEur) * 100,
		rate: conversion.rate,
		cardOrIssuerFxFeesExcluded: true,
	}
}

const httpFailure = (status: number): EcbRateLoadResult => ({
	kind: 'failure',
	failure: {
		code: 'http',
		status,
		retryable: status === 429 || status >= 500,
	},
})

const fetchEcbRates = async (
	transport: Transport,
	currentMs: number,
	maxAgeDays: number,
): Promise<EcbRateLoadResult> => {
	let response
	try {
		response = await transport({
			url: ECB_DAILY_RATES_URL,
			method: 'GET',
			headers: { Accept: 'application/xml' },
			body: null,
		})
	} catch {
		return { kind: 'failure', failure: { code: 'network', retryable: true } }
	}
	if (response.status !== 200) {
		return httpFailure(response.status)
	}
	const table = parseEcbDailyRates(response.body)
	if (!table) {
		return { kind: 'failure', failure: { code: 'invalid-response', retryable: false } }
	}
	return ecbRateTableIsCurrent(table, currentMs, maxAgeDays)
		? { kind: 'success', table }
		: { kind: 'failure', failure: { code: 'stale', retryable: true } }
}

/** Create a session-cached ECB seller currency boundary over the injected transport. */
export const createEcbRateProvider = ({
	transport,
	nowMs = () => Date.now(),
	maxAgeDays = DEFAULT_ECB_MAX_AGE_DAYS,
}: {
	transport: Transport
	nowMs?: () => number
	maxAgeDays?: number
}): EcbRateProvider => {
	let cached: EcbRateTable | null = null
	let inFlight: Promise<EcbRateLoadResult> | null = null

	const remember = (result: EcbRateLoadResult): EcbRateLoadResult => {
		if (result.kind === 'success') {
			cached = result.table
		}
		return result
	}

	const load = async (currentMs: number): Promise<EcbRateLoadResult> => {
		const pending = fetchEcbRates(transport, currentMs, maxAgeDays).then(remember)
		inFlight = pending
		try {
			return await pending
		} finally {
			if (inFlight === pending) {
				inFlight = null
			}
		}
	}

	const rates = async (): Promise<EcbRateLoadResult> => {
		const currentMs = nowMs()
		if (cached && ecbRateTableIsCurrent(cached, currentMs, maxAgeDays)) {
			return { kind: 'success', table: cached }
		}
		return inFlight ?? load(currentMs)
	}

	return {
		rates,
		async toApproximateEur (money) {
			const result = await rates()
			return result.kind === 'success'
				? convertSellerMoneyToEur(money, result.table, nowMs(), maxAgeDays)
				: null
		},
		async savingAgainstEuro (referenceEur, money) {
			const result = await rates()
			return result.kind === 'success'
				? compareEurReferenceToSeller(referenceEur, money, result.table, nowMs(), maxAgeDays)
				: null
		},
	}
}
