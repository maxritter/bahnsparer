import { describe, expect, it } from 'vitest'
import { parseAutomatedSellerCheckoutLink } from '../../src/lib/seller-checkout-link.js'
import {
	createSnalltagetAutomatedBookingResolver, createSnalltagetCheckoutHandoffStore,
	createSnalltagetSellerCheckoutFlow,
} from '../../src/lib/seller-snalltaget-checkout.js'
import type { SnalltagetExactBookingContext } from '../../src/lib/seller-snalltaget.js'
import type { SellerQuoteRequest } from '../../src/lib/seller-quotes.js'

const LEG_ID =
	'0:RDA|10300|STNIGHT|2026-09-18|2026-09-18T21:11|2026-09-19T13:17;800010100;740000001'
const BUNDLE_ID =
	'AD.ND*0:RDA|10300|STNIGHT|2026-09-18|2026-09-18T21:11|2026-09-19T13:17,800010100,740000001*SP_REFUND;0,0@SPRF@'

const request = (): SellerQuoteRequest => ({
	origin: { identifiers: ['snalltaget:800010100'] },
	destination: { identifiers: ['snalltaget:740000001'] },
	isoDay: '2026-09-18', travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', age: 30, bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: { legs: [{
		mode: 'rail', origin: { identifiers: ['snalltaget:800010100'] },
		destination: { identifiers: ['snalltaget:740000001'] },
		departure: '2026-09-18T21:11:00+02:00', arrival: '2026-09-19T13:17:00+02:00',
		trainCategory: 'STNIGHT', trainNumber: '10300',
	}] },
})

const context = (): SnalltagetExactBookingContext => ({
	request: request(),
	searchRequest: {
		origin: 'Berlin', destination: '740000001', departure: '2026-09-18',
		oppositedate: null, passengers: [{ type: 'AD' }], travelWithpet: false,
	},
	routeId: LEG_ID, legId: LEG_ID, trainNumber: '10300',
	departureTime: '2026-09-18T21:11:00', arrivalTime: '2026-09-19T13:17:00',
	originUic: '800010100', destinationUic: '740000001', bundleId: BUNDLE_ID,
	productFamilyId: 'SPFF', flexibility: 'refundable', fareName: 'Sitzplatz - erstattbar',
	totalSek: 499,
})

describe('Snalltåget automatic checkout', () => {
	it('opens an exact deep link, revalidates the fare and stops before order creation', async () => {
		const store = createSnalltagetCheckoutHandoffStore({
			randomBytes: () => new Uint8Array(32).fill(3),
		})
		const link = await createSnalltagetAutomatedBookingResolver(store)(context())
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		expect(state).toMatchObject({
			providerId: 'snalltaget', fareId: 'SPFF', handoffToken: '03'.repeat(32),
		})
		if (!state) throw new Error('state missing')
		const flow = createSnalltagetSellerCheckoutFlow(store)
		const url = flow.entryUrl(state)
		expect(url).toContain('showBooking=true')
		expect(url).toContain('from=Berlin')
		expect(url).toContain('to=740000001')
		expect(url).toContain('single=true')
		expect(url).toContain('date=2026-09-18')
		const script = flow.scriptFor(url, state) ?? ''
		expect(() => new Function(script)).not.toThrow()
		expect(script).toContain('/orientation/searchjourney')
		expect(script).toContain("input.id==='bundle_'+expected.bundleId")
		expect(script).toContain("input.id==='flex_'+expected.flexibility")
		expect(script).toContain("toLowerCase()==='necessary cookies only'")
		expect(script).toContain('button,[role="button"]')
		expect(script).toContain('button.getClientRects().length===1')
		expect(script).toContain("button.closest('.cc-window')")
		expect(script).toContain('/^(direct|no changes)$/i')
		expect(script).toContain('mehrere Cookie-Auswahlen')
		expect(script).toContain("kind:'bahnsparer-seller-ready'")
		expect(script).not.toMatch(/\/booking(?:['"`])|createBooking|finalize|payment|booktemporary/i)
		expect(flow.isReadyUrl(url, state)).toBe(true)
	})

	it('rejects changed fare evidence before consuming a checkout token', async () => {
		const value = context()
		value.totalSek = Number.NaN
		const store = createSnalltagetCheckoutHandoffStore({
			randomBytes: () => new Uint8Array(32).fill(4),
		})
		await expect(createSnalltagetAutomatedBookingResolver(store)(value)).resolves.toBeNull()
	})

	it.each([
		['STNIGHT', 'SLEEPER_RAIL_SERVICE'], ['STTRAIN', 'LONG_DISTANCE_TRAINS'],
	])('keeps returned %s search objects intact while revalidating the selected route', async (code, modality) => {
		const store = createSnalltagetCheckoutHandoffStore({
			randomBytes: () => new Uint8Array(32).fill(5),
		})
		const link = await createSnalltagetAutomatedBookingResolver(store)(context())
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		if (!state) throw new Error('state missing')
		const flow = createSnalltagetSellerCheckoutFlow(store)
		const script = flow.scriptFor(flow.entryUrl(state), state) ?? ''
		const messages: unknown[] = []
		const execute = new Function('window', 'fetch', 'document', 'setTimeout', script)
		let request = 0
		const fetch = async (): Promise<{ ok: true, json: () => Promise<object> }> => {
			request += 1
			return {
				ok: true,
				json: async () => request === 1 ? {
					access_token: 'public_ephemeral_token_abcdefghijklmnopqrstuvwxyz',
				} : {
					offer: { travels: [{ routes: [{
						id: context().routeId,
						legs: [{
							id: context().legId,
							serviceName: context().trainNumber,
							departureStation: {
								uicStationCode: context().originUic,
								departureTimestamp: context().departureTime,
							},
							arrivalStation: {
								uicStationCode: context().destinationUic,
								arrivalTimestamp: context().arrivalTime,
							},
							serviceType: { code, modality, name: 'Sn\u00e4llt\u00e5get' },
						}],
						bundles: [{
							id: context().bundleId,
							productFamilyId: context().productFamilyId,
							flexibility: context().flexibility,
							price: context().totalSek,
							requiredItems: [{ required: true, price: context().totalSek }],
						}],
					}] }] },
				},
			}
		}
		execute(
			{ mobileApp: { postMessage: (message: unknown) => messages.push(message) } },
			fetch,
			{ querySelector: () => null, querySelectorAll: () => [] },
			() => 0,
		)
		await new Promise(resolve => setTimeout(resolve, 20))

		expect(messages).toEqual([])
		expect(request).toBe(2)
	})
})
