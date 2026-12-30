import { describe, expect, it, vi } from 'vitest'
import { createCdReservationProvider } from '../../src/lib/cd-reservation-provider.js'
import {
	createCdReservationBookingResolver, createCdReservationCheckoutStore,
} from '../../src/lib/cd-reservation-checkout.js'
import {
	compareReservationPrices, createEcbCurrencyConverter, quoteReservationProviders,
	type ReservationRequest,
} from '../../src/lib/reservation-providers.js'
import type { RequestPool } from '../../src/lib/throttle.js'
import type { Transport } from '../../src/lib/types.js'
import { makeLeg } from '../support/factories.js'

const immediatePool: RequestPool = { run: task => task(), spacing: () => 0 }

const request: ReservationRequest = {
	train: makeLeg({
		line: 'ICE 1131',
		category: 'ICE',
		number: '1131',
		from: 'Berlin Hbf',
		to: 'Frankfurt(Main)Hbf',
		fromExtId: '8098160',
		toExtId: '8000105',
		departure: '2026-09-02T08:00:00+02:00',
		arrival: '2026-09-02T11:56:00+02:00',
	}),
	firstClass: false,
	seats: 1,
}

const tokenHtml = (token: string): string =>
	`<html><input name="__RequestVerificationToken" value="${token}"></html>`

const connectionHtml = (model: unknown, token = 'list-token'): string =>
	`<input name="__RequestVerificationToken" value="${token}"><script>var model = ${JSON.stringify(model)};\r\n            var isBackNavigation = false;\r\n            new ConnectionList(model);</script>`

const journeyHtml = (model: unknown, token = 'journey-token'): string =>
	`<input name="__RequestVerificationToken" value="${token}"><script>var model = ${JSON.stringify(model)};\r\n            mainForm = new AddServices.AddServicesForm(model);</script>`

const cdConnection = (over: Record<string, unknown> = {}) => ({
	handle: 20534715,
	id: 170333862,
	trains: [{
		trainNum: '1131',
		trainTypeAndNum: 'ICE 1131',
		from: 'Berlin Hbf (tief)',
		fromSR70: 8098160,
		to: 'Frankfurt(Main)Hbf',
		toSr70: 8000105,
		depDate: '2.9.2026',
		depTime: '08:00',
		arrDate: '2.9.2026',
		arrTime: '11:56',
		logos: 0,
		...over,
	}],
})

const reservation = (over: Record<string, unknown> = {}) => ({
	id: 0,
	from: 'Berlin Hbf (tief)',
	to: 'Frankfurt(Main)Hbf',
	departure: '08:00',
	arrival: '11:56',
	train: 'ICE 1131',
	price: -1,
	reservationTypeIDs: [2, 4, 5, 0],
	reservationTypeID: 0,
	passengersCount: 1,
	seatPositionID: 0,
	seatCompartmentID: 1,
	...over,
})

const successfulCdTransport = (
	trainOver: Record<string, unknown> = {},
	reservationOver: Record<string, unknown> = {},
): { transport: Transport, requests: Parameters<Transport>[0][] } => {
	const requests: Parameters<Transport>[0][] = []
	const responses = [
		{ status: 200, body: tokenHtml('bootstrap-token') },
		{ status: 200, body: JSON.stringify({ guid: '772e9880-61bf-4487-9d76-7fff0a3ea66a' }) },
		{ status: 200, body: connectionHtml({ pageType: 0, list: [cdConnection(trainOver)] }) },
		{ status: 200, body: '' },
		{ status: 200, body: journeyHtml({
			onlyReservation: true,
			isBuyOnlyReservation: true,
			serviceReservation: {
				trainsThere: [reservation({ from: 'Berlin Hbf (tief)', ...reservationOver })],
			},
		}) },
		{ status: 200, body: JSON.stringify({
			reservation: { price: 7400, error: null },
			hasError: false,
		}) },
	]
	const transport: Transport = vi.fn(async input => {
		requests.push(input)
		const response = responses.shift()
		if (!response) throw new Error('unexpected request')
		return response
	})
	return { transport, requests }
}

let checkoutSeed = 1
const cdProvider = (transport: Transport) => createCdReservationProvider({
	transport,
	pool: immediatePool,
	resolveExactBooking: createCdReservationBookingResolver(createCdReservationCheckoutStore({
		randomBytes: () => new Uint8Array(32).fill(checkoutSeed++),
	})),
})

