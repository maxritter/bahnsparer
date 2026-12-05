import { describe, expect, it, vi } from 'vitest'
import { createReservationProviderRegistry } from '../../src/lib/reservation-provider-registry.js'
import type { SellerCheckoutRuntime } from '../../src/lib/seller-checkout-runtime.js'
import type { Transport } from '../../src/lib/types.js'

describe('reservation provider registry', () => {
	it('registers MÁV only when its automatic exact booking resolver is installed', () => {
		const transport: Transport = vi.fn(async () => ({ status: 500, body: '' }))
		const checkout: SellerCheckoutRuntime = { open: vi.fn(async () => undefined) }
		expect(createReservationProviderRegistry(transport, { cdBooking: null }).providers).toEqual([])
		const registry = createReservationProviderRegistry(transport, {
			cdBooking: null,
			checkout,
			mavReservationBooking: async () => null,
		})
		expect(registry.providers.map(provider => provider.id)).toEqual(['mav-reservation'])
		expect(createReservationProviderRegistry(transport, {
			cdBooking: null,
			mavReservationBooking: async () => null,
		}).providers).toEqual([])
	})
})
