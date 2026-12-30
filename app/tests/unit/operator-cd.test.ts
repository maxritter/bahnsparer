import { describe, expect, it, vi } from 'vitest'
import {
	CD_OPERATOR_DAY_ANCHOR_HOURS, CD_OPERATOR_MAX_CANDIDATES, createCdOperator,
	type CdOperatorOptions,
} from '../../src/lib/operator-cd.js'
import { resolveCdOperatorRoute } from '../../src/lib/operator-cd-stations.js'
import { createAutomatedSellerBookingLink } from '../../src/lib/seller-checkout-link.js'
import { cdWebInputCheck } from '../../src/lib/seller-cd-checkout-web-input.js'
import type { EcbRateProvider } from '../../src/lib/seller-fx.js'
import type {
	CdExactBookingResolver, CdFareEvidence, CdFareEvidenceResolver,
} from '../../src/lib/seller-cd-types.js'
import { createRequestPool } from '../../src/lib/throttle.js'
import { defaultFareOptions, type Station, type TransportRequest, type TransportResponse } from '../../src/lib/types.js'

const BERLIN: Station = { id: '8011160', extId: '8011160', name: 'Berlin Hbf' }
const PRAGUE: Station = { id: '5400014', extId: '5400014', name: 'Praha hl.n.' }

const FARE: CdFareEvidence = {
	fareId: 'cd-1-1-1',
	fareName: 'First Minute Europe',
	terms: {
		trainBinding: 'bound',
		validity: { kind: 'period', days: 2 },
		refund: 'permitted-with-fee',
		exchange: 'not-permitted',
		seatReservation: 'included',
		localTransit: 'not-included',
	},
	requiredFees: 'none',
	requiredAddOns: 'none',
	operators: [
		{ id: 'cd', name: '\u010cesk\u00e9 dr\u00e1hy' },
		{ id: 'db-fernverkehr', name: 'DB Fernverkehr' },
	],
}

const rates: EcbRateProvider = {
	rates: vi.fn<EcbRateProvider['rates']>(async () => ({
		kind: 'success',
		table: {
			source: 'ECB', baseCurrency: 'EUR', observedOn: '2026-08-25', unitsPerEuro: { EUR: 1, CZK: 25 },
		},
	})),
	toApproximateEur: vi.fn<EcbRateProvider['toApproximateEur']>(async money => money.currency === 'CZK' ? {
		original: money,
		approximateEur: Number((money.amount / 25).toFixed(2)),
		rate: { source: 'ECB', observedOn: '2026-08-25', currency: 'CZK', unitsPerEuro: 25 },
		cardOrIssuerFxFeesExcluded: true,
	} : null),
	savingAgainstEuro: vi.fn(async () => null),
}

const response = (body: unknown, status = 200): TransportResponse => ({
	status,
	body: typeof body === 'string' ? body : JSON.stringify({ d: body }),
})

const cdDate = (day: string, hour: number, minute: number): string => {
	const [year, month, date] = day.split('-').map(Number)
	return `/Date(${Date.UTC(year!, month! - 1, date!, hour, minute)})/`
}

const connection = (
	id: number,
	hour: number,
	trainNumber = String(170 + id),
): Record<string, unknown> => ({
	iID: id,
	iFlags: 1,
	aoTrains: [{
		sNum1: trainNumber,
		sType: 'rj',
		oTransportDetail: { iTrCat: 1, iTrSubCat: 0, iType: 1 },
		iStationKey1: 8098160,
		sStationName1: 'Berlin Hbf (tief)',
		dtDateTime1: cdDate('2026-10-15', hour, 28),
		iStationKey2: 5457076,
		sStationName2: 'Praha hl.n.',
		dtDateTime2: cdDate('2026-10-15', hour + 4, 31),
	}],
})

interface HarnessOptions {
	connectionsForAnchor?: (hour: number) => readonly Record<string, unknown>[]
	pricesFor?: (ids: readonly number[], handle: number) => readonly Record<string, unknown>[]
	resolveFareEvidence?: CdFareEvidenceResolver
	resolveExactBooking?: CdExactBookingResolver
}

