import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { createAutomatedSellerBookingLink } from '../../src/lib/seller-checkout-link.js'
import {
	createMavOperator, type MavOperatorOptions,
} from '../../src/lib/operator-mav.js'
import { MAV_OFFER_ENDPOINT, type MavExactBookingResolver } from '../../src/lib/seller-mav.js'
import { defaultFareOptions } from '../../src/lib/types.js'
import { required } from '../support/factories.js'
import type { Station, Transport, TransportRequest, TransportResponse } from '../../src/lib/types.js'

const HERE = dirname(fileURLToPath(import.meta.url))

const SESSION_ID = '7ced8f41-e278-44d6-a209-7f0626d46f69'
// The uic is the code DB itself writes on the station, measured 2026-09-02.
const MUNICH: Station = { id: '8000261', extId: '8000261', name: 'M\u00fcnchen Hbf', uic: '008020347' }
const VIENNA: Station = { id: '8103000', extId: '8103000', name: 'Wien Hbf', uic: '008101003' }
const BERLIN: Station = { id: '8011160', extId: '8011160', name: 'Berlin Hbf', uic: '008065969' }
const DRESDEN: Station = { id: '8010085', extId: '8010085', name: 'Dresden Hbf', uic: '008006050' }
const BUDAPEST: Station = { id: '5500003', extId: '5500003', name: 'Budapest-Keleti', uic: '005510017' }

const money = (amount: number, amountInDefaultCurrency: number, currency: 'EUR' | 'HUF') => ({
	amount,
	amountInDefaultCurrency,
	currency: { key: currency, name: currency, uicCode: currency, isDefault: currency === 'HUF' },
})

const ticket = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
	offerId: 'START_EUROPA_DE_RJX_2KO_IK',
	sameOfferId: 6101,
	serviceId: '50',
	serverServiceInformation: 'verified-fare-61',
	name: 'START Europa DE',
	passengerId: 0,
	takeOverModes: ['HomePrinted', 'Mobile'],
	offerValidFrom: '2026-09-18T00:00:00+02:00',
	offerValidTo: '2026-09-19T23:59:59+02:00',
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

const directRoute = (
	operatorCode = '1155',
	overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
	domesticSeasonTicket: false,
	hungaryPass: false,
	sameOfferId: 6101,
	offerGroupCode: 'CSCSAZON#rjx61',
	offerIdentity: 'CSCSAZON#rjx61#6101',
	transfersCount: 0,
	departure: { time: '2026-09-18T07:09:00+02:00' },
	arrival: { time: '2026-09-18T14:35:00+02:00' },
	name: '61',
	lastStation: 'Budapest-Keleti',
	travelClasses: [{
		name: '2',
		price: { amount: 51, amountInDefaultCurrency: 18870, currency: { name: 'EUR', uicCode: 'EUR' } },
	}],
	details: {
		trainFullName: '61',
		tickets: [ticket()],
		routes: [{
			trainDetails: {
				modality: { code: 100 },
				trainKind: { name: 'railjet xpress', sortName: 'rjx', code: '3095' },
				trainNumber: '61',
				trainId: '21191638',
				jeId: '2824264',
				kozlekedesiTarsasagKod: operatorCode,
			},
			departure: { time: '2026-09-18T07:09:00+02:00' },
			arrival: { time: '2026-09-18T14:35:00+02:00' },
			startStation: { name: 'M\u00fcnchen Hbf', code: '008020347' },
			destionationStation: { name: 'Budapest-Keleti', code: '005510017' },
		}],
	},
	serializedOfferData: 'opaque-rjx61-checkout-data',
	onlyForRegisteredUser: false,
	orderDisabled: false,
	orderDisabledReason: '',
	pricingFailed: false,
	direction: 'OneWay',
	...overrides,
})

