import { describe, expect, it, vi } from 'vitest'
import {
	ECB_DAILY_RATES_URL,
	compareEurReferenceToSeller,
	convertSellerMoneyToEur,
	createEcbRateProvider,
	parseEcbDailyRates,
} from '../../src/lib/seller-fx.js'
import type { Transport } from '../../src/lib/types.js'

const OBSERVED_ON = '2026-08-24'
const MONDAY_NOON = Date.parse('2026-08-24T12:00:00Z')

const CURRENT_RATES = [
	['CZK', '24.100'],
	['HUF', '362.55'],
	['PLN', '4.3078'],
	['CHF', '0.9362'],
]

const dailyXml = (rates = CURRENT_RATES, observedOn = OBSERVED_ON): string =>
	`<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
	<gesmes:subject>Reference rates</gesmes:subject>
	<gesmes:Sender>
		<gesmes:name>European Central Bank</gesmes:name>
	</gesmes:Sender>
	<Cube>
		<Cube time='${observedOn}'>
			${rates.map(([currency, rate]) => `<Cube currency='${currency}' rate='${rate}'/>`).join('\n\t\t\t')}
		</Cube>
	</Cube>
</gesmes:Envelope>`

const successfulTransport = (body = dailyXml()): Transport => vi.fn(async () => ({
	status: 200,
	body,
}))

describe('ECB daily seller FX', () => {
	it('parses current CZK, HUF, PLN and CHF rates with EUR as the base', () => {
		const table = parseEcbDailyRates(dailyXml())

		expect(table).toEqual({
			source: 'ECB',
			baseCurrency: 'EUR',
			observedOn: OBSERVED_ON,
			unitsPerEuro: {
				EUR: 1,
				CZK: 24.1,
				HUF: 362.55,
				PLN: 4.3078,
				CHF: 0.9362,
			},
		})
	})

	it('uses the reciprocal rate without changing the original seller money', () => {
		const table = parseEcbDailyRates(dailyXml())
		const money = { amount: 2410, currency: 'CZK' }

		const converted = convertSellerMoneyToEur(money, table, MONDAY_NOON)

		expect(converted?.approximateEur).toBeCloseTo(100, 8)
		expect(converted?.rate).toEqual({
			source: 'ECB',
			observedOn: OBSERVED_ON,
			currency: 'CZK',
			unitsPerEuro: 24.1,
		})
		expect(converted?.original).toEqual({ amount: 2410, currency: 'CZK' })
		expect(money).toEqual({ amount: 2410, currency: 'CZK' })
	})

	it('uses rate one for EUR while retaining the dated ECB provenance', () => {
		const table = parseEcbDailyRates(dailyXml())

		expect(convertSellerMoneyToEur(
			{ amount: 79.9, currency: 'EUR' },
			table,
			MONDAY_NOON,
		)).toMatchObject({
			approximateEur: 79.9,
			rate: { currency: 'EUR', unitsPerEuro: 1, source: 'ECB' },
		})
	})

	it('accepts a Friday observation through the weekend but rejects it after seven days', () => {
		const table = parseEcbDailyRates(dailyXml(CURRENT_RATES, '2026-08-21'))

		expect(convertSellerMoneyToEur(
			{ amount: 3625.5, currency: 'HUF' },
			table,
			MONDAY_NOON,
		)).not.toBeNull()
		expect(convertSellerMoneyToEur(
			{ amount: 3625.5, currency: 'HUF' },
			table,
			Date.parse('2026-08-29T00:00:01Z'),
		)).toBeNull()
	})

	it.each([
		['negative rate', dailyXml([['CZK', '-24.42']])],
		['duplicate currency', dailyXml([['CZK', '24.42'], ['CZK', '24.43']])],
		['lowercase currency', dailyXml([['czk', '24.42']])],
		['missing rate', dailyXml([['CZK', '']])],
		['malformed XML', dailyXml().replace('</gesmes:Envelope>', '')],
	])('rejects %s', (_label, xml) => {
		expect(parseEcbDailyRates(xml)).toBeNull()
	})

	it('caches one successful table across currencies', async () => {
		const transport = successfulTransport()
		const fx = createEcbRateProvider({ transport, nowMs: () => MONDAY_NOON })

		await expect(fx.toApproximateEur({ amount: 24.1, currency: 'CZK' }))
			.resolves.toMatchObject({ approximateEur: 1 })
		await expect(fx.toApproximateEur({ amount: 0.9362, currency: 'CHF' }))
			.resolves.toMatchObject({ approximateEur: 1 })

		expect(transport).toHaveBeenCalledTimes(1)
		expect(transport).toHaveBeenCalledWith({
			url: ECB_DAILY_RATES_URL,
			method: 'GET',
			headers: { Accept: 'application/xml' },
			body: null,
		})
	})

	it('does not cache HTTP or parse failures and classifies retries', async () => {
		const responses = [
			{ status: 503, body: '' },
			{ status: 200, body: '<not-ecb/>' },
			{ status: 200, body: dailyXml() },
		]
		const transport: Transport = vi.fn(async () => responses.shift() ?? { status: 500, body: '' })
		const fx = createEcbRateProvider({ transport, nowMs: () => MONDAY_NOON })

		await expect(fx.rates()).resolves.toMatchObject({
			kind: 'failure',
			failure: { code: 'http', status: 503, retryable: true },
		})
		await expect(fx.rates()).resolves.toMatchObject({
			kind: 'failure',
			failure: { code: 'invalid-response', retryable: false },
		})
		await expect(fx.rates()).resolves.toMatchObject({ kind: 'success' })
		expect(transport).toHaveBeenCalledTimes(3)
	})

	it('classifies a thrown transport request as a retryable network failure', async () => {
		const transport: Transport = vi.fn(async () => {
			throw new Error('offline')
		})
		const fx = createEcbRateProvider({ transport, nowMs: () => MONDAY_NOON })

		await expect(fx.rates()).resolves.toEqual({
			kind: 'failure',
			failure: { code: 'network', retryable: true },
		})
	})

	it('reports only a positive saving before card fees and keeps the caveat explicit', () => {
		const table = parseEcbDailyRates(dailyXml([['PLN', '4']]))

		expect(compareEurReferenceToSeller(
			100,
			{ amount: 360, currency: 'PLN' },
			table,
			MONDAY_NOON,
		)).toMatchObject({
			referenceEur: 100,
			sellerApproximateEur: 90,
			beforeCardFee: 10,
			percent: 10,
			cardOrIssuerFxFeesExcluded: true,
		})
		expect(compareEurReferenceToSeller(
			100,
			{ amount: 400, currency: 'PLN' },
			table,
			MONDAY_NOON,
		)).toBeNull()
		expect(compareEurReferenceToSeller(
			100,
			{ amount: 440, currency: 'PLN' },
			table,
			MONDAY_NOON,
		)).toBeNull()
	})

	it('fails closed for missing currencies, invalid money and invalid references', () => {
		const table = parseEcbDailyRates(dailyXml())

		expect(convertSellerMoneyToEur(
			{ amount: 100, currency: 'SEK' }, table, MONDAY_NOON,
		)).toBeNull()
		expect(convertSellerMoneyToEur(
			{ amount: -1, currency: 'CHF' }, table, MONDAY_NOON,
		)).toBeNull()
		expect(compareEurReferenceToSeller(
			0, { amount: 10, currency: 'CHF' }, table, MONDAY_NOON,
		)).toBeNull()
	})
})
