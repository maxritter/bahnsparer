import { describe, expect, it, vi } from 'vitest'
import { createProviderCheckoutInfrastructure } from '../../src/lib/provider-checkout.js'
import type { SellerCheckoutBrowserClient } from '../../src/lib/seller-checkout-runtime.js'

const client = (): SellerCheckoutBrowserClient => ({
	openWebView: vi.fn(async () => ({ id: 'webview' })),
	executeScript: vi.fn(async () => undefined),
	show: vi.fn(async () => undefined),
	close: vi.fn(async () => undefined),
	addListener: vi.fn(async () => ({ remove: vi.fn(async () => undefined) })) as
		SellerCheckoutBrowserClient['addListener'],
})

describe('provider checkout infrastructure', () => {
	it('installs only retained exact automated resolvers and only with a checkout browser', () => {
		const absent = createProviderCheckoutInfrastructure(null)
		expect(Object.values(absent).every(value => value === null)).toBe(true)

		const installed = createProviderCheckoutInfrastructure(client())
		expect(Object.keys(installed).sort()).toEqual([
			'cdBooking', 'cdFareEvidence', 'cdReservationBooking',
			'europeanSleeperBooking', 'mavBooking', 'mavReservationBooking',
			'oebbFallbackFares', 'oebbReservationBooking', 'pkpBooking',
			'runtime', 'snalltagetBooking', 'trenitaliaBooking',
		].sort())
		for (const [key, value] of Object.entries(installed)) {
			expect(value, key).not.toBeNull()
		}
	})
})