const operatorOf = ({
	connectionsForAnchor = () => [connection(1, 19, '179')],
	pricesFor = ids => ids.map(() => ({ iPrice: 42000, iFlags: 1 })),
	resolveFareEvidence = vi.fn(async () => FARE),
	resolveExactBooking = vi.fn<CdExactBookingResolver>(async context => {
		const link = createAutomatedSellerBookingLink(
			'cd', context.request, context.fare.fareId, context.fare.fareName, '04'.repeat(32),
		)
		return link ? { ...link, precision: 'fare', automation: 'same-origin-webview' } : null
	}),
}: HarnessOptions = {}): {
	operator: ReturnType<typeof createCdOperator>
	requests: TransportRequest[]
	resolveFareEvidence: CdFareEvidenceResolver
	resolveExactBooking: CdExactBookingResolver
} => {
	const requests: TransportRequest[] = []
	let stationRequest = 0
	const transport: CdOperatorOptions['transport'] = vi.fn(async request => {
		requests.push(request)
		const endpoint = request.url.slice(request.url.lastIndexOf('/') + 1)
		if (endpoint === 'SearchGlobalListItemInfoExt') {
			const station = stationRequest === 0
				? { iListID: 100003, sName: 'Berlin Hbf' }
				: { iListID: 100003, sName: 'Praha hl.n.' }
			stationRequest += 1
			return response([{ oItem: station }])
		}
		if (endpoint === 'CreateSession') return response({ sSessionID: 'operator-session' })
		if (endpoint === 'SearchConnectionInfo1') {
			const body = JSON.parse(request.body ?? '{}') as { dtDateTime?: string }
			const wallMs = Number(/^\/Date\((\d+)\)\/$/.exec(body.dtDateTime ?? '')?.[1])
			return response({
				iHandle: wallMs,
				oConnInfo: { aoConnections: connectionsForAnchor(new Date(wallMs).getUTCHours()) },
			})
		}
		if (endpoint === 'GetConnectionsPrice') {
			const body = JSON.parse(request.body ?? '{}') as { aiConnID?: number[], iHandle?: number }
			return response(pricesFor(body.aiConnID ?? [], body.iHandle ?? -1))
		}
		return response('', 404)
	})
	return {
		operator: createCdOperator({
			transport,
			rates,
			resolveFareEvidence,
			resolveExactBooking,
			requestPool: createRequestPool({ concurrency: 2, spacingMs: 0, retries: 0 }),
		}),
		requests,
		resolveFareEvidence,
		resolveExactBooking,
	}
}

