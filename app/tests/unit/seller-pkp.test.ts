import { describe, expect, it, vi } from 'vitest'
import type { SellerItinerary, SellerStationIdentity } from '../../src/lib/seller-match.js'
import { createAutomatedSellerBookingLink } from '../../src/lib/seller-checkout-link.js'
import { isCompleteSellerFareQuote, sellerQuoteMatchesRequest, type SellerQuoteRequest } from '../../src/lib/seller-quotes.js'
import {
	createPkpSellerProvider, type PkpSellerProviderOptions, type PkpStationRecord,
} from '../../src/lib/seller-pkp.js'
import type { Transport, TransportRequest, TransportResponse } from '../../src/lib/types.js'

const BERLIN: SellerStationIdentity = {
	identifiers: ['db:8011102', 'pkp:8011102'],
	displayName: 'Berlin Gesundbrunnen',
}
const WARSAW: SellerStationIdentity = {
	identifiers: ['db:5100065', 'pkp:242'],
	displayName: 'Warszawa Centralna',
}
const POZNAN: SellerStationIdentity = {
	identifiers: ['db:5100081', 'pkp:81'],
	displayName: 'Poznan Glowny',
}
const LICHTENBERG: SellerStationIdentity = {
	identifiers: ['db:8010036', 'pkp:8010036'],
	displayName: 'Berlin-Lichtenberg',
}

const ITINERARY: SellerItinerary = {
	legs: [{
		mode: 'rail',
		origin: BERLIN,
		destination: WARSAW,
		departure: '2026-09-18T07:44:00+02:00',
		arrival: '2026-09-18T13:00:00+02:00',
		trainCategory: 'EC',
		trainNumber: '43',
	}],
}

const REQUEST: SellerQuoteRequest = {
	origin: BERLIN,
	destination: WARSAW,
	isoDay: '2026-09-18',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', age: 27, bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: ITINERARY,
}

const journeyLeg = (
	overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
	stacjaWyjazdu: 8011102,
	stacjaPrzyjazdu: 242,
	nrPociagu: 43,
	kategoriaPociagu: 'EC',
	nazwaPociagu: 'Berlin-Warszawa Express',
	dataWyjazdu: '2026-09-18 07:44:00',
	dataPrzyjazdu: '2026-09-18 13:00:00',
	uwagi: ['JP', 'RP', 'GA', 'KL'],
	...overrides,
})

const journeys = (
	legs: readonly Record<string, unknown>[] = [journeyLeg()],
): Record<string, unknown> => ({
	polaczenia: [{
		pociagi: legs,
		dataWyjazdu: legs[0]?.dataWyjazdu,
		dataPrzyjazdu: legs[legs.length - 1]?.dataPrzyjazdu,
		idPolaczenia: 2,
		dostepneWPrzedsprzedazy: true,
	}],
	bledy: [],
})

const superPromo = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
	rodzajMiejscaKod: 1,
	cenaTypKod: 1,
	cenaTypNazwa: '',
	cenaTypHaslo: [],
	klasa: 2,
	cena: 15251,
	cenaEuro: 'ignored-on-purpose',
	komunikatKod: 0,
	komunikatTekst: '',
	kodPropozycji: '5c316780-0d1a-477b-a458-bea06bb4f95b',
	kodyOfert: ['30005'],
	opisyOfert: [{ kodOferty: '30005', nazwaOferty: 'Super Promo International' }],
	czyPropozycjaZwrotna: false,
	czyPropozycjaWymienialna: false,
	oferta: 4,
	podrozni: [{
		dataUrodzenia: '1986-08-24',
		kodZakupowyZnizki: 43,
		cenaBilet: 0,
		cenaRezerwacja: 15251,
	}],
	dataWaznosciPropozycji: '2026-08-24 18:48:27',
	elastycznosc: 3,
	zwrotInfo: 'Zwrot biletu i rezerwacji niemo\u017cliwy.',
	blad: false,
	...overrides,
})

const prices = (
	offer: Record<string, unknown> = superPromo(),
): Record<string, unknown> => ({
	ceny: [offer],
	komunikatTekst: '',
	cache: 0,
	kodKorelacji: 'fixture-correlation',
	bledy: [],
})

