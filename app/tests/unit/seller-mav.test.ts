import { describe, expect, it, vi } from 'vitest'
import type { SellerItinerary, SellerStationIdentity } from '../../src/lib/seller-match.js'
import { createAutomatedSellerBookingLink } from '../../src/lib/seller-checkout-link.js'
import {
	createMavSellerProvider, MAV_OFFER_ENDPOINT, type MavExactBookingResolver,
	type MavSellerFareQuote, type MavSellerProviderOptions, type MavStationRecord,
} from '../../src/lib/seller-mav.js'
import {
	isCompleteSellerFareQuote, sellerQuoteMatchesRequest, type SellerQuoteRequest,
} from '../../src/lib/seller-quotes.js'
import type { Transport, TransportRequest, TransportResponse } from '../../src/lib/types.js'

const SESSION_ID = '7ced8f41-e278-44d6-a209-7f0626d46f69'

const MUNICH: SellerStationIdentity = {
	identifiers: ['db:8000261', 'mav:008020347'],
	displayName: 'M\u00fcnchen Hbf',
}
const BUDAPEST: SellerStationIdentity = {
	identifiers: ['db:5500003', 'mav:005510017'],
	displayName: 'Budapest-Keleti',
}
const SALZBURG: SellerStationIdentity = {
	identifiers: ['db:8100002', 'mav:008101114'],
	displayName: 'Salzburg Hbf',
}

const ITINERARY: SellerItinerary = {
	legs: [{
		mode: 'rail',
		origin: MUNICH,
		destination: BUDAPEST,
		departure: '2026-10-15T13:28:00+02:00',
		arrival: '2026-10-15T20:19:00+02:00',
		trainCategory: 'rjx',
		trainNumber: '65',
	}],
}

const REQUEST: SellerQuoteRequest = {
	origin: MUNICH,
	destination: BUDAPEST,
	isoDay: '2026-10-15',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', age: 27, bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: ITINERARY,
}

const stationRecords = new Map<string, MavStationRecord>([
	['db:8000261', { code: '008020347', name: 'M\u00fcnchen Hbf' }],
	['db:5500003', { code: '005510017', name: 'Budapest-Keleti' }],
	['db:8100002', { code: '008101114', name: 'Salzburg Hbf' }],
])

const resolveStation = (station: SellerStationIdentity): MavStationRecord | null => {
	for (const identifier of station.identifiers) {
		const record = stationRecords.get(identifier)
		if (record) return record
	}
	return null
}

const money = (amount: number, amountInDefaultCurrency: number, currency: 'EUR' | 'HUF') => ({
	amount,
	amountInDefaultCurrency,
	currency: { key: currency, name: currency, isDefault: currency === 'HUF' },
})

const primaryTicket = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
	offerId: 'START_EUROPA_DE_RJX_2KO_IK',
	sameOfferId: 6501,
	serviceId: '50',
	serverServiceInformation: 'verified-fare-65',
	name: 'START Europa DE',
	passengerId: 0,
	takeOverModes: ['HomePrinted', 'Mobile'],
	offerValidFrom: '2026-10-15T00:00:00+02:00',
	offerValidTo: '2026-10-16T23:59:59+02:00',
	carClassNumber: '2',
	placeReservationNeeded: false,
	quotaReservationNeeded: true,
	discountedGrossPrice: money(51, 18870, 'EUR'),
	grossPrice: money(51, 18870, 'EUR'),
	grossUnitPrice: money(51, 18870, 'EUR'),
	grossPriceExchanged: money(18870, 18870, 'HUF'),
	grossUnitPriceExchanged: money(18870, 18870, 'HUF'),
	direction: 'OneWay',
	customerTypeDiscountName: 'Adult',
	discountName: '',
	clientDiscounts: [],
	clientDiscount: [],
	trainDependent: true,
	refundable: false,
	isInternational: true,
	amount: 1,
	requiredPassCard: false,
	seasonTicket: false,
	...overrides,
})