/** An offer M\u00c1V lists and then cannot hand over as an exact fare. */
const unpriceableRoute = (): Record<string, unknown> => ({
	...directRoute('1181', {
		sameOfferId: 6102,
		offerIdentity: 'other#6102',
		departure: { time: '2026-09-18T09:09:00+02:00' },
		arrival: { time: '2026-09-18T16:35:00+02:00' },
	}),
	details: {
		trainFullName: '63',
		// The offer is listed, and its ticket total contradicts the offer price -
		// M\u00c1V cannot hand this one over as an exact fare.
		tickets: [ticket({
			sameOfferId: 6102,
			discountedGrossPrice: money(44, 16000, 'EUR'),
			grossPrice: money(44, 16000, 'EUR'),
			grossUnitPrice: money(44, 16000, 'EUR'),
			grossPriceExchanged: money(16000, 16000, 'HUF'),
			grossUnitPriceExchanged: money(16000, 16000, 'HUF'),
		})],
		routes: [{
			trainDetails: {
				modality: { code: 100 },
				trainKind: { name: 'railjet xpress', sortName: 'rjx', code: '3095' },
				trainNumber: '63',
				trainId: '21191639',
				jeId: '2824265',
				kozlekedesiTarsasagKod: '1181',
			},
			departure: { time: '2026-09-18T09:09:00+02:00' },
			arrival: { time: '2026-09-18T16:35:00+02:00' },
			startStation: { name: 'M\u00fcnchen Hbf', code: '008020347' },
			destionationStation: { name: 'Budapest-Keleti', code: '005510017' },
		}],
	},
})

const response = (
	routes: readonly Record<string, unknown>[],
): TransportResponse => ({
	status: 200,
	body: JSON.stringify({ isOfDetailedSearch: false, route: routes, warningMessages: [] }),
})

interface Harness {
	operator: ReturnType<typeof createMavOperator>
	requests: TransportRequest[]
	resolveExactBooking: MavOperatorOptions['resolveExactBooking']
}

/** The operator against one exact response M\u00c1V returned. */
const operatorOfBody = (body: string): Harness => {
	const requests: TransportRequest[] = []
	const transport: Transport = vi.fn(async request => {
		requests.push(request)
		return { status: 200, body }
	})
	const resolveExactBooking = vi.fn<MavExactBookingResolver>(async context => ({
		href: createAutomatedSellerBookingLink(
			'mav', context.request, context.fareId, 'START Europa AT', '03'.repeat(32),
		)?.href ?? '',
		precision: 'fare',
		automation: 'same-origin-webview',
	}))
	return {
		operator: createMavOperator({ transport, resolveExactBooking, randomUuid: () => SESSION_ID }),
		requests,
		resolveExactBooking,
	}
}

const operatorOf = (routes = [directRoute()]): Harness => {
	const requests: TransportRequest[] = []
	const transport: Transport = vi.fn(async request => {
		requests.push(request)
		return response(routes)
	})
	const resolveExactBooking = vi.fn<MavExactBookingResolver>(async context => ({
		href: createAutomatedSellerBookingLink(
			'mav', context.request, context.fareId, 'START Europa DE', '03'.repeat(32),
		)?.href ?? '',
		precision: 'fare',
		automation: 'same-origin-webview',
	}))
	return {
		operator: createMavOperator({
			transport,
			resolveExactBooking,
			randomUuid: () => SESSION_ID,
		}),
		requests,
		resolveExactBooking,
	}
}