const requestStations = new Map<string, PkpStationRecord>([
	['db:8011102', { uicCode: 8011102, name: 'Berlin Gesundbrunnen' }],
	['db:5100065', { uicCode: 5100065, name: 'Warszawa Centralna' }],
	['db:5100081', { uicCode: 5100081, name: 'Poznan Glowny' }],
])

const returnedStations = new Map<number, SellerStationIdentity>([
	[8011102, BERLIN],
	[242, WARSAW],
	[81, POZNAN],
	[8010036, LICHTENBERG],
])

const resolveRequestStation = (station: SellerStationIdentity): PkpStationRecord | null => {
	for (const identifier of station.identifiers) {
		const found = requestStations.get(identifier)
		if (found) return found
	}
	return null
}

const resolveReturnedStation = (code: number): SellerStationIdentity | null =>
	returnedStations.get(code) ?? null

const response = (status: number, body: object | string): TransportResponse => ({
	status,
	body: typeof body === 'string' ? body : JSON.stringify(body),
})

interface Harness {
	provider: ReturnType<typeof createPkpSellerProvider>
	requests: TransportRequest[]
}

const providerOf = (
	journeyBody: object = journeys(),
	priceBody: object = prices(),
	transportOverride?: (request: TransportRequest) => TransportResponse | null,
	optionOverrides: Partial<PkpSellerProviderOptions> = {},
): Harness => {
	const requests: TransportRequest[] = []
	const transport: Transport = vi.fn(async request => {
		requests.push(request)
		const replaced = transportOverride?.(request)
		if (replaced) return replaced
		if (request.url.endsWith('/Pociagi')) return response(200, journeyBody)
		if (request.url.endsWith('/Sprzedaz')) return response(200, priceBody)
		return response(404, '')
	})
	return {
		requests,
		provider: createPkpSellerProvider({
			transport,
			resolveRequestStation,
			resolveReturnedStation,
			now: () => Date.parse('2026-08-24T16:45:00Z'),
			...optionOverrides,
		}),
	}
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

describe('PKP seller quote', () => {
	it('uses the exact official itinerary and authoritative PLN party total', async () => {
		const { provider, requests } = providerOf()
		const result = await provider.quotes(REQUEST)

		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(1)
		expect(result.quotes[0]).toMatchObject({
			providerId: 'pkp',
			seller: { id: 'pkp', name: 'PKP Intercity' },
			fareName: 'Super Promo International',
			total: { amount: 152.51, currency: 'PLN' },
			completeness: {
				partyTotal: 'complete',
				itinerary: 'complete',
				requiredFees: 'included',
				requiredAddOns: 'included',
			},
			terms: {
				trainBinding: 'bound',
				validity: { kind: 'itinerary' },
				refund: 'not-permitted',
				exchange: 'not-permitted',
				seatReservation: 'included',
				localTransit: 'not-included',
			},
			booking: {
				href: 'https://ebilet.intercity.pl/polaczenia-miedzynarodowe?' +
					'dwyj=2026-09-18&swyj=8011102&sprzy=5100065&time=07%3A44&przy=0&sprzez=' +
					'&ticket100=1010&ticket50=&polbez=0',
				precision: 'itinerary',
			},
		})
		expect(result.quotes[0] && isCompleteSellerFareQuote(result.quotes[0])).toBe(true)
		expect(result.quotes[0] && sellerQuoteMatchesRequest(result.quotes[0], REQUEST)).toBe(true)
		expect(requests.map(request => request.url.slice(request.url.lastIndexOf('/') + 1))).toEqual([
			'Pociagi', 'Sprzedaz',
		])

		const search = JSON.parse(requests[0]?.body ?? '{}') as Record<string, unknown>
		expect(search).toMatchObject({
			metoda: 'wyszukajPolaczenia',
			dataWyjazdu: '2026-09-18 00:00:00',
			dataPrzyjazdu: '2026-09-18 23:59:59',
			stacjaWyjazdu: 8011102,
			stacjaPrzyjazdu: 5100065,
		})
		const price = JSON.parse(requests[1]?.body ?? '{}') as {
			metoda?: string
			odcinki?: Array<Record<string, unknown>>
			podrozni?: unknown[]
		}
		expect(price.metoda).toBe('sprawdzCene')
		expect(price.odcinki).toEqual([{
			pociagNr: 43,
			wyjazdData: '2026-09-18 07:44:00',
			stacjaOdKod: 8011102,
			stacjaDoKod: 5100065,
		}])
		expect(price.podrozni).toEqual([{
			dataUrodzenia: null,
			podrozZOpiekunem: 0,
			typOpiekuna: 0,
			typBiletuOpiekuna: 0,
			wspolneMiejsce: 0,
		}])
		expect(requests[1]?.body).not.toContain('cenaEuro')
		expect(requests[1]?.body).not.toContain('kodZakupowyZnizki')
	})

	it('upgrades only an exact one-use proposal resolver to fare precision', async () => {
		let received: Parameters<NonNullable<PkpSellerProviderOptions['resolveExactBooking']>>[0] | null = null
		const resolveExactBooking: NonNullable<PkpSellerProviderOptions['resolveExactBooking']> = vi.fn(async context => {
			received = context
			const link = createAutomatedSellerBookingLink(
				'pkp', context.request, context.proposalId, context.fareName, 'a'.repeat(64),
			)
			return link ? { ...link, precision: 'fare', automation: 'same-origin-webview' } : null
		})
		const result = await providerOf(journeys(), prices(), undefined, { resolveExactBooking }).provider.quotes(REQUEST)

		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes[0]?.booking.precision).toBe('fare')
		expect(received).toMatchObject({
			connectionKey: '2026-09-18 07:44:00_2026-09-18 13:00:00_2_43_8011102',
			proposalId: '5c316780-0d1a-477b-a458-bea06bb4f95b',
			fareName: 'Super Promo International',
			total: { amount: 152.51, currency: 'PLN' },
			travelClass: 2,
			placeType: 1,
			segments: [{
				trainNumber: 43,
				trainCategory: 'EC',
				departureLocal: '2026-09-18 07:44:00',
				arrivalLocal: '2026-09-18 13:00:00',
				originUic: 8011102,
				destinationUic: 5100065,
			}],
		})
	})

	it('keeps itinerary precision when a resolver changes the proposal identity', async () => {
		const resolveExactBooking: NonNullable<PkpSellerProviderOptions['resolveExactBooking']> = async context => {
			const link = createAutomatedSellerBookingLink(
				'pkp', context.request, 'different-proposal', context.fareName, 'b'.repeat(64),
			)
			return link ? { ...link, precision: 'fare', automation: 'same-origin-webview' } : null
		}
		const result = await providerOf(journeys(), prices(), undefined, { resolveExactBooking }).provider.quotes(REQUEST)

		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes[0]?.booking.precision).toBe('itinerary')
	})

	it('matches every leg and prices every exact segment', async () => {
		const itinerary: SellerItinerary = {
			legs: [{
				mode: 'rail', origin: BERLIN, destination: POZNAN,
				departure: '2026-09-18T07:44:00+02:00', arrival: '2026-09-18T10:26:00+02:00',
				trainCategory: 'EC', trainNumber: '43',
			}, {
				mode: 'rail', origin: POZNAN, destination: WARSAW,
				departure: '2026-09-18T10:31:00+02:00', arrival: '2026-09-18T13:00:00+02:00',
				trainCategory: 'IC', trainNumber: '8312',
			}],
		}
		const request = { ...REQUEST, itinerary }
		const schedule = journeys([
			journeyLeg({ stacjaPrzyjazdu: 81, dataPrzyjazdu: '2026-09-18 10:26:00' }),
			journeyLeg({
				stacjaWyjazdu: 81,
				nrPociagu: 8312,
				kategoriaPociagu: 'IC',
				dataWyjazdu: '2026-09-18 10:31:00',
			}),
		])
		const { provider, requests } = providerOf(schedule)
		const result = await provider.quotes(request)

		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(1)
		const price = JSON.parse(requests[1]?.body ?? '{}') as { odcinki?: unknown[] }
		expect(price.odcinki).toEqual([{
			pociagNr: 43,
			wyjazdData: '2026-09-18 07:44:00',
			stacjaOdKod: 8011102,
			stacjaDoKod: 5100081,
		}, {
			pociagNr: 8312,
			wyjazdData: '2026-09-18 10:31:00',
			stacjaOdKod: 5100081,
			stacjaDoKod: 5100065,
		}])
	})

	it('does not price a connection whose second leg differs', async () => {
		const itinerary: SellerItinerary = {
			legs: [{ ...ITINERARY.legs[0]!, destination: POZNAN, arrival: '2026-09-18T10:26:00+02:00' }, {
				mode: 'rail', origin: POZNAN, destination: WARSAW,
				departure: '2026-09-18T10:31:00+02:00', arrival: '2026-09-18T13:00:00+02:00',
				trainCategory: 'IC', trainNumber: '8312',
			}],
		}
		const schedule = journeys([
			journeyLeg({ stacjaPrzyjazdu: 81, dataPrzyjazdu: '2026-09-18 10:26:00' }),
			journeyLeg({
				stacjaWyjazdu: 81, nrPociagu: 8310, kategoriaPociagu: 'IC',
				dataWyjazdu: '2026-09-18 10:31:00',
			}),
		])
		const { provider, requests } = providerOf(schedule)
		expect(await provider.quotes({ ...REQUEST, itinerary })).toEqual({ kind: 'success', quotes: [] })
		expect(requests).toHaveLength(1)
	})

	it('rejects a silent departure-station substitution', async () => {
		const schedule = journeys([journeyLeg({ stacjaWyjazdu: 8010036 })])
		const { provider, requests } = providerOf(schedule)
		expect(await provider.quotes(REQUEST)).toEqual({ kind: 'success', quotes: [] })
		expect(requests).toHaveLength(1)
	})
})

