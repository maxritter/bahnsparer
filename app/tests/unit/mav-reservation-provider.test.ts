import { describe, expect, it, vi } from 'vitest'
import {
	createMavReservationProvider, MAV_RESERVATION_OFFER_ENDPOINT,
	MavReservationProviderError, resolveMavReservationStation,
	type MavReservationBookingContext, type MavReservationBookingResolver,
} from '../../src/lib/mav-reservation-provider.js'
import type { ReservationBooking, ReservationRequest } from '../../src/lib/reservation-providers.js'
import type { RequestPool } from '../../src/lib/throttle.js'
import type { Transport, TransportRequest, TransportResponse } from '../../src/lib/types.js'

const SESSION_ID = '7ced8f41-e278-44d6-a209-7f0626d46f69'
const HANDOFF_TOKEN = '01'.repeat(32)
const immediatePool: RequestPool = { run: task => task(), spacing: () => 0 }

const REQUEST: ReservationRequest = {
	train: {
		line: 'RJX 60',
		product: 'EC_IC',
		category: 'RJX',
		number: '60',
		from: 'Budapest-Keleti',
		to: 'Wien Hbf',
		fromExtId: '5500003',
		toExtId: '8103000',
		fromUic: '005510017',
		toUic: '008101003',
		departure: '2026-09-07T07:30:00+02:00',
		arrival: '2026-09-07T10:20:00+02:00',
		fromPlatform: null,
		toPlatform: null,
		fromPlatformActual: null,
		toPlatformActual: null,
		departureRealtime: null,
		arrivalRealtime: null,
		samePlatformAfter: false,
		direction: null,
		amenities: [],
		occupancy: null,
		cancelled: false,
	},
	firstClass: false,
	seats: 1,
}

const money = (amount = 2, amountInDefaultCurrency = 740, key = 'EUR') => ({
	amount,
	amountInDefaultCurrency,
	currency: { key, name: key, isDefault: key === 'HUF' },
})

const reservationTicket = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
	offerId: 'ULO_2EUR_IK_2026',
	sameOfferId: 74357611,
	serviceId: '62',
	name: 'HELYJEGY / RESERVATION',
	passengerId: 0,
	carClassNumber: '2',
	carClassIndependent: false,
	placeReservationNeeded: true,
	quotaReservationNeeded: false,
	discountedGrossPrice: money(),
	grossPrice: money(),
	grossUnitPrice: money(),
	grossPriceExchanged: money(740, 740, 'HUF'),
	grossUnitPriceExchanged: money(740, 740, 'HUF'),
	isGroup: false,
	direction: 'OneWay',
	trainDependent: true,
	refundable: false,
	isInternational: true,
	amount: 1,
	placeTicket: {
		reserved: false,
		reservationFixed: false,
		reservationCode: null,
		reservationID: null,
		placeReservationServicesFilled: false,
		seatPosition: null,
		carriageNumber: null,
		serviceCode: '62',
		reservationType: 'Normal',
		reservationKind: '2nd class',
		trainCode: '60',
		startStationCode: '005510017',
		endStationCode: '008101003',
		startTime: '2026-09-07T07:30:00+02:00',
		arriveTime: '2026-09-07T10:20:00+02:00',
		quotaReservationHandlingParams: {
			reserved: false,
			reservationFixed: false,
			reservationCode: null,
			reservationID: null,
		},
		train: { code: '60', trainId: '2824229' },
	},
	...overrides,
})

const exactRoute = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
	transfersCount: 0,
	departure: { time: '2026-09-07T07:30:00+02:00' },
	arrival: { time: '2026-09-07T10:20:00+02:00' },
	travelClasses: [{
		name: '2',
		price: {
			amount: 2,
			amountInDefaultCurrency: 740,
			currency: { name: 'EUR', uicCode: 'EUR' },
		},
	}],
	details: {
		tickets: [reservationTicket()],
		routes: [{
			trainDetails: {
				modality: { code: 100 },
				trainKind: { name: 'railjet xpress', sortName: 'rjx', code: '3095' },
				trainNumber: '60',
				trainId: '21194475',
			},
			departure: { time: '2026-09-07T07:30:00+02:00' },
			arrival: { time: '2026-09-07T10:20:00+02:00' },
			startStation: { name: 'Budapest-Keleti', code: '005510017' },
			destionationStation: { name: 'Wien Hbf', code: '008101003' },
		}],
	},
	offerIdentity: 'CSCSAZON#rjx60#74357611',
	serializedOfferData: 'opaque-rjx60-reservation-data',
	orderDisabled: false,
	pricingFailed: false,
	direction: 'OneWay',
	...overrides,
})

const offerResponse = (routes: readonly Record<string, unknown>[] = [exactRoute()]): object => ({
	route: routes,
	warningMessages: [],
})

const response = (status: number, body: object | string): TransportResponse => ({
	status,
	body: typeof body === 'string' ? body : JSON.stringify(body),
})

