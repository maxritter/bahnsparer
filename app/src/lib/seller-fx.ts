import type { SellerMoney } from './seller-quotes.js'
import type { Transport } from './types.js'

/** The official ECB daily reference-rate feed. */
export const ECB_DAILY_RATES_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml'
/** Weekend-safe maximum age for a daily ECB observation. */
export const DEFAULT_ECB_MAX_AGE_DAYS = 7

const DAY_MS = 24 * 60 * 60 * 1000
const ISO_CURRENCY = /^[A-Z]{3}$/
const XML_NAME = /^[A-Za-z_][A-Za-z0-9_.:-]*/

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

interface XmlTag {
	kind: 'open' | 'close' | 'self'
	name: string
	attributes: Record<string, string>
	depth: number
}

const isoDayMs = (isoDay: string): number | null => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDay)) return null
	const milliseconds = Date.parse(`${isoDay}T00:00:00Z`)
	if (!Number.isFinite(milliseconds)) return null
	return new Date(milliseconds).toISOString().slice(0, 10) === isoDay ? milliseconds : null
}

const xmlEntitiesAreValid = (value: string): boolean =>
	!value.replace(/&(?:amp|lt|gt|apos|quot|#\d+|#x[0-9A-Fa-f]+);/g, '').includes('&')

const parseAttributes = (source: string): Record<string, string> | null => {
	const attributes: Record<string, string> = {}
	let cursor = 0
	while (cursor < source.length) {
		let separated = false
		while (/\s/.test(source[cursor] ?? '')) {
			separated = true
			cursor += 1
		}
		if (cursor === source.length) break
		if (!separated) return null

		const name = XML_NAME.exec(source.slice(cursor))?.[0]
		if (!name) return null
		cursor += name.length
		while (/\s/.test(source[cursor] ?? '')) cursor += 1
		if (source[cursor] !== '=') return null
		cursor += 1
		while (/\s/.test(source[cursor] ?? '')) cursor += 1

		const quote = source[cursor]
		if (quote !== '"' && quote !== '\'') return null
		const end = source.indexOf(quote, cursor + 1)
		if (end < 0 || Object.hasOwn(attributes, name)) return null
		const value = source.slice(cursor + 1, end)
		if (value.includes('<') || !xmlEntitiesAreValid(value)) return null
		attributes[name] = value
		cursor = end + 1
	}
	return attributes
}

const findTagEnd = (xml: string, start: number): number => {
	let quote: '"' | '\'' | null = null
	for (let cursor = start + 1; cursor < xml.length; cursor += 1) {
		const character = xml[cursor]
		if (quote !== null) {
			if (character === quote) quote = null
			continue
		}
		if (character === '"' || character === '\'') quote = character
		else if (character === '<') return -1
		else if (character === '>') return cursor
	}
	return -1
}

const tokenizeXml = (xml: string): XmlTag[] | null => {
	const tags: XmlTag[] = []
	const stack: string[] = []
	let rootCount = 0
	let cursor = 0
	while (cursor < xml.length) {
		const start = xml.indexOf('<', cursor)
		if (start < 0) {
			const tail = xml.slice(cursor)
			if ((stack.length === 0 && tail.trim().length > 0) || !xmlEntitiesAreValid(tail)) return null
			cursor = xml.length
			break
		}
		const text = xml.slice(cursor, start)
		if ((stack.length === 0 && text.trim().length > 0) || !xmlEntitiesAreValid(text)) return null
		if (xml.startsWith('<!--', start)) {
			const end = xml.indexOf('-->', start + 4)
			if (end < 0 || xml.slice(start + 4, end).includes('--')) return null
			cursor = end + 3
			continue
		}
		if (xml.startsWith('<?', start)) {
			const end = xml.indexOf('?>', start + 2)
			if (end < 0) return null
			cursor = end + 2
			continue
		}
		if (xml.startsWith('<!', start)) return null

		const end = findTagEnd(xml, start)
		if (end < 0) return null
		const inner = xml.slice(start + 1, end)
		if (inner.startsWith('/')) {
			const match = /^\/([A-Za-z_][A-Za-z0-9_.:-]*)\s*$/.exec(inner)
			if (!match || stack.pop() !== match[1]) return null
			tags.push({ kind: 'close', name: match[1], attributes: {}, depth: stack.length })
			cursor = end + 1
			continue
		}

		const selfClosing = /\/\s*$/.test(inner)
		const content = selfClosing ? inner.replace(/\/\s*$/, '') : inner
		const name = XML_NAME.exec(content)?.[0]
		if (!name) return null
		const attributes = parseAttributes(content.slice(name.length))
		if (!attributes) return null
		if (stack.length === 0) {
			rootCount += 1
			if (rootCount > 1) return null
		}
		tags.push({
			kind: selfClosing ? 'self' : 'open',
			name,
			attributes,
			depth: stack.length,
		})
		if (!selfClosing) stack.push(name)
		cursor = end + 1
	}
	return stack.length === 0 && rootCount === 1 && tags.length > 0 ? tags : null
}

const localName = (name: string): string => name.slice(name.lastIndexOf(':') + 1)

const hasOnlyAttributes = (attributes: Record<string, string>, names: string[]): boolean => {
	const actual = Object.keys(attributes)
	return actual.length === names.length && names.every(name => Object.hasOwn(attributes, name))
}

/** Parse and fully validate the official ECB daily XML shape. */
export const parseEcbDailyRates = (xml: string): EcbRateTable | null => {
	const tags = tokenizeXml(xml)
	if (!tags || tags[0]?.kind !== 'open' || localName(tags[0].name) !== 'Envelope') return null
	if (tags.at(-1)?.kind !== 'close' || localName(tags.at(-1)?.name ?? '') !== 'Envelope') return null

	let observedOn: string | null = null
	let activeRateDepth: number | null = null
	const unitsPerEuro: Record<string, number> = { EUR: 1 }
	let rateCount = 0

	for (const tag of tags) {
		if (tag.kind === 'close') {
			if (activeRateDepth === tag.depth && localName(tag.name) === 'Cube') activeRateDepth = null
			continue
		}
		if (localName(tag.name) !== 'Cube') {
			if (activeRateDepth !== null && tag.depth > activeRateDepth) return null
			continue
		}

		const hasTime = Object.hasOwn(tag.attributes, 'time')
		const hasCurrency = Object.hasOwn(tag.attributes, 'currency')
		const hasRate = Object.hasOwn(tag.attributes, 'rate')
		if (hasTime) {
			if (
				tag.kind !== 'open' || observedOn !== null || activeRateDepth !== null ||
				!hasOnlyAttributes(tag.attributes, ['time']) || isoDayMs(tag.attributes.time) === null
			) return null
			observedOn = tag.attributes.time
			activeRateDepth = tag.depth
			continue
		}
		if (!hasCurrency && !hasRate) {
			if (activeRateDepth !== null && tag.depth > activeRateDepth) return null
			continue
		}
		if (
			activeRateDepth === null || tag.depth !== activeRateDepth + 1 || tag.kind !== 'self' ||
			!hasOnlyAttributes(tag.attributes, ['currency', 'rate'])
		) return null

		const currency = tag.attributes.currency
		const rateText = tag.attributes.rate
		if (!ISO_CURRENCY.test(currency) || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(rateText)) return null
		const rate = Number(rateText)
		if (!Number.isFinite(rate) || rate <= 0 || Object.hasOwn(unitsPerEuro, currency)) return null
		unitsPerEuro[currency] = rate
		rateCount += 1
	}

	if (observedOn === null || activeRateDepth !== null || rateCount === 0) return null
	return Object.freeze({
		source: 'ECB' as const,
		baseCurrency: 'EUR' as const,
		observedOn,
		unitsPerEuro: Object.freeze(unitsPerEuro),
	})
}

const rateTableIsValid = (table: EcbRateTable): boolean => {
	if (table.source !== 'ECB' || table.baseCurrency !== 'EUR' || isoDayMs(table.observedOn) === null) return false
	const rates = table.unitsPerEuro
	if (!rates || typeof rates !== 'object' || rates.EUR !== 1) return false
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
	if (observedMs === null) return false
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
	if (!sellerMoneyIsValid(money) || !table || !ecbRateTableIsCurrent(table, nowMs, maxAgeDays)) return null
	const unitsPerEuro = table.unitsPerEuro[money.currency]
	if (!Number.isFinite(unitsPerEuro) || unitsPerEuro <= 0) return null
	const approximateEur = money.amount / unitsPerEuro
	if (!Number.isFinite(approximateEur)) return null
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
	if (!Number.isFinite(referenceEur) || referenceEur <= 0) return null
	const conversion = convertSellerMoneyToEur(money, table, nowMs, maxAgeDays)
	if (!conversion) return null
	const beforeCardFee = referenceEur - conversion.approximateEur
	if (!Number.isFinite(beforeCardFee) || beforeCardFee <= 0) return null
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

	const rates = async (): Promise<EcbRateLoadResult> => {
		const currentMs = nowMs()
		if (cached && ecbRateTableIsCurrent(cached, currentMs, maxAgeDays)) {
			return { kind: 'success', table: cached }
		}
		if (inFlight !== null) return inFlight

		const request = async (): Promise<EcbRateLoadResult> => {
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
				return {
					kind: 'failure',
					failure: {
						code: 'http',
						status: response.status,
						retryable: response.status === 429 || response.status >= 500,
					},
				}
			}

			const table = parseEcbDailyRates(response.body)
			if (!table) {
				return { kind: 'failure', failure: { code: 'invalid-response', retryable: false } }
			}
			if (!ecbRateTableIsCurrent(table, currentMs, maxAgeDays)) {
				return { kind: 'failure', failure: { code: 'stale', retryable: true } }
			}
			cached = table
			return { kind: 'success', table }
		}

		const pending = request()
		inFlight = pending
		try {
			return await pending
		} finally {
			if (inFlight === pending) inFlight = null
		}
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
