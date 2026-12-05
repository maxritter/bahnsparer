import { describe, expect, it } from 'vitest'
import {
	createSbbAutomatedBookingResolver, createSbbCheckoutHandoffStore, createSbbSellerCheckoutFlow,
} from '../../src/lib/seller-sbb-checkout.js'
import { parseAutomatedSellerCheckoutLink } from '../../src/lib/seller-checkout-link.js'
import type { SbbExactBookingContext } from '../../src/lib/seller-sbb.js'

const context = (): SbbExactBookingContext => ({
	request: {
		origin: { identifiers: ['sbb:8011068'] }, destination: { identifiers: ['sbb:8301700'] },
		isoDay: '2026-10-13', travelClass: 'second',
		travellers: [{ type: 'ERWACHSENER', age: 30, bahncard: null }], bikeCarriage: false,
		itinerary: { legs: [{
			mode: 'rail', origin: { identifiers: ['sbb:8011068'] },
			destination: { identifiers: ['sbb:8301700'] },
			departure: '2026-10-13T08:00:00+02:00', arrival: '2026-10-13T15:00:00+02:00',
			trainCategory: 'EC', trainNumber: '151',
		}] },
	},
	tripId: 'trip-verified-123456789', offerId: 'offer-full-flex-123',
	fareName: 'International Standard', flexibility: 'FULL_FLEX',
	total: { amount: 89.4, currency: 'CHF' },
})

describe('SBB exact checkout', () => {
	it('selects the exact offer and stops before preorder', async () => {
		const store = createSbbCheckoutHandoffStore({
			randomBytes: () => new Uint8Array(32).fill(4),
		})
		const booking = await createSbbAutomatedBookingResolver(store)(context())
		const state = parseAutomatedSellerCheckoutLink(booking?.href ?? '')
		expect(state).toMatchObject({ providerId: 'sbb', fareId: 'offer-full-flex-123' })
		const flow = createSbbSellerCheckoutFlow(store)
		const entry = flow.entryUrl(state!)
		expect(entry).toContain('tripId=trip-verified-123456789')
		const script = flow.scriptFor(entry, state!) ?? ''
		expect(script).toContain('summary-buy-outward-trip-button')
		expect(script).toContain("value.offerId===expected.offerId")
		expect(script).not.toContain('/ip/preorders')
		expect(script).not.toContain('preorderAndAddOffer')
	})

	it('fails closed after expiry', async () => {
		let now = 1_000
		const store = createSbbCheckoutHandoffStore({
			now: () => now, ttlMs: 1_000, randomBytes: () => new Uint8Array(32).fill(5),
		})
		const booking = await createSbbAutomatedBookingResolver(store)(context())
		const state = parseAutomatedSellerCheckoutLink(booking?.href ?? '')!
		now = 2_001
		const flow = createSbbSellerCheckoutFlow(store)
		expect(flow.scriptFor('https://shop.sbb.ch/offers/en/alw/ip-offers/outward', state))
			.toContain('abgelaufen')
	})
})