describe('PKP fare proof', () => {
	it.each([43, 47, 66])('accepts measured proposal purchase code %i', async code => {
		const proposal = superPromo({
			podrozni: [{ kodZakupowyZnizki: code, cenaBilet: 0, cenaRezerwacja: 15251 }],
		})
		const result = await providerOf(journeys(), prices(proposal)).provider.quotes(REQUEST)
		expect(result).toMatchObject({ kind: 'success', quotes: [{ total: { amount: 152.51 } }] })
	})

	it.each([
		['expired proposal', { dataWaznosciPropozycji: '2026-08-24 18:44:59' }],
		['refundable proposal', { czyPropozycjaZwrotna: true }],
		['exchangeable proposal', { czyPropozycjaWymienialna: true }],
		['unknown offer', { kodyOfert: ['other'] }],
		['missing refund statement', { zwrotInfo: '' }],
		['zero total', { cena: 0 }],
	] as const)('fails closed for %s', async (_label, change) => {
		const result = await providerOf(journeys(), prices(superPromo(change))).provider.quotes(REQUEST)
		expect(result).toMatchObject({
			kind: 'failure', failure: { code: 'incomplete-response', retryable: false },
		})
	})

	it('fails closed when the mandatory reservation is not confirmed', async () => {
		const schedule = journeys([journeyLeg({ uwagi: ['JP', 'KL'] })])
		const result = await providerOf(schedule).provider.quotes(REQUEST)
		expect(result).toMatchObject({ kind: 'failure', failure: { code: 'incomplete-response' } })
	})

	it('fails closed when the passenger components do not equal the PLN total', async () => {
		const proposal = superPromo({
			podrozni: [{ kodZakupowyZnizki: 43, cenaBilet: 0, cenaRezerwacja: 15250 }],
		})
		const result = await providerOf(journeys(), prices(proposal)).provider.quotes(REQUEST)
		expect(result).toMatchObject({ kind: 'failure', failure: { code: 'incomplete-response' } })
	})

	it.each([null, 0, -1, 1.5, 10_000])(
		'fails closed for invalid proposal purchase code %s',
		async code => {
			const proposal = superPromo({
				podrozni: [{ kodZakupowyZnizki: code, cenaBilet: 0, cenaRezerwacja: 15251 }],
			})
			const result = await providerOf(journeys(), prices(proposal)).provider.quotes(REQUEST)
			expect(result).toMatchObject({ kind: 'failure', failure: { code: 'incomplete-response' } })
		},
	)

	it('accepts PKP cache marker 1 while the exact short-lived proposal is current', async () => {
		const result = await providerOf(journeys(), { ...prices(), cache: 1 }).provider.quotes(REQUEST)
		expect(result).toMatchObject({ kind: 'success', quotes: [{ total: { amount: 152.51 } }] })
	})

	it('rejects an unknown PKP cache marker', async () => {
		const result = await providerOf(journeys(), { ...prices(), cache: 2 }).provider.quotes(REQUEST)
		expect(result).toMatchObject({ kind: 'failure', failure: { code: 'incomplete-response' } })
	})

	it('returns no quote when PKP has no second-class proposal', async () => {
		const result = await providerOf(journeys(), prices(superPromo({ klasa: 1 }))).provider.quotes(REQUEST)
		expect(result).toEqual({ kind: 'success', quotes: [] })
	})
})