const mavRoute = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
	domesticSeasonTicket: false,
	hungaryPass: false,
	sameOfferId: 6501,
	offerGroupCode: 'CSCSAZON#rjx65',
	offerIdentity: 'CSCSAZON#rjx65#6501',
	transfersCount: 0,
	departure: { time: '2026-10-15T13:28:00+02:00' },
	arrival: { time: '2026-10-15T20:19:00+02:00' },
	name: '65',
	lastStation: 'Budapest-Keleti',
	travelClasses: [{
		name: '2',
		price: {
			amount: 51,
			amountInDefaultCurrency: 18870,
			currency: { name: 'EUR', uicCode: 'EUR' },
		},
	}],
	details: {
		trainFullName: '65',
		tickets: [primaryTicket()],
		routes: [{
			trainDetails: {
				modality: { code: 100 },
				trainKind: { name: 'railjet xpress', sortName: 'rjx', code: '3095' },
				trainNumber: '65',
				trainId: '21191638',
				jeId: '2824264',
				kozlekedesiTarsasagKod: '1181',
			},
			departure: { time: '2026-10-15T13:28:00+02:00' },
			arrival: { time: '2026-10-15T20:19:00+02:00' },
			startStation: { name: 'M\u00fcnchen Hbf', code: '008020347' },
			destionationStation: { name: 'Budapest-Keleti', code: '005510017' },
		}],
	},
	serializedOfferData: 'opaque-rjx65-checkout-data',
	onlyForRegisteredUser: false,
	orderDisabled: false,
	orderDisabledReason: '',
	pricingFailed: false,
	direction: 'OneWay',
	...overrides,
})

const offerResponse = (routes: readonly Record<string, unknown>[] = [mavRoute()]): object => ({
	isOfDetailedSearch: false,
	route: routes,
	warningMessages: [],
})

const response = (status: number, body: object | string): TransportResponse => ({
	status,
	body: typeof body === 'string' ? body : JSON.stringify(body),
})

const EXACT_BOOKING_HREF = createAutomatedSellerBookingLink(
	'mav', REQUEST, 'START_EUROPA_DE_RJX_2KO_IK', 'START Europa DE', '01'.repeat(32),
)?.href ?? ''

const exactBooking = (): MavExactBookingResolver => vi.fn<MavExactBookingResolver>(async context => {
	const details = context.rawRoute.details as { tickets?: Array<{ offerId?: string, name?: string }> }
	const fareName = details.tickets?.find(ticket => ticket.offerId === context.fareId)?.name ?? 'Fare'
	return {
		href: createAutomatedSellerBookingLink(
			'mav', context.request, context.fareId, fareName, '01'.repeat(32),
		)?.href ?? '',
		precision: 'fare',
		automation: 'same-origin-webview',
	}
})

interface Harness {
	provider: ReturnType<typeof createMavSellerProvider>
	requests: TransportRequest[]
	booking: MavExactBookingResolver
	transport: Transport
}