describe('\u010cD reservation provider', () => {
	it('quotes one exact live reservation through the public e-shop flow', async () => {
		const { transport, requests } = successfulCdTransport()
		const provider = cdProvider(transport)

		await expect(provider.quote(request)).resolves.toMatchObject({
			kind: 'available',
			price: { amount: 74, currency: 'CZK' },
			booking: { precision: 'fare', automation: 'same-origin-webview' },
		})
		expect(requests.map(item => `${item.method} ${new URL(item.url).pathname}`)).toEqual([
			'GET /en/spojeni-a-jizdenka/',
			'POST /en/spojeni-a-jizdenka/',
			'GET /en/spojeni-a-jizdenka/spojeni-tam/772e9880-61bf-4487-9d76-7fff0a3ea66a',
			'POST /en/spojeni-a-jizdenka/selectconnection/',
			'GET /en/spojeni-a-jizdenka/cesta/772e9880-61bf-4487-9d76-7fff0a3ea66a',
			'POST /en/spojeni-a-jizdenka/ServiceReservationComputePrice/',
		])
		expect(JSON.parse(requests[1].body ?? '{}')).toMatchObject({
			dateTime: { date: '2.9.2026', time: '08:00' },
			params: { onlyDirectConnections: true, maxChanges: '0' },
		})
		expect(JSON.parse(requests[5].body ?? '{}')).toMatchObject({
			reservation: { train: 'ICE 1131', reservationTypeID: 2 },
		})
	})

	it('returns unavailable without selecting an ambiguous or mismatched train', async () => {
		const responses = [
			{ status: 200, body: tokenHtml('bootstrap-token') },
			{ status: 200, body: JSON.stringify({ guid: '772e9880-61bf-4487-9d76-7fff0a3ea66a' }) },
			{ status: 200, body: connectionHtml({
				pageType: 0,
				list: [cdConnection(), cdConnection()],
			}) },
		]
		const transport: Transport = vi.fn(async () => responses.shift() ?? { status: 500, body: '' })
		const provider = cdProvider(transport)

		await expect(provider.quote(request)).resolves.toEqual({ kind: 'unavailable' })
		expect(transport).toHaveBeenCalledTimes(3)
	})

	it('accepts the public railjet label for an exact RJ train', async () => {
		const railjetRequest: ReservationRequest = {
			...request,
			train: { ...request.train, line: 'RJ 384', category: 'RJ', number: '384' },
		}
		const { transport } = successfulCdTransport(
			{ trainNum: '384', trainTypeAndNum: 'railjet 384' },
			{ train: 'railjet 384' },
		)
		const provider = cdProvider(transport)

		await expect(provider.quote(railjetRequest)).resolves.toMatchObject({
			kind: 'available',
			price: { amount: 74, currency: 'CZK' },
		})
	})

	it('starts a fresh public e-shop session after a failed transaction', async () => {
		const { transport: recoveredTransport } = successfulCdTransport()
		let requests = 0
		const transport: Transport = vi.fn(async input => {
			requests += 1
			if (requests === 1) return { status: 200, body: '<html>missing token</html>' }
			return recoveredTransport(input)
		})
		const provider = cdProvider(transport)

		await expect(provider.quote(request)).rejects.toThrow('kein Anfrage-Token')
		await expect(provider.quote(request)).resolves.toMatchObject({ kind: 'available' })
		expect(transport).toHaveBeenCalledTimes(7)
	})

	it('supports 1st-class ICE standalone reservations with Class1 search and first-class handoff', async () => {
		const firstClassRequest: ReservationRequest = { ...request, firstClass: true }
		const { transport, requests } = successfulCdTransport()
		const provider = cdProvider(transport)

		expect(provider.supports(firstClassRequest)).toBe(true)
		await expect(provider.quote(firstClassRequest)).resolves.toMatchObject({
			kind: 'available',
			price: { amount: 74, currency: 'CZK' },
			booking: { precision: 'fare', automation: 'same-origin-webview' },
		})
		expect(JSON.parse(requests[1].body ?? '{}')).toMatchObject({
			services: { serviceClass: 'Class1' },
		})
	})

	it('supports cross-border DE<->AT RJX and DE<->CZ RJ trains with trailing train name suffixes', async () => {
		const mucWien: ReservationRequest = {
			train: makeLeg({
				line: 'RJX 63',
				category: 'RJX',
				number: '63',
				from: 'M\u00fcnchen Hbf',
				to: 'Wien Hbf',
				fromExtId: '8000261',
				toExtId: '8103000',
				departure: '2027-01-14T09:28:00+01:00',
				arrival: '2027-01-14T13:32:00+01:00',
			}),
			firstClass: false,
			seats: 1,
		}
		const { transport: atTransport, requests: atRequests } = successfulCdTransport(
			{
				trainNum: '63', trainTypeAndNum: 'rjx 63',
				from: 'M\u00fcnchen Hbf', fromSR70: 8000261,
				to: 'Wien Hbf', toSr70: 8103000,
				depDate: '14.1.2027', depTime: '09:28', arrDate: '14.1.2027', arrTime: '13:32',
			},
			{ train: 'rjx 63', from: 'M\u00fcnchen Hbf', to: 'Wien Hbf', departure: '09:28', arrival: '13:32' },
		)
		const atProvider = cdProvider(atTransport)
		expect(atProvider.supports(mucWien)).toBe(true)
		await expect(atProvider.quote(mucWien)).resolves.toMatchObject({
			kind: 'available',
			price: { amount: 74, currency: 'CZK' },
		})
		expect(JSON.parse(atRequests[1].body ?? '{}')).toMatchObject({
			stations: {
				from: { name: 'M\u00fcnchen Hbf; Germany' },
				to: { name: 'Wien Hbf; Austria' },
			},
		})

		const berPraha: ReservationRequest = {
			train: makeLeg({
				line: 'RJ 173',
				category: 'RJ',
				number: '173',
				from: 'Berlin Hbf',
				to: 'Prag Hbf',
				fromExtId: '8011160',
				toExtId: '5400014',
				departure: '2027-01-14T09:28:00+01:00',
				arrival: '2027-01-14T13:25:00+01:00',
			}),
			firstClass: false,
			seats: 1,
		}
		const { transport: czTransport, requests: czRequests } = successfulCdTransport(
			{
				trainNum: '173', trainTypeAndNum: 'rj 173 Berliner (Ex5)',
				from: 'Berlin Hbf (tief)', fromSR70: 8098160,
				to: 'Praha hl.n.', toSr70: 5457076,
				depDate: '14.1.2027', depTime: '09:28', arrDate: '14.1.2027', arrTime: '13:25',
			},
			{ train: 'rj 173 Berliner', from: 'Berlin Hbf (tief)', to: 'Praha hl.n.', departure: '09:28', arrival: '13:25' },
		)
		const czProvider = cdProvider(czTransport)
		expect(czProvider.supports(berPraha)).toBe(true)
		await expect(czProvider.quote(berPraha)).resolves.toMatchObject({
			kind: 'available',
			price: { amount: 74, currency: 'CZK' },
		})
		expect(JSON.parse(czRequests[1].body ?? '{}')).toMatchObject({
			stations: {
				from: { name: 'Berlin Hbf; Germany' },
				to: { name: 'Praha hl.n.' },
			},
		})
	})

	it('does not match a longer train number prefix or unsupported foreign countries', async () => {
		const provider = cdProvider(vi.fn())
		expect(provider.supports({ ...request, seats: 2 })).toBe(false)
		expect(provider.supports({
			...request,
			train: { ...request.train, toExtId: '8503000' },
		})).toBe(false)
		const { transport } = successfulCdTransport(
			{ trainNum: '11310', trainTypeAndNum: 'ICE 11310' },
			{ train: 'ICE 11310' },
		)
		await expect(cdProvider(transport).quote(request)).resolves.toEqual({ kind: 'unavailable' })
	})
})

