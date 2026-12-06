import { describe, expect, it, vi, type Mock } from 'vitest'
import { createSncfOperator, type SncfOperatorOptions } from '../../src/lib/operator-sncf.js'
import { createAutomatedSellerBookingLink } from '../../src/lib/seller-checkout-link.js'
import type {
	SncfConnectItineraryRequest, SncfExactBookingResolver, SncfNormalizedFare, SncfNormalizedProposal, SncfOfferSource,
} from '../../src/lib/seller-sncf.js'
import { defaultFareOptions } from '../../src/lib/types.js'
import type { Leg, Station } from '../../src/lib/types.js'
import { makeLeg } from '../support/factories.js'

const FRANKFURT: Station = {
	id: '8000105', extId: '8000105', name: 'Frankfurt (Main) Hbf',
}
const PARIS: Station = {
	id: '8700011', extId: '8700011', name: 'Paris Est',
}
const BERLIN: Station = {
	id: '8011160', extId: '8011160', name: 'Berlin Hbf',
}
const KARLSRUHE: Station = {
	id: '8000191', extId: '8000191', name: 'Karlsruhe Hbf',
}

const terms: SncfNormalizedFare['terms'] = {
	trainBinding: 'bound',
	validity: { kind: 'itinerary' },
	refund: 'permitted-with-fee',
	exchange: 'permitted-with-fee',
	seatReservation: 'included',
	localTransit: 'not-included',
}

const proposal = ({
	category = 'ICE', travelClass = 'second', bookable = true,
}: {
	category?: string
	travelClass?: 'first' | 'second'
	bookable?: boolean
} = {}): SncfNormalizedProposal => ({
	proposalId: `${category}-9590`,
	travelId: '2026-10-13T11:01_9590',
	partyCount: 1,
	bookable,
	legs: [{
		originLabel: 'Frankfurt Am Main Hbf',
		destinationLabel: 'Paris Est',
		departureDay: '2026-10-13',
		departureTime: '11:01',
		arrivalDay: '2026-10-13',
		arrivalTime: '14:51',
		trainCategory: category,
		trainNumber: '9590',
	}],
	fares: [{
		offerId: `${travelClass}-standard`,
		fareName: travelClass === 'first' ? 'STANDARD PREMI\u00c8RE' : 'STANDARD SECONDE',
		amountEur: travelClass === 'first' ? 93 : 74,
		travelClass,
		terms,
		uiFlexibility: 'conditional',
	}],
	availability: {
		first: travelClass === 'first' ? 'complete' : 'none',
		second: travelClass === 'second' ? 'complete' : 'none',
	},
})

const searchRequest: SncfConnectItineraryRequest = {
	schedule: { outward: { date: '2026-10-13T08:01:00.000Z', arrivalAt: false } },
	mainJourney: {
		origin: {
			label: 'Frankfurt (Main) Hbf', id: 'RESARAIL_STA_8011068',
			codes: [], geolocation: false,
		},
		destination: {
			label: 'Paris Est', id: 'RESARAIL_STA_8711300',
			codes: [], geolocation: false,
		},
	},
	passengers: [{
		id: '00000000-0000-4000-8000-000000000001',
		typology: 'ADULT', age: 30, withoutSeatAssignment: false,
		hasDisability: false, hasWheelchair: false, discountCards: [],
	}],
	pets: [],
	itineraryId: '00000000-0000-4000-8000-000000000002',
	forceDisplayResults: false,
	trainExpected: true,
	wishBike: false,
	strictMode: false,
	directJourney: false,
	transporterLabels: [],
	metadataY: {},
	userNavigation: ['IS_NOT_BUSINESS'],
	branch: 'SHOP',
}

