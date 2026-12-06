import { describe, expect, it, vi } from 'vitest'
import { createAutomatedSellerBookingLink } from '../../src/lib/seller-checkout-link.js'
import type { EcbRateProvider } from '../../src/lib/seller-fx.js'
import {
	createPkpOperator, PKP_OPERATOR_MAX_CANDIDATES, type PkpOperatorOptions,
} from '../../src/lib/operator-pkp.js'
import { createRequestPool } from '../../src/lib/throttle.js'
import { defaultFareOptions, type Station, type Transport, type TransportResponse } from '../../src/lib/types.js'

const BERLIN: Station = {
	id: '8011102', extId: '8011102', name: 'Berlin Gesundbrunnen',
}
const WARSAW: Station = {
	id: '5100065', extId: '5100065', name: 'Warszawa Centralna',
}

const response = (status: number, body: object | string): TransportResponse => ({
	status,
	body: typeof body === 'string' ? body : JSON.stringify(body),
})

const journeyLeg = (index = 0): Record<string, unknown> => ({
	stacjaWyjazdu: 8011102,
	stacjaPrzyjazdu: 242,
	nrPociagu: 43 + index,
	kategoriaPociagu: 'EC',
	nazwaPociagu: 'Berlin-Warszawa Express',
	dataWyjazdu: `2026-09-18 ${String(7 + index).padStart(2, '0')}:44:00`,
	dataPrzyjazdu: `2026-09-18 ${String(13 + index).padStart(2, '0')}:00:00`,
	uwagi: ['JP', 'RP', 'GA', 'KL'],
})

const journeys = (count = 1): Record<string, unknown> => ({
	polaczenia: Array.from({ length: count }, (_, index) => {
		const leg = journeyLeg(index)
		return {
			pociagi: [leg],
			dataWyjazdu: leg.dataWyjazdu,
			dataPrzyjazdu: leg.dataPrzyjazdu,
			idPolaczenia: index + 2,
			dostepneWPrzedsprzedazy: true,
		}
	}),
	bledy: [],
})

const proposal = (trainNumber: number, expiresAt = '2026-08-24 18:48:27'): Record<string, unknown> => ({
	rodzajMiejscaKod: 1,
	cenaTypKod: 1,
	cenaTypNazwa: '',
	cenaTypHaslo: [],
	klasa: 2,
	cena: 15251 + trainNumber,
	cenaEuro: 'ignored-on-purpose',
	komunikatKod: 0,
	komunikatTekst: '',
	kodPropozycji: `proposal-${trainNumber}`,
	kodyOfert: ['30005'],
	opisyOfert: [{ kodOferty: '30005', nazwaOferty: 'Super Promo International' }],
	czyPropozycjaZwrotna: false,
	czyPropozycjaWymienialna: false,
	oferta: 4,
	podrozni: [{
		dataUrodzenia: null,
		kodZakupowyZnizki: 43,
		cenaBilet: 0,
		cenaRezerwacja: 15251 + trainNumber,
	}],
	dataWaznosciPropozycji: expiresAt,
	elastycznosc: 3,
	zwrotInfo: 'Zwrot biletu i rezerwacji niemo\u017cliwy.',
	blad: false,
})

const prices = (trainNumber: number, expiresAt?: string): Record<string, unknown> => ({
	ceny: [proposal(trainNumber, expiresAt)],
	komunikatTekst: '',
	cache: 0,
	kodKorelacji: 'fixture-correlation',
	bledy: [],
})

const rates: EcbRateProvider = {
	rates: vi.fn<EcbRateProvider['rates']>(async () => ({
		kind: 'success',
		table: {
			source: 'ECB', baseCurrency: 'EUR', observedOn: '2026-08-24', unitsPerEuro: { EUR: 1, PLN: 4 },
		},
	})),
	toApproximateEur: vi.fn<EcbRateProvider['toApproximateEur']>(async money => money.currency === 'PLN' ? {
		original: money,
		approximateEur: Number((money.amount / 4).toFixed(2)),
		rate: { source: 'ECB', observedOn: '2026-08-24', currency: 'PLN', unitsPerEuro: 4 },
		cardOrIssuerFxFeesExcluded: true,
	} : null),
	savingAgainstEuro: vi.fn(async () => null),
}

interface Harness {
	operator: ReturnType<typeof createPkpOperator>
	requests: string[]
	maxActivePrices: () => number
	setNow: (value: number) => void
	resolveExactBooking: PkpOperatorOptions['resolveExactBooking']
}

