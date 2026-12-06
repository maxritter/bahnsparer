import { createContext, runInContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import {
	createSbbAutomatedBookingResolver, createSbbCheckoutHandoffStore, createSbbSellerCheckoutFlow,
} from '../../src/lib/seller-sbb-checkout.js'
import {
	parseAutomatedSellerCheckoutLink, type AutomatedSellerCheckoutState,
} from '../../src/lib/seller-checkout-link.js'
import type { SbbExactBookingContext } from '../../src/lib/seller-sbb.js'

const requireState = (href: string): AutomatedSellerCheckoutState => {
	const state = parseAutomatedSellerCheckoutLink(href)
	if (!state) {
		throw new Error('state missing')
	}
	return state
}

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
		const state = requireState(booking?.href ?? '')
		expect(state).toMatchObject({ providerId: 'sbb', fareId: 'offer-full-flex-123' })
		const flow = createSbbSellerCheckoutFlow(store)
		const entry = flow.entryUrl(state)
		expect(entry).toContain('tripId=trip-verified-123456789')
		const script = flow.scriptFor(entry, state) ?? ''
		expect(() => new Function(script)).not.toThrow()
		expect(script).toContain(String.raw`const text=value=>String(value||'').replace(/\s+/g,' ').trim();`)
		expect(script).toContain('summary-buy-outward-trip-button')
		expect(script).toContain("value.offerId===expected.offerId")
		expect(script).not.toContain('/ip/preorders')
		expect(script).not.toContain('preorderAndAddOffer')
	})

	const emittedScript = async (): Promise<string> => {
		const store = createSbbCheckoutHandoffStore({ randomBytes: () => new Uint8Array(32).fill(6) })
		const booking = await createSbbAutomatedBookingResolver(store)(context())
		const state = requireState(booking?.href ?? '')
		const flow = createSbbSellerCheckoutFlow(store)
		return flow.scriptFor(flow.entryUrl(state), state) ?? ''
	}

	it('collapses whitespace runs in its text helper', async () => {
		const script = await emittedScript()
		const line = script.split('\n').find(item => item.trim().startsWith('const text=value=>'))
		expect(line).toBeDefined()
		const helper = runInContext(`(${line?.trim().slice('const text='.length).replace(/;$/, '')})`, createContext({})) as
			(value: unknown) => string
		const noBreakSpace = String.fromCharCode(0xa0)
		expect(helper(`  Full \n\t flex   Standard ${noBreakSpace} fare\r\n `)).toBe('Full flex Standard fare')
		expect(helper('Sessions  s s')).toBe('Sessions s s')
		expect(helper(null)).toBe('')
	})

	it('reports ready for the exact panel whose price text has irregular whitespace', async () => {
		const script = await emittedScript()
		expect(() => new Function(script)).not.toThrow()
		const posted: { detail: { kind: string } }[] = []
		const panel = {
			value: { offerId: 'offer-full-flex-123', flexibility: 'FULL_FLEX', price: 89.4 },
			textContent: 'Full  flex\n   CHF \t 89.40',
			checked: true,
			getAttribute: () => null,
			querySelector: () => null,
		}
		const page = createContext({
			Date: { now: () => 0 },
			setTimeout: () => 0,
			document: {
				querySelectorAll: () => [panel],
				querySelector: (selector: string) => selector === 'app-offer-summary-total-panel'
					? { textContent: 'Total\n CHF  89.40' }
					: { hidden: false, disabled: false },
			},
			mobileApp: { postMessage: (message: { detail: { kind: string } }) => { posted.push(message) } },
		})
		page.window = page
		runInContext(script, page)
		expect(posted.map(message => message.detail.kind)).toEqual(['bahnsparer-seller-ready'])
	})

	it('fails closed after expiry', async () => {
		let now = 1000
		const store = createSbbCheckoutHandoffStore({
			now: () => now, ttlMs: 1000, randomBytes: () => new Uint8Array(32).fill(5),
		})
		const booking = await createSbbAutomatedBookingResolver(store)(context())
		const state = requireState(booking?.href ?? '')
		now = 2001
		const flow = createSbbSellerCheckoutFlow(store)
		expect(flow.scriptFor('https://shop.sbb.ch/offers/en/alw/ip-offers/outward', state))
			.toContain('abgelaufen')
	})
})