describe('\u010cD independent journey seller', () => {
	it('discovers the opened day, deduplicates anchor overlap and exposes an exact fare checkout', async () => {
		const { operator, requests, resolveFareEvidence, resolveExactBooking } = operatorOf()
		expect(operator).toMatchObject({
			id: 'cd',
			role: 'journey-seller',
			surfaces: { dayList: true, calendar: true, background: true },
		})
		expect(operator.matchesLeg).toBeUndefined()
		const route = operator.serves(BERLIN, PRAGUE)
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
		const trips = await operator.day(route!, '2026-10-15', options)

		expect(trips).toHaveLength(1)
		expect(trips[0]).toMatchObject({
			id: 'cd-1-cd-1-1-1',
			providerId: 'cd',
			operator: '\u010cesk\u00e9 dr\u00e1hy + DB Fernverkehr',
			departure: '2026-10-15T19:28:00+02:00',
			arrival: '2026-10-15T23:31:00+02:00',
			durationMs: 14_580_000,
			price: 16.8,
			originalPrice: { amount: 420, currency: 'CZK' },
			priceApproximation: {
				source: 'ECB', observedOn: '2026-08-25', unitsPerEuro: 25,
				cardOrIssuerFxFeesExcluded: true,
			},
			changes: 0,
			departureStation: 'Berlin Hbf',
			arrivalStation: 'Praha hl.n.',
			className: 'First Minute Europe',
			booking: { precision: 'fare' },
			itinerary: { legs: [expect.objectContaining({
				mode: 'rail',
				departure: '2026-10-15T19:28:00+02:00',
				arrival: '2026-10-15T23:31:00+02:00',
				trainCategory: 'rj',
				trainNumber: '179',
			})] },
		})
		expect(operator.bookingLink(route!, '2026-10-15', options, trips[0]))
			.toEqual(trips[0]?.booking)
		expect(requests.filter(request => request.url.endsWith('/SearchConnectionInfo1')))
			.toHaveLength(CD_OPERATOR_DAY_ANCHOR_HOURS.length)
		expect(requests.filter(request => request.url.endsWith('/GetConnectionsPrice'))).toHaveLength(1)
		expect(resolveFareEvidence).toHaveBeenCalledTimes(1)
		expect(resolveExactBooking).toHaveBeenCalledTimes(1)
		expect(resolveExactBooking).toHaveBeenCalledWith(expect.objectContaining({
			request: expect.objectContaining({
				travelClass: 'second',
				travellers: [expect.objectContaining({ bahncard: null, deutschlandTicket: false })],
			}),
		}))
	})

	it('hands the fare check the station keys CD returned for Berlin Hbf (tief)', async () => {
		const { operator, resolveFareEvidence } = operatorOf()
		const options = { ...defaultFareOptions(), travellers: [{ type: 'ERWACHSENER' as const, age: 35, bahncard: null }] }
		await operator.day(operator.serves(BERLIN, PRAGUE)!, '2026-10-15', options)

		const context = vi.mocked(resolveFareEvidence).mock.calls[0]?.[0]
		expect(context?.route.origin).toMatchObject({
			stationKeys: [8098160],
			stationNames: ['Berlin Hbf', 'Berlin Hbf (tief)'],
		})
		expect(context?.route.destination.stationKeys).toEqual([5457076])
		// The real web-shop input check, which refused every Berlin Hbf candidate
		// with `station-key` before the keys were pinned.
		expect(cdWebInputCheck(context!)).toMatchObject({ input: expect.objectContaining({}) })
	})

	it('scans calendar and alert prices without opening fare evidence or checkout', async () => {
		const { operator, resolveFareEvidence, resolveExactBooking } = operatorOf()
		const route = operator.serves(BERLIN, PRAGUE)

		const trips = await operator.scanDay!(route!, '2026-10-15', defaultFareOptions())

		expect(trips).toHaveLength(1)
		expect(trips[0]).toMatchObject({
			providerId: 'cd',
			operator: '\u010cD',
			originalPrice: { amount: 420, currency: 'CZK' },
			priceApproximation: { source: 'ECB', observedOn: '2026-08-25' },
			itinerary: { legs: [expect.objectContaining({ trainNumber: '179' })] },
		})
		expect(trips[0]?.booking).toBeUndefined()
		expect(resolveFareEvidence).not.toHaveBeenCalled()
		expect(resolveExactBooking).not.toHaveBeenCalled()
	})

	it('bounds the candidates collected across anchors before fare and checkout work', async () => {
		const { operator, resolveFareEvidence, resolveExactBooking } = operatorOf({
			connectionsForAnchor: hour => Array.from({ length: 4 }, (_, index) =>
				connection(hour * 10 + index + 1, Math.min(hour + index, 19))),
		})
		const route = operator.serves(BERLIN, PRAGUE)

		const trips = await operator.day(route!, '2026-10-15', defaultFareOptions())

		expect(trips).toHaveLength(CD_OPERATOR_MAX_CANDIDATES)
		expect(resolveFareEvidence).toHaveBeenCalledTimes(CD_OPERATOR_MAX_CANDIDATES)
		expect(resolveExactBooking).toHaveBeenCalledTimes(CD_OPERATOR_MAX_CANDIDATES)
	})

	it.each([
		['the live unavailable sentinel', -1],
		['a fractional heller value', 42000.5],
	] as const)('drops %s without discarding its valid positional sibling', async (_label, invalidPrice) => {
		const { operator, resolveFareEvidence, resolveExactBooking } = operatorOf({
			connectionsForAnchor: () => [connection(1, 18, '178'), connection(2, 19, '179')],
			pricesFor: ids => ids.map(id => id === 1
				? { iPrice: 42000, iFlags: 1 }
				: { iPrice: invalidPrice, iFlags: 1 }),
		})
		const route = operator.serves(BERLIN, PRAGUE)

		const trips = await operator.day(route!, '2026-10-15', defaultFareOptions())

		expect(trips).toHaveLength(1)
		expect(trips[0]).toMatchObject({ id: 'cd-1-cd-1-1-1', originalPrice: { amount: 420, currency: 'CZK' } })
		expect(resolveFareEvidence).toHaveBeenCalledTimes(1)
		expect(resolveFareEvidence).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 1 }))
		expect(resolveExactBooking).toHaveBeenCalledTimes(1)
	})

	it('drops an incomplete handle while retaining complete prices from other handles', async () => {
		const { operator, resolveFareEvidence } = operatorOf({
			connectionsForAnchor: hour => [connection(hour + 1, hour, String(170 + hour))],
			pricesFor: ids => ids[0] === 1 ? [] : [{ iPrice: 42000, iFlags: 1 }],
		})
		const route = operator.serves(BERLIN, PRAGUE)

		const trips = await operator.day(route!, '2026-10-15', defaultFareOptions())

		expect(trips).toHaveLength(CD_OPERATOR_DAY_ANCHOR_HOURS.length - 1)
		expect(trips.map(trip => trip.departure)).toEqual([
			'2026-10-15T06:28:00+02:00',
			'2026-10-15T12:28:00+02:00',
			'2026-10-15T18:28:00+02:00',
		])
		expect(resolveFareEvidence).toHaveBeenCalledTimes(CD_OPERATOR_DAY_ANCHOR_HOURS.length - 1)
		expect(resolveFareEvidence).not.toHaveBeenCalledWith(expect.objectContaining({ connectionId: 1 }))
	})

	it('prices a duplicate itinerary through its newest still-valid search handle', async () => {
		const newestHandle = Date.UTC(2026, 9, 15, 18)
		const { operator, requests, resolveFareEvidence } = operatorOf({
			pricesFor: (ids, handle) => handle === newestHandle
				? ids.map(() => ({ iPrice: 42000, iFlags: 1 }))
				: [],
		})
		const route = operator.serves(BERLIN, PRAGUE)

		const trips = await operator.day(route!, '2026-10-15', defaultFareOptions())

		expect(trips).toHaveLength(1)
		expect(resolveFareEvidence).toHaveBeenCalledTimes(1)
		const priceRequest = requests.find(request => request.url.endsWith('/GetConnectionsPrice'))
		expect(JSON.parse(priceRequest?.body ?? '{}')).toMatchObject({ iHandle: newestHandle, aiConnID: [1] })
	})

	it('drops a failed handle request while retaining complete prices from other handles', async () => {
		const { operator, resolveFareEvidence } = operatorOf({
			connectionsForAnchor: hour => [connection(hour + 1, hour, String(170 + hour))],
			pricesFor: ids => {
				if (ids[0] === 1) throw new Error('connection handle expired')
				return [{ iPrice: 42000, iFlags: 1 }]
			},
		})
		const route = operator.serves(BERLIN, PRAGUE)

		const trips = await operator.day(route!, '2026-10-15', defaultFareOptions())

		expect(trips).toHaveLength(CD_OPERATOR_DAY_ANCHOR_HOURS.length - 1)
		expect(resolveFareEvidence).toHaveBeenCalledTimes(CD_OPERATOR_DAY_ANCHOR_HOURS.length - 1)
	})

	it('blocks only unverified class and party shapes, without hiding DB trains', () => {
		const { operator, requests } = operatorOf()
		expect(operator.matchesLeg).toBeUndefined()
		expect(operator.blocks({ ...defaultFareOptions(), firstClass: true })).toBe('first-class')
		expect(operator.blocks({
			...defaultFareOptions(),
			travellers: [
				{ type: 'ERWACHSENER', bahncard: null },
				{ type: 'ERWACHSENER', bahncard: null },
			],
		})).toBe('party')
		expect(operator.blocks({ ...defaultFareOptions(), bikeCarriage: true })).toBe('party')
		expect(operator.blocks({
			...defaultFareOptions(),
			travellers: [{ type: 'ERWACHSENER', bahncard: 'BC50_2', deutschlandTicket: true }],
		})).toBeNull()
		// The shipped corridor used to run one way only; CD sells both.
		expect(operator.serves(PRAGUE, BERLIN)).not.toBeNull()
		expect(operator.serves(BERLIN, PRAGUE)).not.toBeNull()
		// Nothing that never enters Czechia, and no journey to the same station.
		expect(operator.serves(BERLIN, { id: '8000261', extId: '8000261', name: 'M\u00fcnchen Hbf' }))
			.toBeNull()
		expect(operator.serves(PRAGUE, PRAGUE)).toBeNull()
		expect(operator.serves(BERLIN, { id: '8000261', extId: '8000261', name: 'M\u00fcnchen Hbf' }))
			.toBeNull()
		expect(requests).toEqual([])
	})

	it('does not expose a price without independently verified fare terms and exact checkout', async () => {
		const withoutFare = operatorOf({ resolveFareEvidence: vi.fn(async () => null) })
		const route = withoutFare.operator.serves(BERLIN, PRAGUE)
		expect(await withoutFare.operator.day(route!, '2026-10-15', defaultFareOptions())).toEqual([])
		expect(withoutFare.resolveExactBooking).not.toHaveBeenCalled()

		const withoutCheckout = operatorOf({ resolveExactBooking: vi.fn(async () => null) })
		const secondRoute = withoutCheckout.operator.serves(BERLIN, PRAGUE)
		expect(await withoutCheckout.operator.day(secondRoute!, '2026-10-15', defaultFareOptions())).toEqual([])

		const forgedCheckout = operatorOf({ resolveExactBooking: vi.fn<CdExactBookingResolver>(async () => ({
			href: 'https://www.cd.cz/en/spojeni-a-jizdenka/',
			precision: 'fare',
			automation: 'same-origin-webview',
		})) })
		const thirdRoute = forgedCheckout.operator.serves(BERLIN, PRAGUE)
		expect(await forgedCheckout.operator.day(thirdRoute!, '2026-10-15', defaultFareOptions())).toEqual([])
	})

	it('returns no trips rather than throwing when every connection is unpriced (iPrice: -1)', async () => {
		const { operator, resolveFareEvidence } = operatorOf({
			pricesFor: ids => ids.map(() => ({ iPrice: -1, iFlags: 0 })),
		})
		const route = operator.serves(BERLIN, PRAGUE)

		await expect(operator.day(route!, '2026-10-15', defaultFareOptions())).resolves.toEqual([])
		expect(resolveFareEvidence).not.toHaveBeenCalled()
	})

	it('resolves German exonyms for Czech stations using the generated Czech station map', () => {
		const brnoRoute = resolveCdOperatorRoute(
			{ id: '8000261', extId: '8000261', name: 'M\u00fcnchen Hbf' },
			{ id: '5400001', extId: '5400001', name: 'Br\u00fcnn Hbf' },
		)
		const plzenRoute = resolveCdOperatorRoute(
			{ id: '8000261', extId: '8000261', name: 'M\u00fcnchen Hbf' },
			{ id: '5400012', extId: '5400012', name: 'Pilsen Hbf' },
		)
		expect(brnoRoute?.destination.searchName).toBe('Brno hl.n.')
		expect(plzenRoute?.destination.searchName).toBe('Plze\u0148 hl.n.')
	})

	it('fails closed when CD omits a requested connection price', async () => {
		const { operator, resolveFareEvidence } = operatorOf({ pricesFor: () => [] })
		const route = operator.serves(BERLIN, PRAGUE)

		await expect(operator.day(route!, '2026-10-15', defaultFareOptions()))
			.rejects.toThrow('\u010cD -> incomplete-response')
		expect(resolveFareEvidence).not.toHaveBeenCalled()
	})
})