describe('PKP preflight blockers', () => {
	it.each([
		['travel-class', { travelClass: 'first' as const }],
		['party', { travellers: [...REQUEST.travellers, ...REQUEST.travellers] }],
		['party', { travellers: [{ type: 'KIND' as const, age: 12, bahncard: null }] }],
		['party', { travellers: [{ type: 'ERWACHSENER' as const, age: 26, bahncard: null }] }],
		['party', { travellers: [{ type: 'ERWACHSENER' as const, age: 27, bahncard: 'BC25_2' as const }] }],
		['party', { travellers: [{
			type: 'ERWACHSENER' as const, age: 27, bahncard: null, deutschlandTicket: true,
		}] }],
		['add-on', { bikeCarriage: true }],
		['day', { isoDay: '18.09.2026' }],
		['day', { isoDay: '2026-09-19' }],
		['itinerary', { itinerary: { legs: [{ ...ITINERARY.legs[0]!, mode: 'walking' as const }] } }],
	] as const)('blocks %s without networking', async (code, change) => {
		const transport = vi.fn<Transport>()
		const provider = createPkpSellerProvider({
			transport,
			resolveRequestStation,
			resolveReturnedStation,
		})
		const request = { ...REQUEST, ...change } as SellerQuoteRequest
		expect(provider.blocks(request)?.code).toBe(code)
		expect(await provider.quotes(request)).toEqual({ kind: 'success', quotes: [] })
		expect(transport).not.toHaveBeenCalled()
	})

	it('blocks an unresolved station without networking', async () => {
		const transport = vi.fn<Transport>()
		const provider = createPkpSellerProvider({
			transport,
			resolveRequestStation: () => null,
			resolveReturnedStation,
		})
		expect(provider.blocks(REQUEST)?.code).toBe('route')
		expect(await provider.quotes(REQUEST)).toEqual({ kind: 'success', quotes: [] })
		expect(transport).not.toHaveBeenCalled()
	})
})

