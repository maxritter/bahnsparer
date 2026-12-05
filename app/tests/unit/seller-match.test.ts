import { describe, expect, it } from 'vitest'
import {
	sellerItinerariesMatch, sellerStationsMatch, type SellerItinerary,
	type SellerItineraryLeg, type SellerStationIdentity,
} from '../../src/lib/seller-match.js'

const station = (
	identifier: string,
	displayName = identifier,
	aliases: readonly string[] = [],
): SellerStationIdentity => ({
	identifiers: [identifier, ...aliases],
	displayName,
})

const BERLIN = station('db:8011160', 'Berlin Hbf', ['uic:80891160'])
const HANNOVER = station('db:8000152', 'Hannover Hbf', ['uic:80800152'])
const KOELN = station('db:8000207', 'Koeln Hbf', ['uic:80800207'])

const leg = (over: Partial<SellerItineraryLeg> = {}): SellerItineraryLeg => ({
	mode: 'rail',
	origin: BERLIN,
	destination: KOELN,
	departure: '2026-09-10T08:00:00+02:00',
	arrival: '2026-09-10T12:00:00+02:00',
	trainCategory: 'ICE',
	trainNumber: '1050',
	...over,
})

const itinerary = (...legs: SellerItineraryLeg[]): SellerItinerary => ({ legs })

describe('sellerStationsMatch', () => {
	it('matches provider ids through an explicitly supplied canonical alias', () => {
		const db = station('db:8011160', 'Berlin Hbf', ['uic:80891160'])
		const foreignSeller = station('oebb:BERLIN', 'Berlin Hbf', ['uic:80891160'])
		expect(sellerStationsMatch(db, foreignSeller)).toBe(true)
	})

	it('does not infer identity from uncertain display names', () => {
		const one = station('seller-a:berlin', 'Berlin Hbf')
		const other = station('seller-b:berlin', 'Berlin Hbf')
		expect(sellerStationsMatch(one, other)).toBe(false)
	})

	it('fails closed when either station has no stable identity', () => {
		expect(sellerStationsMatch({ identifiers: [], displayName: 'Berlin Hbf' }, BERLIN)).toBe(false)
		expect(sellerStationsMatch(null, BERLIN)).toBe(false)
	})
})

describe('sellerItinerariesMatch', () => {
	it('matches all rail legs and treats timezone offsets as UTC instants', () => {
		const db = itinerary(leg())
		const seller = itinerary(leg({
			departure: '2026-09-10T06:00:00Z',
			arrival: '2026-09-10T10:00:00Z',
			trainCategory: ' ice ',
		}))
		expect(sellerItinerariesMatch(db, seller)).toBe(true)
	})

	it('ignores walking legs without changing the order of rail legs', () => {
		const first = leg({ destination: HANNOVER, arrival: '2026-09-10T09:30:00+02:00' })
		const second = leg({
			origin: HANNOVER,
			departure: '2026-09-10T09:45:00+02:00',
			trainCategory: 'IC',
			trainNumber: '2040',
		})
		const walking = leg({
			mode: 'walking',
			origin: null,
			destination: null,
			departure: null,
			arrival: null,
			trainCategory: null,
			trainNumber: null,
		})
		expect(sellerItinerariesMatch(itinerary(first, second), itinerary(first, walking, second))).toBe(true)
	})

	it('rejects equal outer times when a middle leg is different', () => {
		const reference = itinerary(
			leg({ destination: HANNOVER, arrival: '2026-09-10T09:30:00+02:00' }),
			leg({
				origin: HANNOVER,
				departure: '2026-09-10T09:45:00+02:00',
				trainCategory: 'IC',
				trainNumber: '2040',
			}),
		)
		const otherMiddle = station('db:8002549', 'Kassel-Wilhelmshoehe')
		const candidate = itinerary(
			leg({ destination: otherMiddle, arrival: '2026-09-10T09:30:00+02:00' }),
			leg({
				origin: otherMiddle,
				departure: '2026-09-10T09:45:00+02:00',
				trainCategory: 'ICE',
				trainNumber: '650',
			}),
		)
		expect(reference.legs[0].departure).toBe(candidate.legs[0].departure)
		expect(reference.legs[1].arrival).toBe(candidate.legs[1].arrival)
		expect(sellerItinerariesMatch(reference, candidate)).toBe(false)
	})

	it('rejects changed leg order and changed leg count', () => {
		const first = leg({ destination: HANNOVER, arrival: '2026-09-10T09:30:00+02:00' })
		const second = leg({
			origin: HANNOVER,
			departure: '2026-09-10T09:45:00+02:00',
			trainCategory: 'IC',
			trainNumber: '2040',
		})
		expect(sellerItinerariesMatch(itinerary(first, second), itinerary(second, first))).toBe(false)
		expect(sellerItinerariesMatch(itinerary(first, second), itinerary(first))).toBe(false)
	})

	it.each([
		['origin identity', { origin: { identifiers: [], displayName: 'Berlin Hbf' } }],
		['destination identity', { destination: null }],
		['departure', { departure: null }],
		['timezone', { departure: '2026-09-10T08:00:00' }],
		['arrival', { arrival: '' }],
		['category', { trainCategory: null }],
		['number', { trainNumber: ' ' }],
	] satisfies Array<[string, Partial<SellerItineraryLeg>]>)('fails closed for missing %s', (_label, missing) => {
		expect(sellerItinerariesMatch(itinerary(leg()), itinerary(leg(missing)))).toBe(false)
	})

	it('rejects an itinerary with no rail leg', () => {
		const walking = leg({ mode: 'walking' })
		expect(sellerItinerariesMatch(itinerary(walking), itinerary(walking))).toBe(false)
	})
})
