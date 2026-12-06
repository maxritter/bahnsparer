import { describe, expect, it } from 'vitest'
import {
	createMavReservationBookingResolver, createMavReservationCheckoutFlow,
	createMavReservationCheckoutStore,
} from '../../src/lib/mav-reservation-checkout.js'
import { parseAutomatedSellerCheckoutLink } from '../../src/lib/seller-checkout-link.js'
import type { MavReservationBookingContext } from '../../src/lib/mav-reservation-provider.js'

const context = (): MavReservationBookingContext => ({
	sessionId: '7ced8f41-e278-44d6-a209-7f0626d46f69',
	request: {
		train: {
			line: 'RJX 60', product: 'EC_IC', category: 'RJX', number: '60', from: 'Budapest-Keleti', to: 'Wien Hbf',
			fromExtId: '5500003', toExtId: '8103000', fromUic: null, toUic: null,
			departure: '2026-09-07T07:30:00+02:00', arrival: '2026-09-07T10:20:00+02:00',
			fromPlatform: null, toPlatform: null, fromPlatformActual: null, toPlatformActual: null,
			departureRealtime: null, arrivalRealtime: null, samePlatformAfter: false,
			direction: null, amenities: [], occupancy: null, cancelled: false,
		},
		firstClass: false, seats: 1,
	},
	origin: { code: '005510017', name: 'Budapest-Keleti' },
	destination: { code: '008101003', name: 'Wien Hbf' },
	departure: '2026-09-07T07:30:00+02:00', arrival: '2026-09-07T10:20:00+02:00',
	trainId: 'rjx-60-live', offerIdentity: 'offer', serializedOfferData: 'serialized',
	fareId: 'ULO_2EUR_IK_2026', fareName: 'HELYJEGY / RESERVATION',
	bookingFareName: 'Seat reservation', checkoutHuf: 740, nativeEur: 2,
	rawRoute: { offerIdentity: 'offer' },
})

describe('MAV reservation checkout', () => {
	it('creates a one-use exact-fare link and consumes it in the strict flow', async () => {
		const store = createMavReservationCheckoutStore({
			randomBytes: () => new Uint8Array(32).fill(7),
		})
		const booking = await createMavReservationBookingResolver(store)(context())
		expect(booking).not.toBeNull()
		const state = parseAutomatedSellerCheckoutLink(booking?.url ?? '')
		expect(state).toMatchObject({
			providerId: 'mav-reservation', originId: '005510017', destinationId: '008101003',
			fareId: 'ULO_2EUR_IK_2026', fareName: 'Seat reservation',
		})
		const flow = createMavReservationCheckoutFlow(store)
		expect(flow.entryUrl(state!)).toBe('https://jegy.mav.hu/')
		const entry = flow.scriptFor('https://jegy.mav.hu/', state!) ?? ''
		expect(entry).toContain("isSupplementaryTicketsOnly:true")
		expect(entry).toContain("selectedServices:[62]")
		expect(entry).not.toContain('PlaceTicketsReservation')
		expect(entry).not.toContain('CreateOrder')
		expect(flow.scriptFor('https://jegy.mav.hu/', state!)).toContain('GetOfferRequest')
	})

	it('rejects mismatched and expired quote state', async () => {
		let now = 1_000
		const store = createMavReservationCheckoutStore({
			now: () => now, ttlMs: 1_000, randomBytes: () => new Uint8Array(32).fill(8),
		})
		const booking = await createMavReservationBookingResolver(store)(context())
		const state = parseAutomatedSellerCheckoutLink(booking?.url ?? '')!
		now = 2_001
		const flow = createMavReservationCheckoutFlow(store)
		expect(flow.scriptFor('https://jegy.mav.hu/', state)).toContain('abgelaufen')
	})
})