const operatorOf = (
	proposals: readonly SncfNormalizedProposal[] = [proposal()],
): {
	operator: ReturnType<typeof createSncfOperator>
	search: Mock<SncfOfferSource['search']>
	resolveExactBooking: SncfOperatorOptions['resolveExactBooking']
} => {
	const search = vi.fn<SncfOfferSource['search']>(async () => ({
		kind: 'success',
		proposals,
		evidence: { kind: 'connect-bff', request: searchRequest },
	}))
	const source: SncfOfferSource = { kind: 'connect-bff', search }
	const resolveExactBooking: SncfOperatorOptions['resolveExactBooking'] = vi.fn<SncfExactBookingResolver>(async context => {
		const link = createAutomatedSellerBookingLink(
			'sncf', context.request, context.fareId, context.linkFareName, '03'.repeat(32),
		)
		return link ? { ...link, precision: 'fare', automation: 'same-origin-webview' } : null
	})
	return {
		operator: createSncfOperator({ source, resolveExactBooking }),
		search,
		resolveExactBooking,
	}
}

const leg = (category: string, operator: string | null): Leg => makeLeg({
	line: `${category} 9590`,
	product: category,
	category,
	number: '9590',
	from: 'Frankfurt (Main) Hbf',
	to: 'Paris Est',
	fromExtId: '8000105',
	toExtId: '8700011',
	departure: '2026-10-13T11:01:00+02:00',
	arrival: '2026-10-13T14:51:00+02:00',
	operator,
})

