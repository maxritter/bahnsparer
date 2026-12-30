import { describe, expect, it, vi } from 'vitest'
import {
	automaticTicketSellerEnabled, createSellerQuoteRegistry,
} from '../../src/lib/seller-registry.js'
import type { SellerCheckoutRuntime } from '../../src/lib/seller-checkout-runtime.js'
import type { Transport } from '../../src/lib/types.js'

describe('seller quote registry', () => {
	it('registers only sellers with an automated quote and exact actionable handoff', () => {
		const transport: Transport = vi.fn(async () => ({ status: 500, body: '' }))
		const checkout: SellerCheckoutRuntime = { open: vi.fn(async () => undefined) }
		const registry = createSellerQuoteRegistry(transport, { checkout })

		expect(registry.providers.map(provider => provider.id)).toEqual([])
		expect(registry.aliases('8011102', 'Berlin Gesundbrunnen')).toContain('pkp:8011102')
		expect(registry.checkout).toBe(checkout)
	})

	it('adds only measured useful sellers with an automatic booking resolver', () => {
		const transport: Transport = vi.fn(async () => ({ status: 500, body: '' }))
		const checkout: SellerCheckoutRuntime = { open: vi.fn(async () => undefined) }
		const registry = createSellerQuoteRegistry(transport, {
			checkout,
			pkpBooking: async () => null,
			mavBooking: async () => null,
			europeanSleeperBooking: async () => null,
			snalltagetBooking: async () => null,
			trenitaliaBooking: async () => null,
		})

		expect(registry.providers.map(provider => provider.id)).toEqual([
			'pkp', 'mav', 'european-sleeper', 'snalltaget', 'trenitalia',
		])
		expect(automaticTicketSellerEnabled('cd')).toBe(true)
		expect(automaticTicketSellerEnabled('trenitalia')).toBe(true)
		expect(automaticTicketSellerEnabled('sncf')).toBe(false)
		expect(automaticTicketSellerEnabled('oebb')).toBe(false)
		expect(automaticTicketSellerEnabled('sbb')).toBe(false)
	})

	it('does not expose an internal booking link without the runtime that can open it', () => {
		const transport: Transport = vi.fn(async () => ({ status: 500, body: '' }))
		const registry = createSellerQuoteRegistry(transport, {
			pkpBooking: async () => null,
			mavBooking: async () => null,
		})
		expect(registry.providers).toEqual([])
	})
})
