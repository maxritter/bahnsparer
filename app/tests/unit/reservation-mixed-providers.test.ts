import { describe, expect, it, vi } from 'vitest'
import {
	compareReservationPrices, quoteReservationProviders,
	type CurrencyConverter, type ReservationProvider, type ReservationRequest,
} from '../../src/lib/reservation-providers.js'
import { makeLeg, required } from '../support/factories.js'

const requests: ReservationRequest[] = ['101', '202'].map(number => ({
	firstClass: false, seats: 1,
	train: makeLeg({ line: `EC ${number}`, product: 'EC', category: 'EC', number, from: 'A', to: 'B',
		fromExtId: '8000001', toExtId: '8000002',
		departure: `2026-09-17T${number === '101' ? '08' : '12'}:00:00+02:00`,
		arrival: `2026-09-17T${number === '101' ? '10' : '14'}:00:00+02:00` }),
}))

const converter: CurrencyConverter = { toEuro: async money => money.currency === 'EUR'
	? { amount: money.amount, rate: null }
	: money.currency === 'CZK' ? { amount: money.amount / 25, rate: { currency: 'CZK', unitsPerEuro: 25, observedOn: '2026-09-17' } } : null }

const provider = (id: string, prices: Record<string, number>, currency = 'EUR'): ReservationProvider => ({
	id, name: id.toUpperCase(), experimental: false,
	supports: request => required(request.train.number, 'train number') in prices,
	quote: vi.fn<ReservationProvider['quote']>(async request => ({ kind: 'available', price: { amount: prices[required(request.train.number, 'train number')], currency },
		booking: { url: `https://example.com/${id}/${request.train.number}`, precision: 'fare', automation: 'direct-link' } })),
})

