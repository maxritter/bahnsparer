import { describe, expect, it } from 'vitest'
import { operatorTripConnection } from '../../src/lib/operator-trip-connection.js'
import type { OperatorTrip } from '../../src/lib/operators.js'

const trip = (over: Partial<OperatorTrip> = {}): OperatorTrip => ({
	id: 'mav-trip', providerId: 'mav', operator: 'M\u00c1V + Partner',
	departure: '2026-09-18T07:09:00+02:00', arrival: '2026-09-18T14:35:00+02:00',
	durationMs: 7 * 3600_000 + 26 * 60_000, price: 51, changes: 1,
	departureStation: 'M\u00fcnchen Hbf', arrivalStation: 'Budapest-Keleti',
	departureStopId: '008020347', arrivalStopId: '005510017',
	...over,
})

describe('operator trip tracking shape', () => {
	it('keeps every exact provider leg for the existing live companion', () => {
		const connection = operatorTripConnection(trip({ itinerary: { legs: [{
			mode: 'rail',
			origin: { identifiers: ['eva:8000261'], displayName: 'M\u00fcnchen Hbf' },
			destination: { identifiers: ['eva:8103000'], displayName: 'Wien Hbf' },
			departure: '2026-09-18T07:09:00+02:00', arrival: '2026-09-18T11:32:00+02:00',
			trainCategory: 'RJX', trainNumber: '63',
		}, {
			mode: 'rail',
			origin: { identifiers: ['eva:8103000'], displayName: 'Wien Hbf' },
			destination: { identifiers: ['eva:5500003'], displayName: 'Budapest-Keleti' },
			departure: '2026-09-18T11:40:00+02:00', arrival: '2026-09-18T14:35:00+02:00',
			trainCategory: 'EC', trainNumber: '145',
		}] } }))

		expect(connection?.legs.map(leg => [leg.line, leg.fromExtId, leg.toExtId])).toEqual([
			['RJX 63', '8000261', '8103000'],
			['EC 145', '8103000', '5500003'],
		])
		expect(connection?.changes).toBe(1)
		expect(connection?.price).toBe(51)
	})

	it('does not turn an ECB approximation into the paid fare', () => {
		const connection = operatorTripConnection(trip({
			changes: 0,
			price: 45.03,
			originalPrice: { amount: 499, currency: 'SEK' },
			priceApproximation: {
				source: 'ECB', observedOn: '2026-08-24', unitsPerEuro: 11.08,
				cardOrIssuerFxFeesExcluded: true,
			},
		}))
		expect(connection?.price).toBeNull()
	})

	it('refuses a multi-leg provider trip without physical leg identity', () => {
		expect(operatorTripConnection(trip())).toBeNull()
	})
})
