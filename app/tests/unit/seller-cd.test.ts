import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { createCdSellerProvider } from '../../src/lib/seller-cd.js'
import { resolveMeasuredCdRoute } from '../../src/lib/seller-stations.js'
import { sellerQuoteMatchesRequest } from '../../src/lib/seller-quotes.js'
import { createAutomatedSellerBookingLink } from '../../src/lib/seller-checkout-link.js'
import type {
	CdExactBookingContext, CdExactBookingResolver, CdFareEvidence, CdFareEvidenceResolver, CdSellerRoute,
	CdSellerRouteResolver,
} from '../../src/lib/seller-cd-types.js'
import type { SellerItinerary, SellerStationIdentity } from '../../src/lib/seller-match.js'
import type { SellerQuoteRequest } from '../../src/lib/seller-quotes.js'
import type { Transport, TransportRequest, TransportResponse } from '../../src/lib/types.js'

interface FixtureEnvelope {
	d: unknown
}

interface CdFixture {
	originSearch: FixtureEnvelope
	destinationSearch: FixtureEnvelope
	session: FixtureEnvelope
	search: FixtureEnvelope
	prices: FixtureEnvelope
}

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = JSON.parse(readFileSync(
	join(HERE, '..', 'fixtures', 'seller-cd-berlin-prague.json'),
	'utf8',
)) as CdFixture

const BERLIN: SellerStationIdentity = {
	identifiers: ['db:8011160', 'cd:8098160'],
	displayName: 'Berlin Hbf',
}
const PRAGUE: SellerStationIdentity = {
	identifiers: ['cd:5457076'],
	displayName: 'Praha hl.n.',
}

const ITINERARY: SellerItinerary = {
	legs: [{
		mode: 'rail',
		origin: BERLIN,
		destination: PRAGUE,
		departure: '2026-10-15T19:28:00+02:00',
		arrival: '2026-10-15T23:31:00+02:00',
		trainCategory: 'rj',
		trainNumber: '179',
	}],
}

const REQUEST: SellerQuoteRequest = {
	origin: BERLIN,
	destination: PRAGUE,
	isoDay: '2026-10-15',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: ITINERARY,
}

const ROUTE: CdSellerRoute = {
	origin: {
		searchListId: 100003,
		searchName: 'Berlin Hbf',
		stationKeys: [8098160],
		stationNames: ['Berlin Hbf (tief)'],
		identity: BERLIN,
	},
	destination: {
		searchListId: 100003,
		searchName: 'Praha hl.n.',
		stationKeys: [5457076],
		stationNames: ['Praha hl.n.'],
		identity: PRAGUE,
	},
	stations: [],
}