describe('PKP response failures', () => {
	it.each([
		[429, 'busy', 'rate-limited', true],
		[403, '<title>Akamai CAPTCHA</title>', 'challenge', false],
		[403, 'forbidden', 'blocked', false],
		[502, 'bad gateway', 'network', true],
		[418, 'teapot', 'invalid-response', false],
	] as const)('classifies HTTP %i as %s', async (status, body, code, retryable) => {
		const result = await providerOf(journeys(), prices(), request =>
			request.url.endsWith('/Pociagi') ? response(status, body) : null).provider.quotes(REQUEST)
		expect(result).toMatchObject({ kind: 'failure', failure: { code, retryable } })
	})

	it('classifies malformed JSON without retrying', async () => {
		let calls = 0
		const result = await providerOf(journeys(), prices(), request => {
			if (!request.url.endsWith('/Pociagi')) return null
			calls += 1
			return response(200, '{')
		}).provider.quotes(REQUEST)
		expect(result).toMatchObject({ kind: 'failure', failure: { code: 'invalid-response' } })
		expect(calls).toBe(1)
	})

	it('classifies official schedule errors as incomplete', async () => {
		const result = await providerOf({ polaczenia: [], bledy: [{ kod: 1 }] }).provider.quotes(REQUEST)
		expect(result).toMatchObject({ kind: 'failure', failure: { code: 'incomplete-response' } })
	})

	it('classifies a thrown request as retryable network failure', async () => {
		const provider = createPkpSellerProvider({
			transport: async () => { throw new Error('offline') },
			resolveRequestStation,
			resolveReturnedStation,
		})
		expect(await provider.quotes(REQUEST)).toEqual({
			kind: 'failure', failure: { code: 'network', retryable: true, message: null },
		})
	})
})
