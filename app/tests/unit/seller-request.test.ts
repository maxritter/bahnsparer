import { describe, expect, it } from 'vitest'
import { sellerQuoteRequestForConnection } from '../../src/lib/seller-request.js'
import { defaultFareOptions, type Connection, type Leg, type Station } from '../../src/lib/types.js'

const BERLIN: Station = { id: 'berlin', extId: '8011160', name: 'Berlin Hbf' }
const PRAGUE: Station = { id: 'prague', extId: '5400014', name: 'Praha hl.n.' }

const leg = (over: Partial<Leg> = {}): Leg => ({
	line: 'EC 171', product: 'EC_IC', category: 'EC', number: '171',
	from: 'Berlin Hbf', to: 'Praha hl.n.', fromExtId: '8011160', toExtId: '5400014',
	departure: '2026-10-13T07:15:00+02:00', arrival: '2026-10-13T11:23:00+02:00',
	fromPlatform: null, toPlatform: null, fromPlatformActual: null, toPlatformActual: null,
	departureRealtime: null, arrivalRealtime: null, samePlatformAfter: false,
	direction: null, amenities: [], occupancy: null,
	...over,
})

const connection = (over: Partial<Connection> = {}): Connection => ({
	departure: '2026-10-13T07:15:00+02:00', arrival: '2026-10-13T11:23:00+02:00',
	durationMs: 4 * 60 * 60_000 + 8 * 60_000, changes: 0, price: 43.99,
	legs: [leg()], stopovers: [], occupancy: null, departureRealtime: null, arrivalRealtime: null,
	disruption: null, notices: [], hasPartialPrice: false, cancelled: false,
	...over,
})

describe('sellerQuoteRequestForConnection', () => {
	it('carries the priced class, party, exact legs and explicit seller aliases', () => {
		const options = defaultFareOptions()
		const request = sellerQuoteRequestForConnection(
			connection({ firstClass: true }), BERLIN, PRAGUE, options,
			(extId, name) => name.startsWith('Praha') ? [`cd:${extId}`] : [`pkp:${extId}`],
		)
		expect(request).toMatchObject({
			isoDay: '2026-10-13',
			travelClass: 'first',
			travellers: options.travellers,
			itinerary: {
				legs: [{
					mode: 'rail', trainCategory: 'EC', trainNumber: '171',
					origin: { identifiers: ['eva:8011160', 'db:8011160', 'pkp:8011160'] },
					destination: { identifiers: ['eva:5400014', 'db:5400014', 'cd:5400014'] },
				}],
			},
		})
	})

	it('carries the international code DB gave each stop into the seller identity', () => {
		// This is what MAV, SBB, SNCF and Trenitalia key on. Without it a shop
		// that could sell the same journey has no station to ask about.
		const request = sellerQuoteRequestForConnection(connection({
			legs: [leg({ fromUic: '008065969', toUic: '005457076' })],
		}), { ...BERLIN, uic: '008065969' }, { ...PRAGUE, uic: '005457076' }, defaultFareOptions())

		expect(request?.origin.identifiers).toContain('uic:008065969')
		expect(request?.destination.identifiers).toContain('uic:005457076')
		expect(request?.itinerary.legs[0]?.origin?.identifiers).toContain('uic:008065969')
		expect(request?.itinerary.legs[0]?.destination?.identifiers).toContain('uic:005457076')
	})

	it('leaves the international code out when DB sent none for that stop', () => {
		const request = sellerQuoteRequestForConnection(connection({
			legs: [leg({ fromUic: null, toUic: null })],
		}), BERLIN, PRAGUE, defaultFareOptions())
		expect(request?.itinerary.legs[0]?.origin?.identifiers)
			.toEqual(['eva:8011160', 'db:8011160'])
	})

	it('uses a comparison connection\'s own endpoints instead of the original search pair', () => {
		const other = { id: 'vienna', extId: '8103000', name: 'Wien Hbf' }
		const request = sellerQuoteRequestForConnection(connection({
			endpoints: { origin: BERLIN, destination: other },
			legs: [leg({ to: 'Wien Hbf', toExtId: '8103000' })],
		}), BERLIN, PRAGUE, defaultFareOptions())
		expect(request?.destination.displayName).toBe('Wien Hbf')
		expect(request?.destination.identifiers).toEqual(['eva:8103000', 'db:8103000'])
	})

	it('makes timezone-free DB wall-clock times explicit without changing their local time', () => {
		const request = sellerQuoteRequestForConnection(connection({
			departure: '2026-10-13T07:15:00',
			arrival: '2026-10-13T11:23:00',
			legs: [leg({
				departure: '2026-10-13T07:15:00', arrival: '2026-10-13T11:23:00',
			})],
		}), BERLIN, PRAGUE, defaultFareOptions())

		expect(request?.itinerary.legs[0]).toMatchObject({
			departure: '2026-10-13T07:15:00+02:00',
			arrival: '2026-10-13T11:23:00+02:00',
		})
		expect(request?.isoDay).toBe('2026-10-13')
	})

	it('retains walking legs but requires every rail identity and train number', () => {
		const walk = leg({
			line: 'Fussweg', product: 'WALK', category: null, number: null,
			fromExtId: null, toExtId: null,
		})
		expect(sellerQuoteRequestForConnection(connection({
			legs: [leg(), walk],
		}), BERLIN, PRAGUE, defaultFareOptions())?.itinerary.legs[1]).toEqual({
			mode: 'walking', origin: null, destination: null, departure: null, arrival: null,
			trainCategory: null, trainNumber: null,
		})
		expect(sellerQuoteRequestForConnection(connection({
			legs: [leg({ number: null })],
		}), BERLIN, PRAGUE, defaultFareOptions())).toBeNull()
	})

	it('fails closed for cancellations, missing station ids and walking-only itineraries', () => {
		expect(sellerQuoteRequestForConnection(connection({ cancelled: true }), BERLIN, PRAGUE, defaultFareOptions()))
			.toBeNull()
		expect(sellerQuoteRequestForConnection(connection({
			legs: [leg({ fromExtId: null })],
		}), BERLIN, PRAGUE, defaultFareOptions())).toBeNull()
		expect(sellerQuoteRequestForConnection(connection({
			legs: [leg({ product: 'WALK' })],
		}), BERLIN, PRAGUE, defaultFareOptions())).toBeNull()
	})
})
