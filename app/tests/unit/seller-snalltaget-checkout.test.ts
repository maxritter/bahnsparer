import { describe, expect, it } from 'vitest'
import {
	parseAutomatedSellerCheckoutLink, type AutomatedSellerCheckoutState,
} from '../../src/lib/seller-checkout-link.js'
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

const requireState = (href: string): AutomatedSellerCheckoutState => {
	const state = parseAutomatedSellerCheckoutLink(href)
	if (!state) {
		throw new Error('state missing')
	}
	return state
}

describe('Snallt\u00e5get automatic checkout', () => {
	it('opens an exact deep link, revalidates the fare and stops before order creation', async () => {
		const store = createSnalltagetCheckoutHandoffStore({
			randomBytes: () => new Uint8Array(32).fill(3),
		})
		const link = await createSnalltagetAutomatedBookingResolver(store)(context())
		const state = requireState(link?.href ?? '')
		expect(state).toMatchObject({
			providerId: 'snalltaget', fareId: 'SPFF', handoffToken: '03'.repeat(32),
		})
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
		// Every emitted whitespace class is a real `\s`; escaped names cook to their characters.
		expect(script).toContain(String.raw`text(button.textContent).replace(/\s+/g,' ').toLowerCase()==='necessary cookies only'`)
		expect(script).toContain(String.raw`.replace(/\s+/g,'').includes(String(expected.totalSek))`)
		expect(script).toContain(String.raw`const normalized=text(root.textContent).replace(/\s+/g,' ').toLowerCase();`)
		expect(script).toContain(`Snallt${String.fromCodePoint(0xE5)}get hat den exakten Tarif nicht angezeigt`)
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
		const state = requireState(link?.href ?? '')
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

	/** Runs the emitted script against a timetable card showing cardPrice for a fare costing totalSek. */
	const runTimetableFlow = async (
		totalSek: number,
		cardPrice: string,
	): Promise<{ stage: string, kinds: string[] }> => {
		const value = { ...context(), totalSek }
		const store = createSnalltagetCheckoutHandoffStore({
			randomBytes: () => new Uint8Array(32).fill(6),
		})
		const link = await createSnalltagetAutomatedBookingResolver(store)(value)
		const state = requireState(link?.href ?? '')
		const flow = createSnalltagetSellerCheckoutFlow(store)
		const script = flow.scriptFor(flow.entryUrl(state), state) ?? ''
		let request = 0
		const fetch = async (): Promise<{ ok: true, json: () => Promise<object> }> => {
			request += 1
			return {
				ok: true,
				json: async () => request === 1 ? {
					access_token: 'public_ephemeral_token_abcdefghijklmnopqrstuvwxyz',
				} : {
					offer: { travels: [{ routes: [{
						id: value.routeId,
						legs: [{
							id: value.legId,
							serviceName: value.trainNumber,
							departureStation: { uicStationCode: value.originUic, departureTimestamp: value.departureTime },
							arrivalStation: { uicStationCode: value.destinationUic, arrivalTimestamp: value.arrivalTime },
							serviceType: { code: 'STNIGHT', modality: 'SLEEPER_RAIL_SERVICE', name: 'Sn\u00e4llt\u00e5get' },
						}],
						bundles: [{
							id: value.bundleId,
							productFamilyId: value.productFamilyId,
							flexibility: value.flexibility,
							price: value.totalSek,
							requiredItems: [{ required: true, price: value.totalSek }],
						}],
					}] }] },
				},
			}
		}
		const element = (textContent: string) => ({ textContent })
		const card = {
			classList: { contains: (name: string) => name === 'selected' },
			querySelector: (selector: string) => ({
				'.time': element('21:11 \u2013 13:17'),
				'.segments-overview': element('Direct'),
				'.price': element(cardPrice),
			})[selector] ?? null,
		}
		let stage = 'search'
		const searchButton = { textContent: 'Search', click: () => { stage = 'timetable' } }
		const nextButton = { click: () => { stage = 'fare' } }
		const flex = { id: `flex_${value.flexibility}`, checked: true }
		const bundle = { id: `bundle_${value.bundleId}`, checked: true }
		const root = {
			textContent: `Seats\n\nSitzplatz - erstattbar\t${totalSek} SEK`,
			querySelector: (selector: string) => selector.startsWith('.footer') ? nextButton : null,
			querySelectorAll: (selector: string) => {
				if (selector.startsWith('button.btn-primary')) {
					return stage === 'search' ? [searchButton] : []
				}
				if (selector === '.journey-advice') {
					return [card]
				}
				return selector === 'input[type=radio]' ? [flex, bundle] : []
			},
		}
		const document = {
			querySelector: (selector: string) => selector === '#s3-booking-container' ? root : null,
			querySelectorAll: () => [],
		}
		const pending: (() => void)[] = []
		const messages: { detail: { kind: string } }[] = []
		const execute = new Function('window', 'fetch', 'document', 'setTimeout', script)
		execute(
			{ mobileApp: { postMessage: (message: { detail: { kind: string } }) => messages.push(message) } },
			fetch,
			document,
			(callback: () => void) => pending.push(callback),
		)
		await new Promise(resolve => setTimeout(resolve, 20))
		for (let step = 0; step < 10 && messages.length === 0; step += 1) {
			pending.shift()?.()
		}

		return { stage, kinds: messages.map(message => message.detail.kind) }
	}

	it('matches page prices and totals by whitespace, not by the letter s', async () => {
		const result = await runTimetableFlow(1499, 'seats from 1 499 SEK')
		expect(result.stage).toBe('fare')
		expect(result.kinds).toEqual(['bahnsparer-seller-ready'])
	})

	it('matches a card price with irregular whitespace between the digit groups', async () => {
		const result = await runTimetableFlow(1234, 'From\n 1 234\t SEK')
		expect(result.stage).toBe('fare')
		expect(result.kinds).toEqual(['bahnsparer-seller-ready'])
	})

	it('matches a higher-priced bundle when the timetable card shows a lower starting price', async () => {
		const result = await runTimetableFlow(749, 'Seats from 499 SEK')
		expect(result.stage).toBe('fare')
		expect(result.kinds).toEqual(['bahnsparer-seller-ready'])
	})

	it('rejects a card whose starting price exceeds the selected fare', async () => {
		const result = await runTimetableFlow(1234, 'From 1 299 SEK')
		expect(result.stage).toBe('timetable')
		expect(result.kinds).toEqual([])
	})

	it('accepts 1st-class FCSCFF and multi-adult handoffs and clicks Add traveller before Search', async () => {
		const store = createSnalltagetCheckoutHandoffStore({
			randomBytes: () => new Uint8Array(32).fill(7),
		})
		const multiFirst: SnalltagetExactBookingContext = {
			...context(),
			request: {
				...request(),
				travelClass: 'first',
				travellers: [
					{ type: 'ERWACHSENER', age: 30, bahncard: null, deutschlandTicket: false },
					{ type: 'ERWACHSENER', age: 35, bahncard: null, deutschlandTicket: false },
				],
			},
			searchRequest: {
				origin: 'Berlin', destination: '740000001', departure: '2026-09-18',
				oppositedate: null, passengers: [{ type: 'AD' }, { type: 'AD' }], travelWithpet: false,
			},
			productFamilyId: 'FCSCFF',
			flexibility: 'refundable',
			fareName: '1. Klasse Sitzplatz Abteil - erstattbar',
			totalSek: 1498,
		}
		const link = await createSnalltagetAutomatedBookingResolver(store)(multiFirst)
		const state = requireState(link?.href ?? '')
		expect(state).toMatchObject({ providerId: 'snalltaget', fareId: 'FCSCFF' })
		const flow = createSnalltagetSellerCheckoutFlow(store)
		const script = flow.scriptFor(flow.entryUrl(state), state) ?? ''
		expect(() => new Function(script)).not.toThrow()
		expect(script).toContain('/^add traveller$/i')
		expect(script).toContain('"productFamilyId":"FCSCFF"')
	})
})