describe('reservation comparison and currency conversion', () => {
	it('converts the current ECB CZK rate and calculates the relative saving', async () => {
		const transport: Transport = vi.fn(async () => ({
			status: 200,
			body: [
				'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE',
				'EXR.D.CZK.EUR.SP00.A,D,CZK,EUR,SP00,A,2026-08-21,24.116',
				'EXR.D.CZK.EUR.SP00.A,D,CZK,EUR,SP00,A,2026-08-24,24.1',
			].join('\n'),
		}))
		const converter = createEcbCurrencyConverter({
			transport,
			now: () => new Date('2026-08-24T16:00:00Z'),
		})
		const providers = await quoteReservationProviders([
			{
				id: 'cd', name: '\u010cD', experimental: true,
				supports: () => true,
				quote: async () => ({
					kind: 'available',
					price: { amount: 74, currency: 'CZK' },
					booking: { url: 'https://www.cd.cz/', precision: 'fare', automation: 'direct-link' },
				}),
			},
		], request, converter)
		const comparison = compareReservationPrices({ kind: 'available', priceEur: 5.5 }, providers)

		expect(providers[0]).toMatchObject({
			kind: 'available',
			priceEur: 74 / 24.1,
			rate: { observedOn: '2026-08-24' },
		})
		expect(comparison.best?.providerId).toBe('cd')
		expect(comparison.savingPercent).toBe(44)
	})

	it('sums a provider over every train of a journey and drops it when one train is missing', async () => {
		const second = { ...request, train: { ...request.train, line: 'ICE 604', number: '604' } }
		const converter = {
			toEuro: async (money: { amount: number, currency: string }) => ({
				amount: money.amount / 24.1,
				rate: { currency: 'CZK', unitsPerEuro: 24.1, observedOn: '2026-08-24' },
			}),
		}
		const providers = await quoteReservationProviders([
			{
				id: 'cd', name: 'ČD', experimental: true,
				supports: () => true,
				quote: async ({ train }) => ({
					kind: 'available',
					price: { amount: train.number === '604' ? 30 : 44, currency: 'CZK' },
					booking: { url: `https://www.cd.cz/${train.number}`, precision: 'fare', automation: 'direct-link' },
				}),
			},
			{
				id: 'mav', name: 'MÁV', experimental: true,
				supports: () => true,
				quote: async ({ train }) => train.number === '604'
					? { kind: 'unavailable' }
					: {
						kind: 'available',
						price: { amount: 1000, currency: 'HUF' },
						booking: { url: 'https://jegy.mav.hu/', precision: 'fare', automation: 'direct-link' },
					},
			},
		], [request, second], converter)

		expect(providers[0]).toMatchObject({
			kind: 'available',
			price: { amount: 74, currency: 'CZK' },
			priceEur: 74 / 24.1,
			booking: { url: 'https://www.cd.cz/1131' },
		})
		expect((providers[0] as { trains: Array<{ train: { number: string | null }, booking: { url: string } }> }).trains
			.map(train => [train.train.number, train.booking.url]))
			.toEqual([['1131', 'https://www.cd.cz/1131'], ['604', 'https://www.cd.cz/604']])
		expect(providers[1]).toMatchObject({ kind: 'unavailable', providerId: 'mav' })
		const comparison = compareReservationPrices({ kind: 'available', priceEur: 5.5 }, providers)
		expect(comparison.best?.providerId).toBe('cd')
		expect(comparison.savingEur).toBeCloseTo(5.5 - 74 / 24.1, 5)
	})

	it('suppresses euro savings when the ECB observation is stale', async () => {
		const transport: Transport = vi.fn(async () => ({
			status: 200,
			body: [
				'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE',
				'EXR.D.CZK.EUR.SP00.A,D,CZK,EUR,SP00,A,2026-08-01,24.1',
			].join('\n'),
		}))
		const converter = createEcbCurrencyConverter({
			transport,
			now: () => new Date('2026-08-24T16:00:00Z'),
		})
		await expect(converter.toEuro({ amount: 74, currency: 'CZK' })).resolves.toBeNull()
	})

	it('converts HUF through the same provider-neutral ECB boundary', async () => {
		const transport: Transport = vi.fn(async () => ({
			status: 200,
			body: [
				'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE',
				'EXR.D.HUF.EUR.SP00.A,D,HUF,EUR,SP00,A,2026-08-24,370',
			].join('\n'),
		}))
		const converter = createEcbCurrencyConverter({
			transport, now: () => new Date('2026-08-25T08:00:00Z'),
		})
		await expect(converter.toEuro({ amount: 740, currency: 'HUF' })).resolves.toEqual({
			amount: 2,
			rate: { currency: 'HUF', unitsPerEuro: 370, observedOn: '2026-08-24' },
		})
		expect(transport).toHaveBeenCalledWith(expect.objectContaining({
			url: expect.stringContaining('/D.HUF.EUR.'),
		}))
	})
})