const operatorOf = ({
	journeyCount = 1,
	expiresAt,
}: {
	journeyCount?: number
	expiresAt?: string
} = {}): Harness => {
	const requests: string[] = []
	let activePrices = 0
	let maxActivePrices = 0
	let now = Date.parse('2026-08-24T16:45:00Z')
	const transport: Transport = vi.fn(async request => {
		requests.push(request.url)
		if (request.url.endsWith('/Pociagi')) return response(200, journeys(journeyCount))
		if (request.url.endsWith('/Sprzedaz')) {
			activePrices += 1
			maxActivePrices = Math.max(maxActivePrices, activePrices)
			await new Promise(resolve => setTimeout(resolve, 2))
			activePrices -= 1
			const body = JSON.parse(request.body ?? '{}') as {
				odcinki?: Array<{ pociagNr?: number }>
			}
			return response(200, prices(body.odcinki?.[0]?.pociagNr ?? 0, expiresAt))
		}
		return response(404, '')
	})
	const resolveExactBooking = vi.fn<NonNullable<PkpOperatorOptions['resolveExactBooking']>>(async context => {
		const link = createAutomatedSellerBookingLink(
			'pkp', context.request, context.proposalId, context.fareName, 'a'.repeat(64),
		)
		return link ? { ...link, precision: 'fare', automation: 'same-origin-webview' } : null
	})
	return {
		operator: createPkpOperator({
			transport,
			rates,
			resolveExactBooking,
			now: () => now,
			requestPool: createRequestPool({ concurrency: 2, spacingMs: 0, retries: 0 }),
		}),
		requests,
		maxActivePrices: () => maxActivePrices,
		setNow: value => { now = value },
		resolveExactBooking,
	}
}