const providerOf = (
	body: object | string = offerResponse(),
	options: {
		status?: number
		booking?: MavExactBookingResolver
		transport?: Transport
		provider?: Partial<MavSellerProviderOptions>
	} = {},
): Harness => {
	const requests: TransportRequest[] = []
	const transport: Transport = options.transport ?? vi.fn(async request => {
		requests.push(request)
		return response(options.status ?? 200, body)
	})
	const booking = options.booking ?? exactBooking()
	return {
		requests,
		booking,
		transport,
		provider: createMavSellerProvider({
			transport,
			resolveStation,
			resolveExactBooking: booking,
			randomUuid: () => SESSION_ID,
			...options.provider,
		}),
	}
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

describe('MAV seller quote', () => {
	it('quotes the exact RJX 65 checkout total in HUF and retains native EUR evidence', async () => {
		const booking = vi.fn<MavExactBookingResolver>(async () => ({
			href: EXACT_BOOKING_HREF,
			precision: 'fare',
			automation: 'same-origin-webview',
		}))
		const { provider, requests } = providerOf(offerResponse(), { booking })

		const result = await provider.quotes(REQUEST)

		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(1)
		const quote = result.quotes[0] as MavSellerFareQuote | undefined
		expect(quote).toMatchObject({
			providerId: 'mav',
			seller: { id: 'mav', name: 'M\u00c1V' },
			fareName: 'START Europa DE',
			total: { amount: 18870, currency: 'HUF' },
			completeness: {
				partyTotal: 'complete',
				itinerary: 'complete',
				requiredFees: 'included',
				requiredAddOns: 'none',
			},
			terms: {
				trainBinding: 'bound',
				validity: { kind: 'itinerary' },
				refund: 'not-permitted',
				exchange: 'not-permitted',
				seatReservation: 'not-included',
				localTransit: 'not-included',
			},
			booking: {
				href: EXACT_BOOKING_HREF,
				precision: 'fare',
			},
			mavCheckoutEvidence: {
				checkout: { amount: 18870, currency: 'HUF', field: 'amountInDefaultCurrency' },
				native: { amount: 51, currency: 'EUR', field: 'amount' },
			},
		})
		expect(quote && isCompleteSellerFareQuote(quote)).toBe(true)
		expect(quote && sellerQuoteMatchesRequest(quote, REQUEST)).toBe(true)
		expect(booking).toHaveBeenCalledWith(expect.objectContaining({
			sessionId: SESSION_ID,
			offerIdentity: 'CSCSAZON#rjx65#6501',
			serializedOfferData: 'opaque-rjx65-checkout-data',
			fareId: 'START_EUROPA_DE_RJX_2KO_IK',
			checkoutHuf: 18870,
			nativeEur: 51,
		}))

		expect(requests).toHaveLength(1)
		expect(requests[0]?.url).toBe(MAV_OFFER_ENDPOINT)
		expect(requests[0]?.method).toBe('POST')
		expect(requests[0]?.headers).toMatchObject({
			Accept: 'application/json, text/plain, */*',
			'Content-Type': 'application/json; charset=UTF-8',
			Language: 'en',
			Origin: 'https://jegy.mav.hu',
			Referer: 'https://jegy.mav.hu/',
			UserSessionId: JSON.stringify(SESSION_ID),
		})
		expect(requests[0]?.headers['User-Agent']).toContain('Mozilla/5.0')
		expect(JSON.parse(requests[0]?.body ?? '{}')).toEqual({
			offerkind: '4',
			startStationCode: '008020347',
			innerStationsCodes: [],
			endStationCode: '005510017',
			modalities: [100],
			passangers: [{
				passengerCount: 1,
				passengerId: 0,
				customerTypeKey: '44',
				customerDiscountsKeys: [],
			}],
			isOneWayTicket: true,
			isTravelEndTime: false,
			isSupplementaryTicketsOnly: false,
			hasHungaryPass: false,
			travelStartDate: '2026-10-15T13:28:00+02:00',
			travelReturnDate: '2026-10-15T13:58:00+02:00',
			selectedServices: [50],
			selectedSearchServices: ['BUDAPESTI_HELYI_KOZLEKEDESSEL'],
			eszkozSzamok: [],
			isOfDetailedSearch: false,
			isFromTimeTable: false,
		})
	})

	it.each([
		['wrong fare', createAutomatedSellerBookingLink(
			'mav', REQUEST, 'ANOTHER_FARE', 'START Europa DE', '02'.repeat(32),
		)?.href],
		['wrong day', createAutomatedSellerBookingLink(
			'mav', { ...REQUEST, isoDay: '2026-10-16' },
			'START_EUROPA_DE_RJX_2KO_IK', 'START Europa DE', '03'.repeat(32),
		)?.href],
		['no one-use handoff', createAutomatedSellerBookingLink(
			'mav', REQUEST, 'START_EUROPA_DE_RJX_2KO_IK', 'START Europa DE',
		)?.href],
	] as const)('rejects an automated checkout with %s', async (_label, href) => {
		const booking = vi.fn<MavExactBookingResolver>(async () => ({
			href: href ?? '', precision: 'fare', automation: 'same-origin-webview',
		}))
		await expect(providerOf(offerResponse(), { booking }).provider.quotes(REQUEST)).resolves.toEqual({
			kind: 'failure',
			failure: { code: 'unsupported-response', retryable: false, message: null },
		})
	})

	it('retains a dearer refundable tier when every term remains known', async () => {
		const flex = clone(mavRoute())
		flex.sameOfferId = 6502
		flex.offerIdentity = 'CSCSAZON#rjx65-flex#6502'
		flex.serializedOfferData = 'opaque-rjx65-flex-checkout-data'
		flex.travelClasses = [{
			name: '2',
			price: { amount: 97, amountInDefaultCurrency: 35890, currency: { name: 'EUR', uicCode: 'EUR' } },
		}]
		const details = flex.details as { tickets: Array<Record<string, unknown>> }
		details.tickets = [primaryTicket({
			offerId: 'EUROPA_FLEX_RJX_2KO_IK',
			name: 'Europa Flex',
			sameOfferId: 6502,
			discountedGrossPrice: money(97, 35890, 'EUR'),
			grossPrice: money(97, 35890, 'EUR'),
			grossUnitPrice: money(97, 35890, 'EUR'),
			grossPriceExchanged: money(35890, 35890, 'HUF'),
			grossUnitPriceExchanged: money(35890, 35890, 'HUF'),
			trainDependent: false,
			refundable: true,
		})]

		const result = await providerOf(offerResponse([mavRoute(), flex])).provider.quotes(REQUEST)

		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(2)
		expect(result.quotes[1]).toMatchObject({
			fareName: 'Europa Flex',
			total: { amount: 35890, currency: 'HUF' },
			terms: {
				trainBinding: 'unbound',
				validity: { kind: 'period', days: 2 },
				refund: 'permitted-with-fee',
				exchange: 'permitted-with-fee',
			},
		})
	})

	it.each(['Adult', 'FELN\u0150TT/ADULT'])(
		'accepts the measured localized adult label %s',
		async customerTypeDiscountName => {
			const localized = clone(mavRoute())
			const details = localized.details as { tickets: Array<Record<string, unknown>> }
			details.tickets[0]!.customerTypeDiscountName = customerTypeDiscountName

			const result = await providerOf(offerResponse([localized])).provider.quotes(REQUEST)

			expect(result).toMatchObject({ kind: 'success', quotes: [expect.any(Object)] })
		},
	)

	it.each(['Child', 'Senior', 'FELN\u0150TT/GYERMEK', ''])(
		'rejects a non-adult passenger label %s',
		async customerTypeDiscountName => {
			const wrongPassenger = clone(mavRoute())
			const details = wrongPassenger.details as { tickets: Array<Record<string, unknown>> }
			details.tickets[0]!.customerTypeDiscountName = customerTypeDiscountName

			await expect(providerOf(offerResponse([wrongPassenger])).provider.quotes(REQUEST))
				.resolves.toMatchObject({
					kind: 'failure', failure: { code: 'incomplete-response', retryable: false },
				})
		},
	)

	it('matches every rail leg in order and sends exact intermediate station codes', async () => {
		const request: SellerQuoteRequest = {
			...REQUEST,
			itinerary: {
				legs: [{
					...REQUEST.itinerary.legs[0]!,
					destination: SALZBURG,
					arrival: '2026-10-15T14:58:00+02:00',
				}, {
					mode: 'rail',
					origin: SALZBURG,
					destination: BUDAPEST,
					departure: '2026-10-15T15:10:00+02:00',
					arrival: '2026-10-15T20:19:00+02:00',
					trainCategory: 'EC',
					trainNumber: '143',
				}],
			},
		}
		const route = clone(mavRoute())
		route.transfersCount = 1
		const details = route.details as { routes: Array<Record<string, unknown>> }
		const first = clone(details.routes[0]!)
		first.destionationStation = { name: 'Salzburg Hbf', code: '008101114' }
		first.arrival = { time: '2026-10-15T14:58:00+02:00' }
		const second = clone(details.routes[0]!)
		second.startStation = { name: 'Salzburg Hbf', code: '008101114' }
		second.departure = { time: '2026-10-15T15:10:00+02:00' }
		const secondTrain = second.trainDetails as Record<string, unknown>
		secondTrain.trainKind = { name: 'EuroCity', sortName: 'EC', code: '9' }
		secondTrain.trainNumber = '143'
		details.routes = [first, second]
		const { provider, requests } = providerOf(offerResponse([route]))

		const result = await provider.quotes(request)

		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(1)
		expect(result.quotes[0]?.itinerary.legs).toHaveLength(2)
		expect(JSON.parse(requests[0]?.body ?? '{}')).toMatchObject({
			innerStationsCodes: ['008101114'],
		})

		secondTrain.trainNumber = '144'
		await expect(providerOf(offerResponse([route])).provider.quotes(request)).resolves.toEqual({
			kind: 'success', quotes: [],
		})
	})

	it('ignores a connected on-place platform segment while retaining the exact train', async () => {
		const live = clone(mavRoute())
		const details = live.details as { routes: Array<Record<string, unknown>> }
		const train = details.routes[0]!
		train.startStation = { code: '008069685' }
		details.routes.unshift({
			startStation: { code: '008020347' },
			destionationStation: { code: '008069685' },
			departure: { time: '2026-10-15T13:18:00+02:00' },
			arrival: { time: '2026-10-15T13:28:00+02:00' },
			trainDetails: { trainKind: null, trainNumber: null, trainId: null },
		})

		const result = await providerOf(offerResponse([live])).provider.quotes(REQUEST)

		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(1)
		expect(result.quotes[0]?.itinerary).toEqual(REQUEST.itinerary)
	})

	it('rejects endpoint substitution and bus alternatives as non-matches', async () => {
		const substituted = clone(mavRoute())
		const substitutedDetails = substituted.details as { routes: Array<Record<string, unknown>> }
		substitutedDetails.routes[0]!.destionationStation = {
			name: 'Budapest-Kelenf\u00f6ld', code: '005510099',
		}
		await expect(providerOf(offerResponse([substituted])).provider.quotes(REQUEST)).resolves.toEqual({
			kind: 'success', quotes: [],
		})

		const bus = clone(mavRoute())
		const busDetails = bus.details as { routes: Array<{ trainDetails: { modality: { code: number } } }> }
		busDetails.routes[0]!.trainDetails.modality.code = 200
		await expect(providerOf(offerResponse([bus])).provider.quotes(REQUEST)).resolves.toEqual({
			kind: 'success', quotes: [],
		})
	})

	it('fails closed for a partial component total or missing checkout identity', async () => {
		const partial = clone(mavRoute())
		const partialDetails = partial.details as { tickets: Array<Record<string, unknown>> }
		partialDetails.tickets[0]!.grossPriceExchanged = money(18000, 18000, 'HUF')
		await expect(providerOf(offerResponse([partial])).provider.quotes(REQUEST)).resolves.toMatchObject({
			kind: 'failure', failure: { code: 'incomplete-response', retryable: false },
		})

		const missing = clone(mavRoute())
		delete missing.serializedOfferData
		await expect(providerOf(offerResponse([missing])).provider.quotes(REQUEST)).resolves.toMatchObject({
			kind: 'failure', failure: { code: 'incomplete-response', retryable: false },
		})

		const partialItinerary = clone(mavRoute())
		const itineraryDetails = partialItinerary.details as { routes: Array<Record<string, unknown>> }
		itineraryDetails.routes = []
		await expect(providerOf(offerResponse([partialItinerary])).provider.quotes(REQUEST)).resolves.toMatchObject({
			kind: 'failure', failure: { code: 'incomplete-response', retryable: false },
		})
	})

	it('rejects contradictory checkout currency evidence and missing party evidence', async () => {
		const contradictory = clone(mavRoute())
		const contradictoryDetails = contradictory.details as { tickets: Array<Record<string, unknown>> }
		const ticket = contradictoryDetails.tickets[0]!
		const gross = ticket.grossPrice as { currency: Record<string, unknown> }
		gross.currency.key = 'HUF'
		await expect(providerOf(offerResponse([contradictory])).provider.quotes(REQUEST)).resolves.toMatchObject({
			kind: 'failure', failure: { code: 'incomplete-response', retryable: false },
		})

		const missingParty = clone(mavRoute())
		const missingPartyDetails = missingParty.details as { tickets: Array<Record<string, unknown>> }
		delete missingPartyDetails.tickets[0]!.discountName
		await expect(providerOf(offerResponse([missingParty])).provider.quotes(REQUEST)).resolves.toMatchObject({
			kind: 'failure', failure: { code: 'incomplete-response', retryable: false },
		})

		const invalidValidity = clone(mavRoute())
		const invalidValidityDetails = invalidValidity.details as { tickets: Array<Record<string, unknown>> }
		invalidValidityDetails.tickets[0]!.offerValidFrom = '2026-02-31T00:00:00+01:00'
		await expect(providerOf(offerResponse([invalidValidity])).provider.quotes(REQUEST)).resolves.toMatchObject({
			kind: 'failure', failure: { code: 'incomplete-response', retryable: false },
		})
	})

	it('classifies M\u00c1V access-policy HTML instead of treating it as no offer', async () => {
		const html = '<html><body>Your session could not be established. Access was denied by the access policy.</body></html>'
		await expect(providerOf(html).provider.quotes(REQUEST)).resolves.toEqual({
			kind: 'failure',
			failure: { code: 'blocked', retryable: false, message: null },
		})
	})

	it('rejects non-empty warnings even beside a valid-looking route', async () => {
		await expect(providerOf({
			...offerResponse(),
			warningMessages: ['Only part of the requested route could be priced.'],
		}).provider.quotes(REQUEST)).resolves.toEqual({
			kind: 'failure',
			failure: { code: 'incomplete-response', retryable: false, message: null },
		})
	})

	it.each([
		['rate limit', 429, '', 'rate-limited', true],
		['forbidden', 403, '', 'blocked', false],
		['server failure', 503, '', 'network', true],
		['malformed JSON', 200, '{', 'invalid-response', false],
	] as const)('classifies %s independently', async (_label, status, body, code, retryable) => {
		await expect(providerOf(body, { status }).provider.quotes(REQUEST)).resolves.toEqual({
			kind: 'failure', failure: { code, retryable, message: null },
		})
	})

	it('classifies a thrown transport and never retries it', async () => {
		const transport: Transport = vi.fn(async () => {
			throw new Error('offline')
		})
		const { provider } = providerOf(offerResponse(), { transport })
		await expect(provider.quotes(REQUEST)).resolves.toEqual({
			kind: 'failure', failure: { code: 'network', retryable: true, message: null },
		})
		expect(transport).toHaveBeenCalledTimes(1)
	})

	it('blocks unsupported parties, discounts, classes, bicycles and routes before networking', async () => {
		const transport = vi.fn<Transport>()
		const { provider } = providerOf(offerResponse(), { transport })
		expect(provider.blocks({ ...REQUEST, travelClass: 'first' })?.code).toBe('travel-class')
		expect(provider.blocks({
			...REQUEST, travellers: [{ ...REQUEST.travellers[0]!, age: 65 }],
		})?.code).toBe('party')
		expect(provider.blocks({
			...REQUEST, travellers: [{ ...REQUEST.travellers[0]!, bahncard: 'BC25_2' }],
		})?.code).toBe('party')
		expect(provider.blocks({
			...REQUEST, travellers: [{ ...REQUEST.travellers[0]!, deutschlandTicket: true }],
		})?.code).toBe('party')
		expect(provider.blocks({ ...REQUEST, bikeCarriage: true })?.code).toBe('add-on')
		expect(provider.blocks({ ...REQUEST, isoDay: '2026-02-31' })?.code).toBe('day')
		expect(provider.blocks({
			...REQUEST, origin: { identifiers: ['db:unknown'] },
		})?.code).toBe('route')
		expect(provider.blocks({
			...REQUEST, itinerary: { legs: [{ ...REQUEST.itinerary.legs[0]!, mode: 'walking' }] },
		})?.code).toBe('itinerary')
		expect(provider.blocks({
			...REQUEST,
			itinerary: {
				legs: [{ ...REQUEST.itinerary.legs[0]!, departure: '2026-02-31T13:28:00+01:00' }],
			},
		})?.code).toBe('itinerary')
		expect(transport).not.toHaveBeenCalled()
	})

	it.each([
		['no resolver result', null],
		['homepage fallback', {
			href: 'https://jegy.mav.hu/', precision: 'fare', automation: 'same-origin-webview',
		}],
		['generic search', {
			href: 'https://jegy.mav.hu/jegy/vonat', precision: 'fare', automation: 'same-origin-webview',
		}],
		['generic search with query', {
			href: 'https://jegy.mav.hu/jegy/vonat?route=rjx65',
			precision: 'fare', automation: 'same-origin-webview',
		}],
		['generic search with fragment', {
			href: 'https://jegy.mav.hu/jegy/vonat#rjx65',
			precision: 'fare', automation: 'same-origin-webview',
		}],
		['manual handoff', {
			href: 'https://jegy.mav.hu/jegy/ajanlatok/exact-rjx65-session',
			precision: 'fare', automation: 'manual',
		}],
	] as const)('fails closed for %s', async (_label, link) => {
		const booking = vi.fn(async () => link) as unknown as MavExactBookingResolver
		await expect(providerOf(offerResponse(), { booking }).provider.quotes(REQUEST)).resolves.toEqual({
			kind: 'failure',
			failure: { code: 'unsupported-response', retryable: false, message: null },
		})
	})

	it('fails closed for malformed injected station and booking values', async () => {
		const malformedStation = (() => ({ code: '008020347', name: 42 })) as unknown as
			MavSellerProviderOptions['resolveStation']
		const stationHarness = providerOf(offerResponse(), {
			provider: { resolveStation: malformedStation },
		})
		expect(stationHarness.provider.blocks(REQUEST)?.code).toBe('route')
		await expect(stationHarness.provider.quotes(REQUEST)).resolves.toEqual({ kind: 'success', quotes: [] })
		expect(stationHarness.transport).not.toHaveBeenCalled()

		const malformedBooking = vi.fn(async () => ({
			href: 42, precision: 'fare', automation: 'same-origin-webview',
		})) as unknown as MavExactBookingResolver
		await expect(providerOf(offerResponse(), { booking: malformedBooking }).provider.quotes(REQUEST))
			.resolves.toEqual({
				kind: 'failure',
				failure: { code: 'unsupported-response', retryable: false, message: null },
			})

		const throwingStation = (() => {
			throw new Error('resolver failed')
		}) as MavSellerProviderOptions['resolveStation']
		const throwingStationHarness = providerOf(offerResponse(), {
			provider: { resolveStation: throwingStation },
		})
		expect(throwingStationHarness.provider.blocks(REQUEST)?.code).toBe('route')
		await expect(throwingStationHarness.provider.quotes(REQUEST)).resolves.toEqual({
			kind: 'success', quotes: [],
		})
		expect(throwingStationHarness.transport).not.toHaveBeenCalled()

		const throwingBooking = vi.fn<MavExactBookingResolver>(async () => {
			throw new Error('webview failed')
		})
		await expect(providerOf(offerResponse(), { booking: throwingBooking }).provider.quotes(REQUEST))
			.resolves.toEqual({
				kind: 'failure',
				failure: { code: 'network', retryable: true, message: null },
			})
	})

	it('rejects an invalid UUID before calling M\u00c1V', async () => {
		const transport = vi.fn<Transport>()
		const { provider } = providerOf(offerResponse(), {
			transport,
			provider: { randomUuid: () => 'not-a-uuid' },
		})
		await expect(provider.quotes(REQUEST)).resolves.toEqual({
			kind: 'failure',
			failure: { code: 'unsupported-response', retryable: false, message: null },
		})
		expect(transport).not.toHaveBeenCalled()
	})
})
