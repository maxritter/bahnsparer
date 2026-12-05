import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
	createAutomatedSellerBookingLink,
} from '../../src/lib/seller-checkout-link.js'
import type { SellerItinerary, SellerStationIdentity } from '../../src/lib/seller-match.js'
import {
	isCompleteSellerFareQuote, sellerQuoteMatchesRequest, type SellerQuoteRequest,
} from '../../src/lib/seller-quotes.js'
import {
	createSncfConnectBffSource, createSncfSellerProvider, SNCF_CONNECT_ITINERARIES_ENDPOINT,
	SNCF_CONNECT_PUBLIC_BFF_KEY, sncfTrainCategoriesEquivalent,
	type SncfApiSession, type SncfApiSessionFactory,
	type SncfExactBookingResolver, type SncfNormalizedProposal, type SncfOfferSource,
	type SncfSellerProviderOptions, type SncfStationRecord,
} from '../../src/lib/seller-sncf.js'
import type { TransportRequest, TransportResponse } from '../../src/lib/types.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = JSON.parse(readFileSync(
	join(HERE, '..', 'fixtures', 'seller-sncf-frankfurt-paris.json'),
	'utf8',
)) as Record<string, unknown>

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

const FRANKFURT: SellerStationIdentity = {
	identifiers: ['db:8000105', 'sncf:RESARAIL_STA_8011068'],
	displayName: 'Frankfurt (Main) Hbf',
}
const PARIS: SellerStationIdentity = {
	identifiers: ['db:8700011', 'sncf:RESARAIL_STA_8711300'],
	displayName: 'Paris Est',
}
const KARLSRUHE: SellerStationIdentity = {
	identifiers: ['db:8000191', 'sncf:RESARAIL_STA_8014229'],
	displayName: 'Karlsruhe Hbf',
}

const ITINERARY: SellerItinerary = {
	legs: [{
		mode: 'rail',
		origin: FRANKFURT,
		destination: PARIS,
		departure: '2026-10-13T11:01:00+02:00',
		arrival: '2026-10-13T14:51:00+02:00',
		trainCategory: 'ICE',
		trainNumber: '9590',
	}],
}

const REQUEST: SellerQuoteRequest = {
	origin: FRANKFURT,
	destination: PARIS,
	isoDay: '2026-10-13',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', age: 30, bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: ITINERARY,
}

const STATIONS = new Map<string, SncfStationRecord>([
	['sncf:RESARAIL_STA_8011068', {
		id: 'RESARAIL_STA_8011068',
		searchLabel: 'Frankfurt (Main) Hbf',
		resultLabel: 'Frankfurt Am Main Hbf',
	}],
	['sncf:RESARAIL_STA_8711300', {
		id: 'RESARAIL_STA_8711300',
		searchLabel: "Paris Gare de l'Est",
		resultLabel: 'Paris Est',
	}],
	['sncf:RESARAIL_STA_8014229', {
		id: 'RESARAIL_STA_8014229',
		searchLabel: 'Karlsruhe Hbf',
		resultLabel: 'Karlsruhe Hbf',
	}],
])

const resolveRequestStation: SncfSellerProviderOptions['resolveRequestStation'] = station => {
	for (const identifier of station.identifiers) {
		const found = STATIONS.get(identifier)
		if (found) return found
	}
	return null
}

const resolveReturnedStation: SncfSellerProviderOptions['resolveReturnedStation'] = label => {
	if (label === 'Frankfurt Am Main Hbf') return FRANKFURT
	if (label === 'Paris Est') return PARIS
	if (label === 'Karlsruhe Hbf') return KARLSRUHE
	return null
}

const exactBooking: SncfExactBookingResolver = async context => {
	const link = createAutomatedSellerBookingLink(
		'sncf', context.request, context.fareId, context.linkFareName, 'a'.repeat(64),
	)
	return link ? { ...link, precision: 'fare', automation: 'same-origin-webview' } : null
}

const response = (status: number, body: object | string): TransportResponse => ({
	status,
	body: typeof body === 'string' ? body : JSON.stringify(body),
})

interface Harness {
	provider: ReturnType<typeof createSncfSellerProvider>
	requests: TransportRequest[]
	createSession: ReturnType<typeof vi.fn>
	close: ReturnType<typeof vi.fn>
}

interface HarnessOptions {
	fixture?: Record<string, unknown>
	responses?: TransportResponse[]
	resolveExactBooking?: SncfExactBookingResolver
	now?: () => number
	sessionTtlMs?: number
}