const FARE: CdFareEvidence = {
	fareId: 'first-minute-europe',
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

const cloneFixture = (): CdFixture => JSON.parse(JSON.stringify(FIXTURE)) as CdFixture

const asObject = (value: unknown): Record<string, unknown> => value as Record<string, unknown>

const connectionOf = (fixture: CdFixture): Record<string, unknown> => {
	const search = asObject(fixture.search.d)
	const connectionInfo = asObject(search.oConnInfo)
	return (connectionInfo.aoConnections as Array<Record<string, unknown>>)[0]!
}

const legOf = (fixture: CdFixture): Record<string, unknown> =>
	(connectionOf(fixture).aoTrains as Array<Record<string, unknown>>)[0]!

const priceOf = (fixture: CdFixture): Record<string, unknown> =>
	(fixture.prices.d as Array<Record<string, unknown>>)[0]!

interface TransportHarness {
	transport: Transport
	requests: TransportRequest[]
}

const transportOf = (
	fixture: CdFixture = cloneFixture(),
	override?: (request: TransportRequest) => TransportResponse | null,
): TransportHarness => {
	const requests: TransportRequest[] = []
	let stationSearch = 0
	const transport: Transport = vi.fn(async request => {
		requests.push(request)
		const replaced = override?.(request)
		if (replaced) return replaced
		const path = request.url.slice(request.url.lastIndexOf('/') + 1)
		if (path === 'SearchGlobalListItemInfoExt') {
			const response = stationSearch === 0 ? fixture.originSearch : fixture.destinationSearch
			stationSearch += 1
			return { status: 200, body: JSON.stringify(response) }
		}
		if (path === 'CreateSession') return { status: 200, body: JSON.stringify(fixture.session) }
		if (path === 'SearchConnectionInfo1') return { status: 200, body: JSON.stringify(fixture.search) }
		if (path === 'GetConnectionsPrice') return { status: 200, body: JSON.stringify(fixture.prices) }
		return { status: 404, body: '' }
	})
	return { transport, requests }
}

const resolveRoute: CdSellerRouteResolver = request =>
	request.origin.identifiers.includes('db:8011160') && request.destination.identifiers.includes('cd:5457076')
		? ROUTE
		: null

const exactLink = (
	context: CdExactBookingContext,
	token = '01'.repeat(32),
): Awaited<ReturnType<CdExactBookingResolver>> => {
	const link = createAutomatedSellerBookingLink(
		'cd', context.request, context.fare.fareId, context.fare.fareName, token,
	)
	return link ? { ...link, precision: 'fare', automation: 'same-origin-webview' } : null
}

const exactBooking: CdExactBookingResolver = vi.fn(async context => exactLink(context))

const fareEvidence: CdFareEvidenceResolver = vi.fn(async () => FARE)

const providerOf = (
	fixture = cloneFixture(),
	options: {
		transportOverride?: (request: TransportRequest) => TransportResponse | null
		resolveFareEvidence?: CdFareEvidenceResolver
		resolveExactBooking?: CdExactBookingResolver
		resolveRoute?: CdSellerRouteResolver
	} = {},
) => {
	const harness = transportOf(fixture, options.transportOverride)
	return {
		...harness,
		provider: createCdSellerProvider({
			transport: harness.transport,
			resolveRoute: options.resolveRoute ?? resolveRoute,
			resolveFareEvidence: options.resolveFareEvidence ?? fareEvidence,
			resolveExactBooking: options.resolveExactBooking ?? exactBooking,
		}),
	}
}

describe('\u010cD seller quote', () => {
	it('never enables independent-search endpoint trust for a selected journey', async () => {
		const { provider, requests } = providerOf(cloneFixture(), {
			resolveRoute: () => ({ ...ROUTE, trustReturnedStations: true }),
		})
		expect(provider.blocks(REQUEST)?.code).toBe('route')
		expect(await provider.quotes(REQUEST)).toEqual({ kind: 'success', quotes: [] })
		expect(requests).toHaveLength(0)
	})

	it('confirms Czech station spelling and keys locally for exact split checkout', async () => {
		const fixture = cloneFixture()
		const breclav = { identifiers: ['db:5400202', 'eva:5400202'], displayName: 'Breclav' }
		const request: SellerQuoteRequest = {
			...REQUEST, destination: breclav,
			itinerary: { legs: [{ ...ITINERARY.legs[0]!, destination: breclav }] },
		}
		fixture.destinationSearch.d = [{ oItem: { iListID: 100003, sName: 'B\u0159eclav' } }]
		Object.assign(legOf(fixture), { iStationKey2: 5433425, sStationName2: 'B\u0159eclav' })
		const seenFare = vi.fn<CdFareEvidenceResolver>(async context => {
			expect(context.route.destination.stationKeys).toEqual([5433425])
			expect(context.route.destination.stationNames).toContain('B\u0159eclav')
			expect(context.request.destination.identifiers).toContain('cd:5400202')
			return FARE
		})
		const { provider } = providerOf(fixture, { resolveRoute: resolveMeasuredCdRoute, resolveFareEvidence: seenFare })
		const result = await provider.quotes(request)
		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(1)
		expect(sellerQuoteMatchesRequest(result.quotes[0]!, request)).toBe(true)
		expect(request.destination.identifiers).not.toContain('cd:5400202')
		expect(seenFare).toHaveBeenCalledOnce()
	})

	it('does not borrow the later Czech onward train price for a selected earlier train', async () => {
		const fixture = cloneFixture()
		Object.assign(legOf(fixture), { sNum1: '257' })
		const seenFare = vi.fn<CdFareEvidenceResolver>(async () => FARE)
		const { provider, requests } = providerOf(fixture, { resolveFareEvidence: seenFare })
		expect(await provider.quotes(REQUEST)).toEqual({ kind: 'success', quotes: [] })
		expect(seenFare).not.toHaveBeenCalled()
		expect(requests.some(request => request.url.endsWith('/GetConnectionsPrice'))).toBe(false)
	})

	it('keeps the measured 420 CZK party total and exact epoch itinerary', async () => {
		const seenFare = vi.fn<CdFareEvidenceResolver>(async () => FARE)
		const seenBooking = vi.fn<CdExactBookingResolver>(async context => exactLink(context, '02'.repeat(32)))
		const { provider, requests } = providerOf(cloneFixture(), {
			resolveFareEvidence: seenFare,
			resolveExactBooking: seenBooking,
		})

		const result = await provider.quotes(REQUEST)

		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(1)
		expect(result.quotes[0]).toMatchObject({
			providerId: 'cd',
			seller: { id: 'cd', name: '\u010cD' },
			total: { amount: 420, currency: 'CZK' },
			booking: { precision: 'fare' },
			operators: FARE.operators,
		})
		expect(result.quotes[0]?.itinerary.legs[0]).toMatchObject({
			departure: '2026-10-15T17:28:00.000Z',
			arrival: '2026-10-15T21:31:00.000Z',
			trainCategory: 'rj',
			trainNumber: '179',
		})
		expect(seenFare).toHaveBeenCalledWith(expect.objectContaining({
			sessionId: 'fixture-session',
			handle: 95535774,
			connectionId: 174113259,
			priceHellers: 42000,
			connectionFlags: 1,
			priceFlags: 1,
			rawConnection: expect.objectContaining({ iID: 174113259 }),
			rawPrice: expect.objectContaining({ iPrice: 42000 }),
		}))
		expect(seenBooking).toHaveBeenCalledWith(expect.objectContaining({
			sessionId: 'fixture-session',
			handle: 95535774,
			connectionId: 174113259,
			fare: FARE,
		}))
		expect(requests.map(request => request.url.slice(request.url.lastIndexOf('/') + 1))).toEqual([
			'SearchGlobalListItemInfoExt',
			'SearchGlobalListItemInfoExt',
			'CreateSession',
			'SearchConnectionInfo1',
			'GetConnectionsPrice',
		])
		const searchBody = JSON.parse(requests[3]?.body ?? '{}') as {
			dtDateTime?: string
			oPriceRequestClass?: { iClass?: number }
			aoPassengers?: Array<{ oPassenger?: { iPassengerId?: number } }>
		}
		expect(searchBody.dtDateTime).toBe('/Date(1792092480000)/')
		expect(searchBody.oPriceRequestClass?.iClass).toBe(2)
		expect(searchBody.aoPassengers?.[0]?.oPassenger?.iPassengerId).toBe(5)
	})

	it('retains a dearer valid quote for the comparison layer', async () => {
		const fixture = cloneFixture()
		priceOf(fixture).iPrice = 999900
		const result = await providerOf(fixture).provider.quotes(REQUEST)
		expect(result).toMatchObject({
			kind: 'success',
			quotes: [{ total: { amount: 9999, currency: 'CZK' } }],
		})
	})

	it('treats the mobile price alone as insufficient fare evidence', async () => {
		const booking = vi.fn<CdExactBookingResolver>(async context => exactLink(context))
		const { provider } = providerOf(cloneFixture(), {
			resolveFareEvidence: vi.fn(async () => null),
			resolveExactBooking: booking,
		})
		const result = await provider.quotes(REQUEST)
		expect(result).toEqual({
			kind: 'failure',
			failure: {
				code: 'incomplete-response',
				retryable: false,
				message: 'Der \u010cD-Preis nennt den genauen Tarif und seine Bedingungen nicht.',
			},
		})
		expect(booking).not.toHaveBeenCalled()
	})

	it('rejects fare evidence with one unknown condition', async () => {
		const result = await providerOf(cloneFixture(), {
			resolveFareEvidence: vi.fn<CdFareEvidenceResolver>(async () => ({
				...FARE,
				terms: { ...FARE.terms, exchange: 'unknown' },
			})),
		}).provider.quotes(REQUEST)
		expect(result).toMatchObject({
			kind: 'failure', failure: { code: 'incomplete-response', retryable: false },
		})
	})

	it.each([
		['no handoff', null],
		['homepage fallback', { href: 'https://www.cd.cz/en/spojeni-a-jizdenka/', precision: 'homepage' as const }],
		['mislabelled homepage fallback', { href: 'https://www.cd.cz/en/spojeni-a-jizdenka/', precision: 'fare' as const }],
		['route-day fallback', { href: 'https://www.cd.cz/en/spojeni-a-jizdenka/', precision: 'route-day' as const }],
	] as const)('rejects %s after a valid price and fare', async (_label, link) => {
		const { provider } = providerOf(cloneFixture(), {
			resolveExactBooking: vi.fn(async () => link as Awaited<ReturnType<CdExactBookingResolver>>),
		})
		expect(await provider.quotes(REQUEST)).toEqual({
			kind: 'failure',
			failure: {
				code: 'unsupported-response',
				retryable: false,
				message: '\u010cD konnte diese Verbindung nicht automatisch zur Buchung \u00f6ffnen.',
			},
		})
	})

	it('rejects a replayable or context-mismatched internal handoff', async () => {
		const { provider: official } = providerOf(cloneFixture(), {
			resolveExactBooking: vi.fn<CdExactBookingResolver>(async () => ({
				href: 'https://www.cd.cz/en/spojeni-a-jizdenka/volba-ceny/exact-session',
				precision: 'fare', automation: 'same-origin-webview',
			})),
		})
		expect(await official.quotes(REQUEST)).toMatchObject({
			kind: 'failure', failure: { code: 'unsupported-response' },
		})

		const { provider: mismatch } = providerOf(cloneFixture(), {
			resolveExactBooking: vi.fn(async context => {
				const link = exactLink(context)
				if (!link) return null
				return { ...link, href: link.href.replace('179', '180') }
			}),
		})
		expect(await mismatch.quotes(REQUEST)).toMatchObject({
			kind: 'failure', failure: { code: 'unsupported-response' },
		})
	})
})

describe('\u010cD exact itinerary guards', () => {
	it('rejects endpoint substitutions before fare or booking automation', async () => {
		const fixture = cloneFixture()
		legOf(fixture).sStationName1 = 'Berlin Ostbahnhof'
		const fare = vi.fn<CdFareEvidenceResolver>(async () => FARE)
		const booking = vi.fn<CdExactBookingResolver>(async context => exactLink(context))
		const result = await providerOf(fixture, {
			resolveFareEvidence: fare,
			resolveExactBooking: booking,
		}).provider.quotes(REQUEST)
		expect(result).toEqual({ kind: 'success', quotes: [] })
		expect(fare).not.toHaveBeenCalled()
		expect(booking).not.toHaveBeenCalled()
	})

	it('does not return a connection moved to another day', async () => {
		const fixture = cloneFixture()
		legOf(fixture).dtDateTime1 = '/Date(1792178880000)/'
		legOf(fixture).dtDateTime2 = '/Date(1792193460000)/'
		expect(await providerOf(fixture).provider.quotes(REQUEST)).toEqual({
			kind: 'success', quotes: [],
		})
	})

	it('rejects every itinerary containing a bus leg', async () => {
		const fixture = cloneFixture()
		legOf(fixture).sType = 'Bus'
		legOf(fixture).oTransportDetail = { iTrCat: 2, iTrSubCat: 0, iType: 2 }
		expect(await providerOf(fixture).provider.quotes(REQUEST)).toEqual({
			kind: 'success', quotes: [],
		})
	})

	it.each([
		['connection id', (fixture: CdFixture) => { delete connectionOf(fixture).iID }],
		['legs', (fixture: CdFixture) => { connectionOf(fixture).aoTrains = [] }],
		['leg time', (fixture: CdFixture) => { delete legOf(fixture).dtDateTime1 }],
	] as const)('classifies a missing %s as an invalid response', async (_label, mutate) => {
		const fixture = cloneFixture()
		mutate(fixture)
		const result = await providerOf(fixture).provider.quotes(REQUEST)
		expect(result).toMatchObject({
			kind: 'failure', failure: { code: 'invalid-response', retryable: false },
		})
	})

	it.each([
		['missing price', (fixture: CdFixture) => { fixture.prices.d = [] }],
		['zero price', (fixture: CdFixture) => { priceOf(fixture).iPrice = 0 }],
	] as const)('rejects a %s instead of producing a partial quote', async (_label, mutate) => {
		const fixture = cloneFixture()
		mutate(fixture)
		const result = await providerOf(fixture).provider.quotes(REQUEST)
		expect(result).toMatchObject({
			kind: 'failure', failure: { code: 'incomplete-response', retryable: false },
		})
	})

	it('parses .NET epochs with an explicit offset as the same instant', async () => {
		const fixture = cloneFixture()
		legOf(fixture).dtDateTime1 = '/Date(1792092480000+0200)/'
		legOf(fixture).dtDateTime2 = '/Date(1792107060000+0200)/'
		const result = await providerOf(fixture).provider.quotes(REQUEST)
		expect(result).toMatchObject({
			kind: 'success',
			quotes: [{ itinerary: { legs: [{
				departure: '2026-10-15T17:28:00.000Z',
				arrival: '2026-10-15T21:31:00.000Z',
			}] } }],
		})
	})
})

describe('\u010cD preflight blockers', () => {
	it.each([
		['travel-class', { travelClass: 'first' as const }],
		['party', { travellers: [
			{ type: 'ERWACHSENER' as const, bahncard: null },
			{ type: 'ERWACHSENER' as const, bahncard: null },
		] }],
		['party', { travellers: [{ type: 'KIND' as const, bahncard: null }] }],
		['bahncard', { travellers: [{ type: 'ERWACHSENER' as const, bahncard: 'BC25_2' as const }] }],
		['deutschland-ticket', { travellers: [{
			type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: true,
		}] }],
		['add-on', { bikeCarriage: true }],
		['day', { isoDay: '15.10.2026' }],
		['day', { isoDay: '2026-10-16' }],
		['itinerary', { itinerary: { legs: [{ ...ITINERARY.legs[0]!, mode: 'walking' as const }] } }],
	] as const)('blocks %s without a network request', async (code, change) => {
		const { provider, requests } = providerOf()
		const request = { ...REQUEST, ...change } as SellerQuoteRequest
		expect(provider.blocks(request)?.code).toBe(code)
		expect(await provider.quotes(request)).toEqual({ kind: 'success', quotes: [] })
		expect(requests).toEqual([])
	})

	it('blocks an unverified route without a network request', async () => {
		const { provider, requests } = providerOf(cloneFixture(), { resolveRoute: () => null })
		expect(provider.blocks(REQUEST)).toMatchObject({ code: 'route' })
		expect(await provider.quotes(REQUEST)).toEqual({ kind: 'success', quotes: [] })
		expect(requests).toEqual([])
	})
})

describe('\u010cD failure classification', () => {
	it.each([
		['session id', (fixture: CdFixture) => { fixture.session.d = {} }],
		['connection handle', (fixture: CdFixture) => { delete asObject(fixture.search.d).iHandle }],
	] as const)('classifies a missing %s as incomplete', async (_label, mutate) => {
		const fixture = cloneFixture()
		mutate(fixture)
		expect(await providerOf(fixture).provider.quotes(REQUEST)).toMatchObject({
			kind: 'failure', failure: { code: 'incomplete-response', retryable: false },
		})
	})

	it.each([
		[429, 'busy', 'rate-limited', true],
		[403, '<title>Verify you are human - Cloudflare</title>', 'challenge', false],
		[403, 'forbidden', 'blocked', false],
		[502, 'bad gateway', 'network', true],
		[418, 'teapot', 'invalid-response', false],
	] as const)('classifies HTTP %i as %s', async (status, body, code, retryable) => {
		const { provider } = providerOf(cloneFixture(), {
			transportOverride: request => request.url.endsWith('/CreateSession') ? { status, body } : null,
		})
		expect(await provider.quotes(REQUEST)).toMatchObject({
			kind: 'failure', failure: { code, retryable },
		})
	})

	it('classifies malformed JSON without retrying the failed operation', async () => {
		let createSessionCalls = 0
		const { provider } = providerOf(cloneFixture(), {
			transportOverride: request => {
				if (!request.url.endsWith('/CreateSession')) return null
				createSessionCalls += 1
				return { status: 200, body: '{' }
			},
		})
		expect(await provider.quotes(REQUEST)).toMatchObject({
			kind: 'failure', failure: { code: 'invalid-response', retryable: false },
		})
		expect(createSessionCalls).toBe(1)
	})

	it('classifies a transport exception without retrying the failed operation', async () => {
		const fixture = cloneFixture()
		const base = transportOf(fixture)
		let createSessionCalls = 0
		const transport: Transport = async request => {
			if (request.url.endsWith('/CreateSession')) {
				createSessionCalls += 1
				throw new Error('offline')
			}
			return base.transport(request)
		}
		const provider = createCdSellerProvider({
			transport,
			resolveRoute,
			resolveFareEvidence: fareEvidence,
			resolveExactBooking: exactBooking,
		})
		expect(await provider.quotes(REQUEST)).toMatchObject({
			kind: 'failure', failure: { code: 'network', retryable: true },
		})
		expect(createSessionCalls).toBe(1)
	})
})