describe('SNCF Connect independent operator', () => {
	it('discovers an opened day and exposes only complete fares with exact prepared checkout', async () => {
		const { operator, search, resolveExactBooking } = operatorOf()
		const route = operator.serves(FRANKFURT, PARIS)
		expect(route).not.toBeNull()
		expect(search).not.toHaveBeenCalled()
		expect(operator.role).toBe('journey-seller')
		expect(operator.surfaces).toEqual({ dayList: true, calendar: true, background: true })

		const trips = await operator.day(route!, '2026-10-13', defaultFareOptions())

		expect(trips).toHaveLength(1)
		expect(trips[0]).toMatchObject({
			providerId: 'sncf',
			operator: 'DB Fernverkehr',
			departure: '2026-10-13T11:01:00+02:00',
			arrival: '2026-10-13T14:51:00+02:00',
			durationMs: 13_800_000,
			price: 74,
			changes: 0,
			departureStation: 'Frankfurt (Main) Hbf',
			arrivalStation: 'Paris Est',
			className: 'STANDARD SECONDE',
			booking: { precision: 'fare' },
			itinerary: { legs: [expect.objectContaining({
				trainCategory: 'ICE', trainNumber: '9590',
			})] },
		})
		expect(operator.bookingLink(route!, '2026-10-13', defaultFareOptions(), trips[0]))
			.toEqual(trips[0]?.booking)
		expect(operator.bookingLink(route!, '2026-10-13', defaultFareOptions()))
			.toEqual({ href: '', precision: 'fare' })
		expect(search).toHaveBeenCalledTimes(1)
		expect(search.mock.calls[0]?.[0]).toMatchObject({
			request: {
				isoDay: '2026-10-13',
				travelClass: 'second',
				itinerary: { legs: [{ departure: '2026-10-13T04:00:00+02:00' }] },
			},
			origin: { id: 'RESARAIL_STA_8011068' },
			destination: { id: 'RESARAIL_STA_8711300' },
		})
		expect(resolveExactBooking).toHaveBeenCalledTimes(1)
	})

	it('keeps the selling brand separate from the actual operator', async () => {
		const { operator } = operatorOf([
			proposal({ category: 'ICE' }),
			{ ...proposal({ category: 'TGV INOUI' }), proposalId: 'tgv-9574' },
		])
		const route = operator.serves(FRANKFURT, PARIS)
		const trips = await operator.day(route!, '2026-10-13', defaultFareOptions())

		expect(trips.map(trip => trip.operator)).toEqual(['DB Fernverkehr', 'SNCF Voyageurs'])
		expect(operator.matchesLeg?.(leg('ICE', 'DB Fernverkehr'))).toBe(false)
		expect(operator.matchesLeg?.(leg('RHI', 'DB Fernverkehr'))).toBe(false)
		expect(operator.matchesLeg?.(leg('TGV', 'SNCF Voyageurs'))).toBe(true)
	})

	it('scans exact EUR fares without calling or returning the real checkout resolver', async () => {
		const { operator, resolveExactBooking } = operatorOf()
		const route = operator.serves(FRANKFURT, PARIS)

		const trips = await operator.scanDay!(route!, '2026-10-13', defaultFareOptions())

		expect(operator.surfaces).toEqual({ dayList: true, calendar: true, background: true })
		expect(trips).toHaveLength(1)
		expect(trips[0]).toMatchObject({ price: 74, itinerary: { legs: expect.any(Array) } })
		expect(trips[0]?.booking).toBeUndefined()
		expect(resolveExactBooking).not.toHaveBeenCalled()
	})

	it('returns first-class fares when the opened search requests first class', async () => {
		const { operator } = operatorOf([proposal({ category: 'TGV INOUI', travelClass: 'first' })])
		const route = operator.serves(FRANKFURT, PARIS)
		const trips = await operator.day(route!, '2026-10-13', {
			...defaultFareOptions(), firstClass: true,
		})

		expect(trips).toHaveLength(1)
		expect(trips[0]).toMatchObject({
			operator: 'SNCF Voyageurs', price: 93, className: 'STANDARD PREMI\u00c8RE',
		})
	})

	it.each([
		['unbookable proposal', [proposal({ bookable: false })]],
		['unresolved returned station', [{
			...proposal(), legs: [{ ...proposal().legs[0]!, destinationLabel: 'Paris Lyon' }],
		}]],
	])('fails closed for %s', async (_label, proposals) => {
		const { operator, resolveExactBooking } = operatorOf(proposals)
		const route = operator.serves(FRANKFURT, PARIS)

		await expect(operator.day(route!, '2026-10-13', defaultFareOptions())).resolves.toEqual([])
		expect(resolveExactBooking).not.toHaveBeenCalled()
	})

	it('keeps an incomplete requested class unknown instead of caching it as no train', async () => {
		const invalid = {
			...proposal(), availability: { first: 'none' as const, second: 'invalid' as const },
		}
		const { operator, resolveExactBooking } = operatorOf([invalid])
		const route = operator.serves(FRANKFURT, PARIS)

		await expect(operator.day(route!, '2026-10-13', defaultFareOptions()))
			.rejects.toThrow('incomplete-response')
		expect(resolveExactBooking).not.toHaveBeenCalled()
	})

	it('omits one incomplete proposal while retaining another exact complete fare', async () => {
		const incomplete = {
			...proposal(),
			proposalId: 'invalid-9590',
			availability: { first: 'none' as const, second: 'invalid' as const },
		}
		const complete = {
			...proposal({ category: 'TGV INOUI' }),
			proposalId: 'complete-9574',
			travelId: '2026-10-13T12:00_9574',
			legs: [{
				...proposal({ category: 'TGV INOUI' }).legs[0]!,
				departureTime: '12:00',
				arrivalTime: '15:50',
				trainNumber: '9574',
			}],
		}
		const { operator } = operatorOf([incomplete, complete])
		const route = operator.serves(FRANKFURT, PARIS)

		const trips = await operator.day(route!, '2026-10-13', defaultFareOptions())

		expect(trips).toHaveLength(1)
		expect(trips[0]).toMatchObject({
			itinerary: { legs: [expect.objectContaining({ trainNumber: '9574' })] },
		})
	})

	it('gates unsupported routes and parties without starting a search', () => {
		const { operator, search } = operatorOf()
		expect(operator.serves(BERLIN, PARIS)).toBeNull()
		expect(operator.serves(FRANKFURT, KARLSRUHE)).toBeNull()
		expect(operator.blocks(defaultFareOptions())).toBeNull()
		expect(operator.blocks({
			...defaultFareOptions(),
			travellers: [
				{ type: 'ERWACHSENER', age: 30, bahncard: null },
				{ type: 'ERWACHSENER', age: 31, bahncard: null },
			],
		})).toBe('party')
		expect(operator.blocks({
			...defaultFareOptions(), bikeCarriage: true,
		})).toBe('party')
		expect(operator.blocks({
			...defaultFareOptions(), firstClass: true,
		})).toBeNull()
		expect(search).not.toHaveBeenCalled()
	})
})