const uuids = (): (() => string) => {
	let sequence = 0
	return () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`
}

const harness = ({
	fixture = FIXTURE,
	responses,
	resolveExactBooking = exactBooking,
	now,
	sessionTtlMs,
}: HarnessOptions = {}): Harness => {
	const requests: TransportRequest[] = []
	const close = vi.fn(async (): Promise<void> => undefined)
	let responseIndex = 0
	const createSession = vi.fn(async (): Promise<SncfApiSession> => ({
		mode: 'fingerprinted-direct',
		request: vi.fn(async request => {
			requests.push(request)
			return responses?.[responseIndex++] ?? response(200, fixture)
		}),
		close,
	}))
	const sessions: SncfApiSessionFactory = { createSession }
	const source = createSncfConnectBffSource({
		sessions,
		randomUuid: uuids(),
		...(now ? { now } : {}),
		...(sessionTtlMs ? { sessionTtlMs } : {}),
	})
	return {
		requests,
		createSession,
		close,
		provider: createSncfSellerProvider({
			source,
			resolveRequestStation,
			resolveReturnedStation,
			resolveExactBooking,
		}),
	}
}

describe('SNCF seller quote', () => {
	it('accepts only the measured DB RHI alias for SNCF ICE categories', () => {
		expect(sncfTrainCategoriesEquivalent('RHI', 'ICE')).toBe(true)
		expect(sncfTrainCategoriesEquivalent('ICE', 'RHI')).toBe(true)
		expect(sncfTrainCategoriesEquivalent('TGV', 'ICE')).toBe(false)
	})

	it('uses the current BFF JSON directly and returns exact complete second-class fares', async () => {
		const { provider, requests, createSession } = harness()
		const result = await provider.quotes(REQUEST)

		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes).toHaveLength(2)
		expect(result.quotes.map(quote => ({ name: quote.fareName, total: quote.total, terms: quote.terms })))
			.toEqual([{
				name: 'STANDARD SECONDE',
				total: { amount: 74, currency: 'EUR' },
				terms: {
					trainBinding: 'bound', validity: { kind: 'itinerary' },
					refund: 'permitted-with-fee', exchange: 'permitted-with-fee',
					seatReservation: 'included', localTransit: 'not-included',
				},
			}, {
				name: 'FLEX SECONDE',
				total: { amount: 154, currency: 'EUR' },
				terms: {
					trainBinding: 'bound', validity: { kind: 'itinerary' },
					refund: 'permitted-free', exchange: 'permitted-free',
					seatReservation: 'included', localTransit: 'not-included',
				},
			}])
		for (const quote of result.quotes) {
			expect(isCompleteSellerFareQuote(quote)).toBe(true)
			expect(sellerQuoteMatchesRequest(quote, REQUEST)).toBe(true)
			expect(quote.booking).toMatchObject({ precision: 'fare' })
			expect(quote.completeness).toEqual({
				partyTotal: 'complete', itinerary: 'complete',
				requiredFees: 'included', requiredAddOns: 'included',
			})
		}
		expect(createSession).toHaveBeenCalledTimes(1)
		expect(requests).toHaveLength(1)
		expect(requests[0]).toMatchObject({
			url: SNCF_CONNECT_ITINERARIES_ENDPOINT,
			method: 'POST',
			headers: {
				'x-bff-key': SNCF_CONNECT_PUBLIC_BFF_KEY,
				'x-client-channel': 'web',
				'x-client-app-id': 'front-web',
			},
		})
		const body = JSON.parse(requests[0]?.body ?? '{}') as Record<string, unknown>
		expect(body).toMatchObject({
			schedule: { outward: { date: '2026-10-13T08:01:00.000Z', arrivalAt: false } },
			mainJourney: {
				origin: { id: 'RESARAIL_STA_8011068', label: 'Frankfurt (Main) Hbf' },
				destination: { id: 'RESARAIL_STA_8711300', label: "Paris Gare de l'Est" },
			},
			passengers: [{ typology: 'ADULT', age: 30, discountCards: [] }],
			pets: [],
			branch: 'SHOP',
		})
		expect(JSON.stringify(requests[0]?.headers)).not.toMatch(/cookie|datadome|telemetry/i)
	})

	it('returns the exact first-class products instead of silently renaming them', async () => {
		const { provider } = harness()
		const request = { ...REQUEST, travelClass: 'first' as const }
		const result = await provider.quotes(request)
		expect(result.kind).toBe('success')
		if (result.kind !== 'success') return
		expect(result.quotes.map(quote => [quote.fareName, quote.total.amount])).toEqual([
			['STANDARD PREMI\u00c8RE', 93],
			['FLEX PREMI\u00c8RE', 270],
		])
		expect(result.quotes.every(quote => quote.quotedFor.travelClass === 'first')).toBe(true)
	})

	it('ignores well-formed transfer proposals beside the requested direct train', async () => {
		const fixture = clone(FIXTURE)
		const proposals = (((fixture.longDistance as Record<string, unknown>).proposals as Record<string, unknown>)
			.proposals as Array<Record<string, unknown>>)
		proposals.unshift({
			id: 'transfer-a, transfer-b',
			travelId: '2026-10-13T10:20_71, 9574',
			globalTimeline: { steps: [
				{ train: { transporter: { description: 'ICE', number: 'n\u00b0 71' } } },
				{ connection: { duration: 'PT20M' } },
				{ train: { transporter: { description: 'TGV INOUI', number: 'n\u00b0 9574' } } },
			] },
		})
		const result = await harness({ fixture }).provider.quotes(REQUEST)
		expect(result.kind).toBe('success')
		if (result.kind === 'success') expect(result.quotes).toHaveLength(2)
	})

	it.each([
		['returned train number', (value: Record<string, unknown>) => {
			const proposal = ((((value.longDistance as Record<string, unknown>).proposals as Record<string, unknown>)
				.proposals as Array<Record<string, unknown>>)[0])
			const steps = ((proposal.globalTimeline as Record<string, unknown>).steps as Array<Record<string, unknown>>)
			const train = steps[1]?.train as Record<string, unknown>
			;(train.transporter as Record<string, unknown>).number = 'n\u00b0 9589'
		}],
		['returned station', (value: Record<string, unknown>) => {
			const proposal = ((((value.longDistance as Record<string, unknown>).proposals as Record<string, unknown>)
				.proposals as Array<Record<string, unknown>>)[0])
			;(proposal.departure as Record<string, unknown>).originStationLabel = 'Frankfurt Flughafen'
		}],
		['traveller total', (value: Record<string, unknown>) => {
			const proposal = ((((value.longDistance as Record<string, unknown>).proposals as Record<string, unknown>)
				.proposals as Array<Record<string, unknown>>)[0])
			const offers = ((proposal.secondComfortClassOffers as Record<string, unknown>)
				.offers as Array<Record<string, unknown>>)
			const traveller = (offers[0]?.travelersFares as Array<Record<string, unknown>>)[0]
			if (traveller) traveller.priceLabel = '73\u00a0\u20ac'
		}],
		['fare conditions', (value: Record<string, unknown>) => {
			const proposal = ((((value.longDistance as Record<string, unknown>).proposals as Record<string, unknown>)
				.proposals as Array<Record<string, unknown>>)[0])
			const offers = ((proposal.secondComfortClassOffers as Record<string, unknown>)
				.offers as Array<Record<string, unknown>>)
			const traveller = (offers[0]?.travelersFares as Array<Record<string, unknown>>)[0]
			const segment = (traveller?.segmentFares as Array<Record<string, unknown>>)[0]
			if (segment) segment.fareSemanticConditions = 'See conditions at checkout.'
		}],
		['included placement', (value: Record<string, unknown>) => {
			const proposal = ((((value.longDistance as Record<string, unknown>).proposals as Record<string, unknown>)
				.proposals as Array<Record<string, unknown>>)[0])
			const offers = ((proposal.secondComfortClassOffers as Record<string, unknown>)
				.offers as Array<Record<string, unknown>>)
			delete offers[0]?.segmentPlacements
		}],
	])('fails closed when %s evidence changes', async (_label, mutate) => {
		const fixture = clone(FIXTURE)
		mutate(fixture)
		const result = await harness({ fixture }).provider.quotes(REQUEST)
		expect(result.kind).toBe('failure')
		if (result.kind === 'failure') expect(result.failure.code).toBe('incomplete-response')
	})

	it('does not accept a route or time lookalike as the selected itinerary', async () => {
		const { provider } = harness()
		const request = {
			...REQUEST,
			itinerary: { legs: [{ ...ITINERARY.legs[0]!, trainNumber: '9589' }] },
		}
		const result = await provider.quotes(request)
		expect(result).toEqual({ kind: 'success', quotes: [] })
	})

	it('requires an automatic fare-bound checkout before exposing a quote', async () => {
		const result = await harness({ resolveExactBooking: async () => null }).provider.quotes(REQUEST)
		expect(result).toEqual({
			kind: 'failure',
			failure: { code: 'unsupported-response', retryable: false, message: null },
		})
	})

	it('rebootstraps once after a DataDome challenge and reuses the healthy session', async () => {
		const { provider, createSession, close } = harness({
			responses: [response(403, '<html>DataDome captcha</html>'), response(200, FIXTURE), response(200, FIXTURE)],
		})
		const first = await provider.quotes(REQUEST)
		const second = await provider.quotes(REQUEST)
		expect(first.kind).toBe('success')
		expect(second.kind).toBe('success')
		expect(createSession).toHaveBeenCalledTimes(2)
		expect(close).toHaveBeenCalledTimes(1)
	})

	it('classifies a repeated challenge and rate limiting without turning them into no-fare results', async () => {
		const challenged = await harness({
			responses: [
				response(403, '<html>DataDome captcha</html>'),
				response(403, '<html>DataDome captcha</html>'),
			],
		}).provider.quotes(REQUEST)
		expect(challenged).toEqual({
			kind: 'failure', failure: { code: 'challenge', retryable: true, message: null },
		})
		const limited = await harness({ responses: [response(429, '')] }).provider.quotes(REQUEST)
		expect(limited).toEqual({
			kind: 'failure', failure: { code: 'rate-limited', retryable: true, message: null },
		})
	})

	it('expires a reusable direct session at the configured bound', async () => {
		let now = 10_000
		const { provider, createSession, close } = harness({ now: () => now, sessionTtlMs: 1_000 })
		await provider.quotes(REQUEST)
		now = 10_999
		await provider.quotes(REQUEST)
		expect(createSession).toHaveBeenCalledTimes(1)
		now = 11_001
		await provider.quotes(REQUEST)
		expect(createSession).toHaveBeenCalledTimes(2)
		expect(close).toHaveBeenCalledTimes(1)
	})

	it('accepts a normalized credentialed partner or OSDM source without changing provider matching', async () => {
		const standard: SncfNormalizedProposal = {
			proposalId: 'partner-proposal',
			travelId: 'partner-travel',
			partyCount: 1,
			bookable: true,
			legs: [{
				originLabel: 'Frankfurt Am Main Hbf', destinationLabel: 'Paris Est',
				departureDay: '2026-10-13', departureTime: '11:01',
				arrivalDay: '2026-10-13', arrivalTime: '14:51',
				trainCategory: 'ICE', trainNumber: '9590',
			}],
			fares: [{
				offerId: 'partner-offer', fareName: 'STANDARD SECONDE', amountEur: 72,
				travelClass: 'second', uiFlexibility: 'conditional',
				terms: {
					trainBinding: 'bound', validity: { kind: 'itinerary' },
					refund: 'permitted-with-fee', exchange: 'permitted-with-fee',
					seatReservation: 'included', localTransit: 'not-included',
				},
			}],
			availability: { first: 'none', second: 'complete' },
		}
		const source: SncfOfferSource = {
			kind: 'partner-osdm',
			search: vi.fn(async () => ({
				kind: 'success' as const,
				proposals: [standard],
				evidence: { kind: 'partner-osdm' as const, reference: 'official-offer-collection' },
			})),
		}
		const provider = createSncfSellerProvider({
			source, resolveRequestStation, resolveReturnedStation, resolveExactBooking: exactBooking,
		})
		const result = await provider.quotes(REQUEST)
		expect(result.kind).toBe('success')
		if (result.kind === 'success') expect(result.quotes[0]?.total.amount).toBe(72)
	})

	it.each([
		['transfers', { ...REQUEST, itinerary: { legs: [
			{ ...ITINERARY.legs[0]!, destination: KARLSRUHE, arrival: '2026-10-13T12:00:00+02:00' },
			{
				...ITINERARY.legs[0]!, origin: KARLSRUHE,
				departure: '2026-10-13T12:15:00+02:00', trainCategory: 'TGV', trainNumber: '9574',
			},
		] } }],
		['senior age', { ...REQUEST, travellers: [{ ...REQUEST.travellers[0]!, age: 60 }] }],
		['bike', { ...REQUEST, bikeCarriage: true }],
		['overnight', {
			...REQUEST, itinerary: { legs: [{
				...ITINERARY.legs[0]!, arrival: '2026-10-14T02:00:00+02:00',
			}] },
		}],
	])('blocks unsupported %s before networking', (_label, request) => {
		const { provider, requests } = harness()
		expect(provider.blocks(request)).not.toBeNull()
		expect(requests).toHaveLength(0)
	})
})