const bookingFor = (context: MavReservationBookingContext): ReservationBooking => ({
	url: `bahnsparer-seller://open?state=${encodeURIComponent(JSON.stringify({
		version: 1,
		providerId: 'mav-reservation',
		originId: context.origin.code,
		destinationId: context.destination.code,
		isoDay: context.departure.slice(0, 10),
		travelClass: 'second',
		fareId: context.fareId,
		fareName: context.bookingFareName,
		legs: [{
			originId: context.origin.code,
			destinationId: context.destination.code,
			departure: context.departure,
			arrival: context.arrival,
			trainCategory: context.request.train.category,
			trainNumber: context.request.train.number,
		}],
		handoffToken: HANDOFF_TOKEN,
	}))}`,
	precision: 'fare',
	automation: 'same-origin-webview',
})

interface Harness {
	provider: ReturnType<typeof createMavReservationProvider>
	requests: TransportRequest[]
	booking: MavReservationBookingResolver
}

const providerOf = (
	body: object | string = offerResponse(),
	options: {
		status?: number
		booking?: MavReservationBookingResolver
		transport?: Transport
	} = {},
): Harness => {
	const requests: TransportRequest[] = []
	const transport: Transport = options.transport ?? vi.fn(async request => {
		requests.push(request)
		return response(options.status ?? 200, body)
	})
	const booking = options.booking ?? vi.fn(async context => bookingFor(context))
	return {
		requests,
		booking,
		provider: createMavReservationProvider({
			transport,
			resolveStation: resolveMavReservationStation,
			resolveExactBooking: booking,
			pool: immediatePool,
			randomUuid: () => SESSION_ID,
		}),
	}
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

describe('MAV reservation provider', () => {
	it('quotes one exact second-class seat in HUF with matching native EUR evidence', async () => {
		const { provider, requests, booking } = providerOf()

		const result = await provider.quote(REQUEST)

		expect(result).toMatchObject({
			kind: 'available',
			price: { amount: 740, currency: 'HUF' },
			mavCheckoutEvidence: {
				checkout: { amount: 740, currency: 'HUF', field: 'amountInDefaultCurrency' },
				native: { amount: 2, currency: 'EUR', field: 'amount' },
			},
			booking: { precision: 'fare', automation: 'same-origin-webview' },
		})
		expect(booking).toHaveBeenCalledOnce()
		expect(booking).toHaveBeenCalledWith(expect.objectContaining({
			sessionId: SESSION_ID,
			origin: { code: '005510017', name: 'Budapest-Keleti' },
			destination: { code: '008101003', name: 'Wien Hbf' },
			departure: '2026-09-07T07:30:00+02:00',
			arrival: '2026-09-07T10:20:00+02:00',
			trainId: '21194475',
			offerIdentity: 'CSCSAZON#rjx60#74357611',
			serializedOfferData: 'opaque-rjx60-reservation-data',
			fareId: 'ULO_2EUR_IK_2026',
			fareName: 'HELYJEGY / RESERVATION',
			checkoutHuf: 740,
			nativeEur: 2,
			rawRoute: expect.objectContaining({ direction: 'OneWay' }),
		}))

		expect(requests).toHaveLength(1)
		expect(requests[0]).toMatchObject({
			url: MAV_RESERVATION_OFFER_ENDPOINT,
			method: 'POST',
			headers: {
				Origin: 'https://jegy.mav.hu',
				Referer: 'https://jegy.mav.hu/',
				UserSessionId: JSON.stringify(SESSION_ID),
			},
		})
		expect(JSON.parse(requests[0]?.body ?? '{}')).toEqual({
			offerkind: '4',
			startStationCode: '005510017',
			innerStationsCodes: [],
			endStationCode: '008101003',
			modalities: [100],
			passangers: [{
				passengerCount: 1,
				passengerId: 0,
				customerTypeKey: '44',
				customerDiscountsKeys: [],
			}],
			isOneWayTicket: true,
			isTravelEndTime: false,
			isSupplementaryTicketsOnly: true,
			hasHungaryPass: false,
			travelStartDate: '2026-09-07T07:30:00+02:00',
			travelReturnDate: '2026-09-07T08:00:00+02:00',
			selectedServices: [62],
			selectedSearchServices: ['IK_CSAK_FELARAK', 'ATSZALLAS_NELKUL'],
			eszkozSzamok: [],
			isOfDetailedSearch: false,
			isFromTimeTable: false,
		})
	})

	it('returns unavailable for a non-matching route without preparing checkout', async () => {
		const route = clone(exactRoute())
		const details = route.details as { routes: Array<Record<string, unknown>> }
		details.routes[0]!.trainDetails = {
			...(details.routes[0]!.trainDetails as Record<string, unknown>),
			trainNumber: '62',
		}
		const { provider, booking } = providerOf(offerResponse([route]))

		await expect(provider.quote(REQUEST)).resolves.toEqual({ kind: 'unavailable' })
		expect(booking).not.toHaveBeenCalled()
	})

	it('rejects ambiguous exact results instead of selecting either reservation', async () => {
		const { provider, booking } = providerOf(offerResponse([exactRoute(), exactRoute()]))

		await expect(provider.quote(REQUEST)).rejects.toMatchObject({
			name: 'MavReservationProviderError', code: 'incomplete-response', retryable: false,
		})
		expect(booking).not.toHaveBeenCalled()
	})

	it.each([
		['wrong route class', () => {
			const route = clone(exactRoute())
			const tickets = (route.details as { tickets: Array<Record<string, unknown>> }).tickets
			const place = tickets[0]!.placeTicket as Record<string, unknown>
			place.reservationKind = '1st class'
			return route
		}],
		['assigned seat', () => {
			const route = clone(exactRoute())
			const tickets = (route.details as { tickets: Array<Record<string, unknown>> }).tickets
			const place = tickets[0]!.placeTicket as Record<string, unknown>
			place.reserved = true
			place.reservationID = 'held-seat'
			return route
		}],
		['contradictory native price', () => {
			const route = clone(exactRoute())
			const tickets = (route.details as { tickets: Array<Record<string, unknown>> }).tickets
			tickets[0]!.grossPrice = money(3, 740)
			return route
		}],
		['contradictory checkout price', () => {
			const route = clone(exactRoute())
			const tickets = (route.details as { tickets: Array<Record<string, unknown>> }).tickets
			tickets[0]!.grossUnitPriceExchanged = money(750, 750, 'HUF')
			return route
		}],
	] as const)('fails closed for %s evidence', async (_label, mutate) => {
		await expect(providerOf(offerResponse([mutate()])).provider.quote(REQUEST)).rejects.toMatchObject({
			name: 'MavReservationProviderError', code: 'invalid-response', retryable: false,
		})
	})

	it('does not treat a non-rail alternative as the requested train', async () => {
		const route = clone(exactRoute())
		const legs = (route.details as { routes: Array<Record<string, unknown>> }).routes
		const train = legs[0]!.trainDetails as Record<string, unknown>
		train.modality = { code: 200 }

		await expect(providerOf(offerResponse([route])).provider.quote(REQUEST))
			.resolves.toEqual({ kind: 'unavailable' })
	})

	it('rejects an unproven or non-one-use automated handoff', async () => {
		const booking = vi.fn<MavReservationBookingResolver>(async context => {
			const exact = bookingFor(context)
			const state = JSON.parse(decodeURIComponent(exact.url.split('state=')[1] ?? '')) as {
				handoffToken?: string
			}
			delete state.handoffToken
			return {
				...exact,
				url: `bahnsparer-seller://open?state=${encodeURIComponent(JSON.stringify(state))}`,
			}
		})

		await expect(providerOf(offerResponse(), { booking }).provider.quote(REQUEST)).rejects.toMatchObject({
			name: 'MavReservationProviderError', code: 'incomplete-response', retryable: false,
		})
	})

	it('supports only one second-class seat on measured direct Hungary corridors', () => {
		const provider = providerOf().provider
		expect(provider.supports(REQUEST)).toBe(true)
		expect(provider.supports({ ...REQUEST, firstClass: true })).toBe(false)
		expect(provider.supports({ ...REQUEST, seats: 2 })).toBe(false)
		expect(provider.supports({
			...REQUEST,
			train: { ...REQUEST.train, category: 'ICE' },
		})).toBe(false)
		expect(provider.supports({
			...REQUEST,
			train: {
				...REQUEST.train, fromExtId: '8000261', toExtId: '8103000',
				fromUic: '008020347', toUic: '008101003',
			},
		})).toBe(false)
		// Beyond the three stations the old map held: any M\u00c1V station now
		// counts, as long as one end is Hungarian.
		expect(provider.supports({
			...REQUEST,
			train: {
				...REQUEST.train, from: 'Budapest-Keleti', to: 'M\u00fcnchen Hbf',
				fromExtId: '5500003', toExtId: '8000261',
				fromUic: '005510017', toUic: '008020347',
			},
		})).toBe(true)
		expect(provider.supports({
			...REQUEST,
			train: { ...REQUEST.train, fromUic: null },
		})).toBe(false)
		expect(provider.supports({
			...REQUEST,
			train: { ...REQUEST.train, departure: '2026-09-07T07:30:00+99:99' },
		})).toBe(false)
	})

	it('classifies rate limits and rejects warning-bearing partial responses', async () => {
		await expect(providerOf('', { status: 429 }).provider.quote(REQUEST)).rejects.toEqual(
			new MavReservationProviderError('rate-limit', true),
		)
		await expect(providerOf({ route: [exactRoute()], warningMessages: ['Partial fare'] })
			.provider.quote(REQUEST)).rejects.toMatchObject({
				name: 'MavReservationProviderError', code: 'incomplete-response', retryable: false,
			})
	})
})