describe('M\u00c1V independent operator', () => {
	it('discovers a M\u00c1V train from the route and day, retains the exact EUR total and prepares checkout', async () => {
		const { operator, requests, resolveExactBooking } = operatorOf([
			directRoute(), directRoute('1181', { sameOfferId: 6102, offerIdentity: 'other#6102' }),
		])
		expect(operator.role).toBe('journey-seller')
		expect(operator.surfaces).toEqual({ dayList: true, calendar: true, background: true })
		expect(operator.matchesLeg).toBeUndefined()
		const route = operator.serves(MUNICH, BUDAPEST)
		expect(route).not.toBeNull()
		expect(requests).toEqual([])

		const options = {
			...defaultFareOptions(),
			travellers: [{
				type: 'ERWACHSENER' as const,
				age: 35,
				bahncard: 'BC25_2' as const,
				deutschlandTicket: true,
			}],
		}
		const trips = await operator.day(route!, '2026-09-18', options)

		expect(trips).toHaveLength(1)
		expect(trips[0]).toMatchObject({
			providerId: 'mav',
			operator: 'M\u00c1V',
			departure: '2026-09-18T07:09:00+02:00',
			arrival: '2026-09-18T14:35:00+02:00',
			durationMs: 26_760_000,
			price: 51,
			changes: 0,
			departureStation: 'M\u00fcnchen Hbf',
			arrivalStation: 'Budapest-Keleti',
			className: 'START Europa DE',
			booking: { precision: 'fare' },
			itinerary: { legs: [expect.objectContaining({
				trainCategory: 'rjx', trainNumber: '61',
			})] },
		})
		expect(operator.bookingLink(route!, '2026-09-18', options, trips[0]))
			.toEqual(trips[0]?.booking)
		expect(requests).toHaveLength(1)
		expect(requests[0]?.url).toBe(MAV_OFFER_ENDPOINT)
		expect(JSON.parse(requests[0]?.body ?? '{}')).toMatchObject({
			startStationCode: '008020347',
			innerStationsCodes: [],
			endStationCode: '005510017',
			selectedSearchServices: [],
			travelStartDate: '2026-09-18T00:00:00+02:00',
			travelReturnDate: '2026-09-18T00:30:00+02:00',
		})
		expect(resolveExactBooking).toHaveBeenCalledTimes(1)
		expect(resolveExactBooking).toHaveBeenCalledWith(expect.objectContaining({
			sessionId: SESSION_ID,
			request: expect.objectContaining({
				travelClass: 'second',
				travellers: [expect.objectContaining({ bahncard: null, deutschlandTicket: false })],
			}),
		}))
	})

	it('prices the ticket M\u00c1V sells and skips its reservation-only offer', async () => {
		// Recorded 2026-09-02, Wien Hbf -> Budapest-Keleti: M\u00c1V returned two
		// offers for the 06:40 K\u00c1LM\u00c1N IMRE - a reservation-only product at 37 EUR
		// (serviceId 62) and the ticket at 13 EUR. Reading the reservation as a
		// broken response failed the whole day, so a corridor M\u00c1V genuinely sells
		// showed nothing at all.
		const body = readFileSync(join(HERE, '..', 'fixtures', 'mav-wien-budapest.json'), 'utf8')
		const { operator } = operatorOfBody(body)
		const route = operator.serves(VIENNA, BUDAPEST)
		expect(route).not.toBeNull()

		const trips = await operator.day(route!, '2026-09-23', defaultFareOptions())

		expect(trips).toHaveLength(1)
		expect(trips[0]).toMatchObject({ price: 13, changes: 0 })
	})

	it('refuses a journey whose first train leaves from another station', async () => {
		// Recorded 2026-09-02, Berlin Hbf -> Budapest-Keleti: M\u00c1V sells it, but
		// the first train leaves from Berlin Hbf (Tief) after a walk M\u00c1V lists as
		// its own segment. Naming that train's 05:36 departure as Berlin Hbf's
		// would give the traveller a departure they cannot make from where they
		// searched, so the offer is not presented as a train between those two
		// stations.
		const body = readFileSync(join(HERE, '..', 'fixtures', 'mav-berlin-budapest.json'), 'utf8')
		const { operator } = operatorOfBody(body)
		const route = operator.serves(BERLIN, BUDAPEST)
		expect(route).not.toBeNull()

		await expect(operator.day(route!, '2026-09-23', defaultFareOptions())).resolves.toEqual([])
	})

	it('refuses a journey whose last train stops short of the station asked about', async () => {
		// Recorded 2026-09-02, Dresden Hbf -> Budapest-Keleti: two trains ending at
		// Budapest-Nyugati at 16:28, then city transport to Keleti at 17:03. M\u00c1V
		// sells it, but the train part does not run to the station this search
		// compares against, and presenting the 16:28 arrival as Keleti would put a
		// fare against a DB journey it does not match.
		const body = readFileSync(join(HERE, '..', 'fixtures', 'mav-dresden-budapest.json'), 'utf8')
		const { operator } = operatorOfBody(body)
		const trips = await operator.day(
			operator.serves(DRESDEN, BUDAPEST)!, '2026-09-23', defaultFareOptions(),
		)

		expect(trips).toEqual([])
	})

	it('reports no fare rather than an error when every offer is reservation-only', async () => {
		const recorded = JSON.parse(readFileSync(join(HERE, '..', 'fixtures', 'mav-wien-budapest.json'), 'utf8'))
		const reservationOnly = JSON.stringify({ ...recorded, route: [recorded.route[0]] })
		const { operator } = operatorOfBody(reservationOnly)
		await expect(operator.day(operator.serves(VIENNA, BUDAPEST)!, '2026-09-23', defaultFareOptions()))
			.resolves.toEqual([])
	})

	it('stays unknown rather than reporting no train when nothing could be priced', async () => {
		const recorded = JSON.parse(readFileSync(join(HERE, '..', 'fixtures', 'mav-wien-budapest.json'), 'utf8'))
		const broken = JSON.parse(JSON.stringify(recorded.route[1]))
		broken.details.tickets[0].grossPrice = null
		const { operator } = operatorOfBody(JSON.stringify({ ...recorded, route: [broken] }))
		await expect(operator.day(operator.serves(VIENNA, BUDAPEST)!, '2026-09-23', defaultFareOptions()))
			.rejects.toThrow()
	})

	it('scans exact EUR fares without calling or returning the real checkout resolver', async () => {
		const { operator, resolveExactBooking } = operatorOf()
		const route = operator.serves(MUNICH, BUDAPEST)

		const trips = await operator.scanDay!(route!, '2026-09-18', defaultFareOptions())

		expect(operator.surfaces).toEqual({ dayList: true, calendar: true, background: true })
		expect(trips).toHaveLength(1)
		expect(trips[0]).toMatchObject({ price: 51, itinerary: { legs: expect.any(Array) } })
		expect(trips[0]?.booking).toBeUndefined()
		expect(resolveExactBooking).not.toHaveBeenCalled()
	})

	it('blocks only the currently unverified party and class mappings before a request', () => {
		const { operator, requests } = operatorOf()
		expect(operator.blocks({ ...defaultFareOptions(), firstClass: true })).toBe('first-class')
		expect(operator.blocks({
			...defaultFareOptions(),
			travellers: [{ type: 'ERWACHSENER', age: 35, bahncard: 'BC50_2' }],
		})).toBeNull()
		expect(operator.blocks({
			...defaultFareOptions(),
			travellers: [{ type: 'SENIOR', age: 70, bahncard: null }],
		})).toBe('party')
		expect(operator.blocks({
			...defaultFareOptions(),
			travellers: [
				{ type: 'ERWACHSENER', age: 35, bahncard: null },
				{ type: 'ERWACHSENER', age: 40, bahncard: null },
			],
		})).toBe('party')
		expect(requests).toEqual([])
	})

	it('fails closed when M\u00c1V returns an incomplete fare total', async () => {
		const invalid = directRoute()
		invalid.travelClasses = [{
			name: '2',
			price: { amount: 49, amountInDefaultCurrency: 18130, currency: { name: 'EUR', uicCode: 'EUR' } },
		}]
		const { operator, resolveExactBooking } = operatorOf([invalid])
		const route = operator.serves(MUNICH, BUDAPEST)

		await expect(operator.day(route!, '2026-09-18', defaultFareOptions()))
			.rejects.toThrow('incomplete-response')
		expect(resolveExactBooking).not.toHaveBeenCalled()
	})

	it('keeps the exact fare beside an offer M\u00c1V lists but cannot hand over as an exact fare', async () => {
		const { operator } = operatorOf([directRoute(), unpriceableRoute()])
		const route = operator.serves(MUNICH, BUDAPEST)

		const trips = await operator.day(required(route, 'route'), '2026-09-18', defaultFareOptions())
		expect(trips.map(trip => trip.departure)).toEqual(['2026-09-18T07:09:00+02:00'])
	})

	it('keeps unknown and malformed routes out of the journey list', async () => {
		const incomplete = directRoute('1155')
		const details = incomplete.details as { routes: Array<Record<string, unknown>> }
		const train = details.routes[0]?.trainDetails as Record<string, unknown>
		delete train.trainNumber
		const { operator, resolveExactBooking } = operatorOf([incomplete])
		const route = operator.serves(MUNICH, BUDAPEST)

		await expect(operator.day(route!, '2026-09-18', defaultFareOptions())).resolves.toEqual([])
		expect(resolveExactBooking).not.toHaveBeenCalled()
	})
})