describe('PKP Intercity independent operator', () => {
	it('discovers the opened day and exposes only a fully priced exact checkout', async () => {
		const { operator, requests } = operatorOf()
		expect(operator).toMatchObject({
			role: 'journey-seller',
			surfaces: { dayList: true, calendar: true, background: true },
		})
		const route = operator.serves(BERLIN, WARSAW)
		expect(route).not.toBeNull()
		expect(requests).toEqual([])

		const trips = await operator.day(route!, '2026-09-18', defaultFareOptions())
		expect(trips).toHaveLength(1)
		expect(trips[0]).toMatchObject({
			id: 'pkp-proposal-43',
			providerId: 'pkp',
			operator: 'PKP Intercity',
			departure: '2026-09-18T07:44:00+02:00',
			arrival: '2026-09-18T13:00:00+02:00',
			durationMs: 18_960_000,
			price: 38.23,
			originalPrice: { amount: 152.94, currency: 'PLN' },
			changes: 0,
			departureStation: 'Berlin Gesundbrunnen',
			arrivalStation: 'Warszawa Centralna',
			className: 'Super Promo International',
			booking: { precision: 'fare' },
			itinerary: { legs: [expect.objectContaining({
				trainCategory: 'EC', trainNumber: '43',
			})] },
		})
		expect(operator.bookingLink(route!, '2026-09-18', defaultFareOptions(), trips[0]))
			.toEqual(trips[0]?.booking)
		expect(requests.filter(url => url.endsWith('/Pociagi'))).toHaveLength(1)
		expect(requests.filter(url => url.endsWith('/Sprzedaz'))).toHaveLength(1)
	})

	it('bounds candidate pricing and uses at most two PKP price requests at once', async () => {
		const { operator, requests, maxActivePrices } = operatorOf({ journeyCount: 10 })
		const route = operator.serves(BERLIN, WARSAW)

		const trips = await operator.day(route!, '2026-09-18', defaultFareOptions())
		expect(trips).toHaveLength(PKP_OPERATOR_MAX_CANDIDATES)
		expect(requests.filter(url => url.endsWith('/Sprzedaz')))
			.toHaveLength(PKP_OPERATOR_MAX_CANDIDATES)
		expect(maxActivePrices()).toBe(2)
	})

	it('scans PLN fares without calling or returning the real checkout resolver', async () => {
		const { operator, resolveExactBooking } = operatorOf()
		const route = operator.serves(BERLIN, WARSAW)

		const trips = await operator.scanDay!(route!, '2026-09-18', defaultFareOptions())

		expect(operator.surfaces).toEqual({ dayList: true, calendar: true, background: true })
		expect(trips).toHaveLength(1)
		expect(trips[0]).toMatchObject({
			price: 38.23,
			originalPrice: { amount: 152.94, currency: 'PLN' },
			priceApproximation: { source: 'ECB' },
		})
		expect(trips[0]?.booking).toBeUndefined()
		expect(resolveExactBooking).not.toHaveBeenCalled()
	})

	it('never exposes a proposal too close to expiry and closes an expired prepared checkout', async () => {
		const short = operatorOf({ expiresAt: '2026-08-24 18:45:20' })
		const route = short.operator.serves(BERLIN, WARSAW)
		expect(await short.operator.day(route!, '2026-09-18', defaultFareOptions())).toEqual([])

		const current = operatorOf()
		const currentRoute = current.operator.serves(BERLIN, WARSAW)
		const [trip] = await current.operator.day(currentRoute!, '2026-09-18', defaultFareOptions())
		expect(trip).toBeDefined()
		current.setNow(Date.parse('2026-08-24T16:48:10Z'))
		expect(current.operator.bookingLink(
			currentRoute!, '2026-09-18', defaultFareOptions(), trip,
		)).toEqual({ href: '', precision: 'fare' })
	})

	it('blocks every unproven passenger, class and route shape before networking', async () => {
		const { operator, requests } = operatorOf()
		expect(operator.matchesLeg).toBeUndefined()
		expect(operator.blocks({ ...defaultFareOptions(), firstClass: true })).toBe('first-class')
		expect(operator.blocks({
			...defaultFareOptions(),
			travellers: [{ type: 'ERWACHSENER', age: 26, bahncard: null }],
		})).toBe('party')
		expect(operator.blocks({
			...defaultFareOptions(),
			travellers: [{ type: 'ERWACHSENER', age: 30, bahncard: 'BC25_2' }],
		})).toBeNull()
		expect(operator.serves(BERLIN, { id: '8000261', extId: '8000261', name: 'M\u00fcnchen Hbf' }))
			.toBeNull()
		expect(requests).toEqual([])
	})

	it('does not expose a priced journey without its exact prepared checkout', async () => {
		const transport: Transport = vi.fn(async request => {
			if (request.url.endsWith('/Pociagi')) return response(200, journeys())
			if (request.url.endsWith('/Sprzedaz')) return response(200, prices(43))
			return response(404, '')
		})
		const operator = createPkpOperator({
			transport,
			rates,
			resolveExactBooking: async () => null,
			now: () => Date.parse('2026-08-24T16:45:00Z'),
			requestPool: createRequestPool({ concurrency: 2, spacingMs: 0, retries: 0 }),
		})
		const route = operator.serves(BERLIN, WARSAW)

		expect(await operator.day(route!, '2026-09-18', defaultFareOptions())).toEqual([])
	})

	it('fails closed when all discovered candidates cannot be fully priced', async () => {
		const transport: Transport = vi.fn(async request => {
			if (request.url.endsWith('/Pociagi')) return response(200, journeys(2))
			if (request.url.endsWith('/Sprzedaz')) return response(200, { ceny: [], bledy: [{ kod: 1 }], cache: 0 })
			return response(404, '')
		})
		const operator = createPkpOperator({
			transport,
			rates,
			resolveExactBooking: async () => null,
			now: () => Date.parse('2026-08-24T16:45:00Z'),
			requestPool: createRequestPool({ concurrency: 2, spacingMs: 0, retries: 0 }),
		})
		const route = operator.serves(BERLIN, WARSAW)

		await expect(operator.day(route!, '2026-09-18', defaultFareOptions()))
			.rejects.toThrow('PKP Intercity -> incomplete-response')
	})

	it('omits one technically failed candidate without hiding another complete fare', async () => {
		const transport: Transport = vi.fn(async request => {
			if (request.url.endsWith('/Pociagi')) return response(200, journeys(2))
			if (request.url.endsWith('/Sprzedaz')) {
				const body = JSON.parse(request.body ?? '{}') as {
					odcinki?: Array<{ pociagNr?: number }>
				}
				const trainNumber = body.odcinki?.[0]?.pociagNr ?? 0
				return trainNumber === 43
					? response(200, { ceny: [], bledy: [{ kod: 1 }], cache: 0 })
					: response(200, prices(trainNumber))
			}
			return response(404, '')
		})
		const operator = createPkpOperator({
			transport,
			rates,
			resolveExactBooking: async context => {
				const link = createAutomatedSellerBookingLink(
					'pkp', context.request, context.proposalId, context.fareName, 'a'.repeat(64),
				)
				return link ? { ...link, precision: 'fare', automation: 'same-origin-webview' } : null
			},
			now: () => Date.parse('2026-08-24T16:45:00Z'),
			requestPool: createRequestPool({ concurrency: 2, spacingMs: 0, retries: 0 }),
		})
		const route = operator.serves(BERLIN, WARSAW)

		const trips = await operator.day(route!, '2026-09-18', defaultFareOptions())

		expect(trips).toHaveLength(1)
		expect(trips[0]).toMatchObject({
			itinerary: { legs: [expect.objectContaining({ trainNumber: '44' })] },
		})
	})
})