describe('continuous reservations across different providers', () => {
	it('combines different coverage per train without asking unsupported providers or duplicating quote calls', async () => {
		const cd = provider('cd', { '101': 50 }, 'CZK')
		const mav = provider('mav', { '202': 1.5 })
		const results = await quoteReservationProviders([cd, mav], requests, converter)
		const mixed = results.find(result => result.providerId === 'mixed')
		expect(mixed).toMatchObject({ kind: 'available', priceEur: 3.5, approximate: true,
			trains: [{ providerId: 'cd', price: { amount: 50, currency: 'CZK' }, priceEur: 2 }, { providerId: 'mav', priceEur: 1.5 }] })
		if (mixed?.kind !== 'available') throw new Error('Missing mixed reservation')
		expect(mixed.trains.map(item => item.booking.url)).toEqual(['https://example.com/cd/101', 'https://example.com/mav/202'])
		expect(mixed.trains.map(item => item.train)).toEqual(requests.map(item => item.train))
		expect(cd.quote).toHaveBeenCalledTimes(1)
		expect(mav.quote).toHaveBeenCalledTimes(1)
		expect(compareReservationPrices({ kind: 'available', priceEur: 5.5 }, results).savingEur).toBe(2)
	})

	it('finds a cheaper combination even when both providers cover the whole journey', async () => {
		const results = await quoteReservationProviders([
			provider('a', { '101': 1, '202': 4 }), provider('b', { '101': 3, '202': 2 }),
		], requests, converter)
		expect(results.find(result => result.providerId === 'mixed')).toMatchObject({ kind: 'available', priceEur: 3 })
		expect(results.filter(result => result.providerId !== 'mixed').map(result => result.kind === 'available' && result.priceEur)).toEqual([5, 5])
	})

	it('keeps a good quote when another train from that provider fails', async () => {
		const a = provider('a', { '101': 1, '202': 4 })
		a.quote = async item => {
			if (item.train.number === '202') throw new Error('Provider unavailable')
			return { kind: 'available', price: { amount: 1, currency: 'EUR' }, booking: { url: 'https://example.com/a', precision: 'fare', automation: 'direct-link' } }
		}
		const results = await quoteReservationProviders([a, provider('b', { '202': 2 })], requests, converter)
		expect(results.find(result => result.providerId === 'a')).toMatchObject({ kind: 'error' })
		expect(results.find(result => result.providerId === 'mixed')).toMatchObject({ kind: 'available', priceEur: 3 })
	})

	it.each([NaN, Infinity, -1])('rejects an invalid native amount %s from a combination', async amount => {
		const results = await quoteReservationProviders([provider('a', { '101': amount }), provider('b', { '202': 1 })], requests, converter)
		expect(results.find(result => result.providerId === 'mixed')).toBeUndefined()
	})

	it('does not complete a partial journey or invent an unavailable currency conversion', async () => {
		for (const providers of [[provider('a', { '101': 1 })], [provider('a', { '101': 1 }, 'HUF'), provider('b', { '202': 1 })]]) {
			const results = await quoteReservationProviders(providers, requests, converter)
			expect(results.find(result => result.providerId === 'mixed')).toBeUndefined()
			expect(compareReservationPrices({ kind: 'available', priceEur: 5.5 }, results).best).toBeNull()
		}
	})

	it('does not introduce another booking when one provider is equally cheap or cheaper', async () => {
		const results = await quoteReservationProviders([
			provider('a', { '101': 1, '202': 2 }), provider('b', { '101': 1, '202': 3 }),
		], requests, converter)
		expect(results.find(result => result.providerId === 'mixed')).toBeUndefined()
		expect(compareReservationPrices({ kind: 'available', priceEur: 5.5 }, results).best?.providerId).toBe('a')
	})

	it('never splits one train into multiple reservations', async () => {
		const results = await quoteReservationProviders([provider('a', { '101': 1 }), provider('b', { '101': 2 })], requests[0], converter)
		expect(results.find(result => result.providerId === 'mixed')).toBeUndefined()
		expect(results.every(result => result.kind === 'available' && result.trains.length === 1)).toBe(true)
	})

	it('shares in-flight conversion across provider/train quotes in the same currency', async () => {
		const toEuro = vi.fn(converter.toEuro)
		await quoteReservationProviders([
			provider('a', { '101': 25, '202': 100 }, 'CZK'), provider('b', { '101': 75, '202': 50 }, 'CZK'),
		], requests, { toEuro })
		expect(toEuro).toHaveBeenCalledTimes(1)
	})

	it.each([Infinity, -1, 0, NaN])('rejects invalid conversion divisor %s rather than inventing a cheap mixed total', async unitsPerEuro => {
		const results = await quoteReservationProviders([
			provider('a', { '101': 50 }, 'CZK'), provider('b', { '202': 2 }),
		], requests, { toEuro: async money => money.currency === 'EUR' ? { amount: money.amount, rate: null }
			: { amount: 0, rate: { currency: 'CZK', unitsPerEuro, observedOn: '2026-09-17' } } })
		expect(results.find(result => result.providerId === 'mixed')).toBeUndefined()
	})

	it('keeps other native prices but offers no mix when conversion fails', async () => {
		const results = await quoteReservationProviders([
			provider('a', { '101': 50 }, 'CZK'), provider('b', { '202': 2 }),
		], requests, { toEuro: async () => { throw new Error('FX unavailable') } })
		expect(results.find(result => result.providerId === 'mixed')).toBeUndefined()
	})

	it('isolates a failing eligibility check without losing the other providers', async () => {
		const broken = provider('broken', {})
		broken.supports = () => { throw new Error('Broken station mapping') }
		const results = await quoteReservationProviders([
			broken, provider('a', { '101': 1 }), provider('b', { '202': 2 }),
		], requests, converter)
		expect(results.find(result => result.providerId === 'broken')).toMatchObject({ kind: 'error' })
		expect(broken.quote).not.toHaveBeenCalled()
		expect(results.find(result => result.providerId === 'mixed')).toMatchObject({ priceEur: 3 })
		expect(compareReservationPrices({ kind: 'available', priceEur: Infinity }, results).savingEur).toBeNull()
	})
})
