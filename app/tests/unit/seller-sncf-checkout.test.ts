import { describe, expect, it } from 'vitest'
import {
	parseAutomatedSellerCheckoutLink,
} from '../../src/lib/seller-checkout-link.js'
import type { SellerQuoteRequest } from '../../src/lib/seller-quotes.js'
import {
	createSncfAutomatedBookingResolver, createSncfCheckoutHandoffStore,
	createSncfSellerCheckoutFlow, type SncfCheckoutHandoff,
} from '../../src/lib/seller-sncf-checkout.js'
import {
	sncfFareIdentity, sncfLinkFareName, type SncfConnectItineraryRequest,
	type SncfExactBookingContext, type SncfNormalizedFare, type SncfNormalizedProposal,
} from '../../src/lib/seller-sncf.js'

const request = (): SellerQuoteRequest => ({
	origin: {
		identifiers: ['db:8000105', 'sncf:RESARAIL_STA_8011068'],
		displayName: 'Frankfurt (Main) Hbf',
	},
	destination: {
		identifiers: ['db:8700011', 'sncf:RESARAIL_STA_8711300'],
		displayName: 'Paris Est',
	},
	isoDay: '2026-10-13',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', age: 30, bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: { legs: [{
		mode: 'rail',
		origin: { identifiers: ['db:8000105', 'sncf:RESARAIL_STA_8011068'] },
		destination: { identifiers: ['db:8700011', 'sncf:RESARAIL_STA_8711300'] },
		departure: '2026-10-13T11:01:00+02:00',
		arrival: '2026-10-13T14:51:00+02:00',
		trainCategory: 'ICE',
		trainNumber: '9590',
	}] },
})

const searchRequest = (): SncfConnectItineraryRequest => ({
	schedule: { outward: { date: '2026-10-13T08:01:00.000Z', arrivalAt: false } },
	mainJourney: {
		origin: {
			label: 'Frankfurt (Main) Hbf', id: 'RESARAIL_STA_8011068',
			codes: [], geolocation: false,
		},
		destination: {
			label: "Paris Gare de l'Est", id: 'RESARAIL_STA_8711300',
			codes: [], geolocation: false,
		},
	},
	passengers: [{
		id: '00000000-0000-4000-8000-000000000001',
		typology: 'ADULT', age: 30, withoutSeatAssignment: false,
		hasDisability: false, hasWheelchair: false, discountCards: [],
	}],
	pets: [],
	itineraryId: '00000000-0000-4000-8000-000000000002',
	forceDisplayResults: false,
	trainExpected: true,
	wishBike: false,
	strictMode: false,
	directJourney: false,
	transporterLabels: [],
	metadataY: {},
	userNavigation: ['IS_NOT_BUSINESS'],
	branch: 'SHOP',
})

const fare = (): SncfNormalizedFare => ({
	offerId: '1|session|second-standard',
	fareName: 'STANDARD SECONDE',
	amountEur: 74,
	travelClass: 'second',
	uiFlexibility: 'conditional',
	terms: {
		trainBinding: 'bound',
		validity: { kind: 'itinerary' },
		refund: 'permitted-with-fee',
		exchange: 'permitted-with-fee',
		seatReservation: 'included',
		localTransit: 'not-included',
	},
})

const proposal = (): SncfNormalizedProposal => ({
	proposalId: '02bfb80c-4c05-49bb-8a72-0f7cf5ee6c76',
	travelId: '2026-10-13T11:01_9590',
	partyCount: 1,
	bookable: true,
	legs: [{
		originLabel: 'Frankfurt Am Main Hbf',
		destinationLabel: 'Paris Est',
		departureDay: '2026-10-13',
		departureTime: '11:01',
		arrivalDay: '2026-10-13',
		arrivalTime: '14:51',
		trainCategory: 'ICE',
		trainNumber: '9590',
	}],
	fares: [fare()],
	availability: { first: 'none', second: 'complete' },
})

const context = (): SncfExactBookingContext => {
	const selectedProposal = proposal()
	const selectedFare = fare()
	return {
		request: request(),
		origin: {
			id: 'RESARAIL_STA_8011068',
			searchLabel: 'Frankfurt (Main) Hbf',
			resultLabel: 'Frankfurt Am Main Hbf',
		},
		destination: {
			id: 'RESARAIL_STA_8711300',
			searchLabel: "Paris Gare de l'Est",
			resultLabel: 'Paris Est',
		},
		evidence: { kind: 'connect-bff', request: searchRequest() },
		proposal: selectedProposal,
		fare: selectedFare,
		fareId: sncfFareIdentity(selectedProposal, selectedFare),
		linkFareName: sncfLinkFareName(selectedFare.fareName),
	}
}

const bytes = (value: number) => (): Uint8Array => new Uint8Array(32).fill(value)

const handoff = (): SncfCheckoutHandoff => ({
	originId: 'RESARAIL_STA_8011068',
	destinationId: 'RESARAIL_STA_8711300',
	originSearchLabel: 'Frankfurt (Main) Hbf',
	destinationSearchLabel: "Paris Gare de l'Est",
	originResultLabel: 'Frankfurt Am Main Hbf',
	destinationResultLabel: 'Paris Est',
	isoDay: '2026-10-13',
	travelClass: 'second',
	departure: '2026-10-13T11:01:00+02:00',
	arrival: '2026-10-13T14:51:00+02:00',
	trainCategory: 'ICE',
	trainNumber: '9590',
	fareId: sncfFareIdentity(proposal(), fare()),
	linkFareName: 'STANDARD SECONDE',
	fareName: 'STANDARD SECONDE',
	rawOfferId: '1|session|second-standard',
	totalEur: 74,
	uiFlexibility: 'conditional',
	searchRequest: searchRequest(),
})

describe('SNCF automated checkout', () => {
	it('keeps raw offer and search replay state in one-use memory', async () => {
		const store = createSncfCheckoutHandoffStore({ randomBytes: bytes(1) })
		const link = await createSncfAutomatedBookingResolver(store)(context())
		expect(link).toMatchObject({ precision: 'fare', automation: 'same-origin-webview' })
		expect(link?.href).not.toContain('1%7Csession')
		expect(link?.href).not.toContain('x-bff-key')
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		expect(state).toMatchObject({
			providerId: 'sncf',
			originId: 'RESARAIL_STA_8011068',
			destinationId: 'RESARAIL_STA_8711300',
			fareName: 'STANDARD SECONDE',
			handoffToken: '01'.repeat(32),
		})
		expect(store.take(state?.handoffToken ?? '')).toMatchObject({
			rawOfferId: '1|session|second-standard',
			totalEur: 74,
			searchRequest: { itineraryId: '00000000-0000-4000-8000-000000000002' },
		})
		expect(store.take(state?.handoffToken ?? '')).toBeNull()
	})

	it('stores SNCF ICE as the UI category when DB requested the measured RHI alias', async () => {
		const selected = context()
		selected.request = {
			...selected.request,
			itinerary: { legs: [{
				...selected.request.itinerary.legs[0]!,
				trainCategory: 'RHI',
			}] },
		}
		const store = createSncfCheckoutHandoffStore({ randomBytes: bytes(2) })
		const link = await createSncfAutomatedBookingResolver(store)(selected)
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		expect(state?.legs[0]?.trainCategory).toBe('RHI')
		expect(store.take(state?.handoffToken ?? '')?.trainCategory).toBe('ICE')

		const flowStore = createSncfCheckoutHandoffStore({ randomBytes: bytes(3) })
		const flowLink = await createSncfAutomatedBookingResolver(flowStore)(selected)
		const flowState = parseAutomatedSellerCheckoutLink(flowLink?.href ?? '')
		if (!flowState) throw new Error('state missing')
		expect(createSncfSellerCheckoutFlow(flowStore)
			.scriptFor('https://www.sncf-connect.com/en-en', flowState)).toContain('itineraries')
	})

	it('accepts the exact opened-day discovery anchor that returned the selected proposal', async () => {
		const selected = context()
		selected.request = {
			...selected.request,
			itinerary: { legs: [{
				...selected.request.itinerary.legs[0]!,
				departure: '2026-10-13T05:54:00+02:00',
				arrival: '2026-10-13T09:50:00+02:00',
				trainNumber: '9558',
			}] },
		}
		selected.proposal = {
			...selected.proposal,
			travelId: '2026-10-13T05:54_9558',
			legs: [{
				...selected.proposal.legs[0]!,
				departureTime: '05:54',
				arrivalTime: '09:50',
				trainNumber: '9558',
			}],
		}
		selected.fareId = sncfFareIdentity(selected.proposal, selected.fare)
		if (selected.evidence.kind !== 'connect-bff') throw new Error('BFF evidence missing')
		selected.evidence.request.schedule.outward.date = '2026-10-13T01:00:00.000Z'
		const store = createSncfCheckoutHandoffStore({ randomBytes: bytes(5) })

		const link = await createSncfAutomatedBookingResolver(store)(selected)

		expect(link).toMatchObject({ precision: 'fare', automation: 'same-origin-webview' })
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		expect(store.take(state?.handoffToken ?? '')).toMatchObject({
			departure: '2026-10-13T05:54:00+02:00',
			trainNumber: '9558',
			searchRequest: { schedule: { outward: { date: '2026-10-13T01:00:00.000Z' } } },
		})
	})

	it('rejects an arbitrary same-day search anchor that did not produce the exact request shape', async () => {
		const selected = context()
		if (selected.evidence.kind !== 'connect-bff') throw new Error('BFF evidence missing')
		selected.evidence.request.schedule.outward.date = '2026-10-13T00:00:00.000Z'
		const store = createSncfCheckoutHandoffStore({ randomBytes: bytes(6) })

		expect(await createSncfAutomatedBookingResolver(store)(selected)).toBeNull()
	})

	it('expires handoffs and evicts the oldest at the configured bound', () => {
		let now = 1_000
		let seed = 1
		const store = createSncfCheckoutHandoffStore({
			now: () => now,
			ttlMs: 1_000,
			maxEntries: 1,
			randomBytes: () => new Uint8Array(32).fill(seed++),
		})
		const first = store.put(handoff())
		const second = store.put({ ...handoff(), totalEur: 75 })
		expect(store.take(first ?? '')).toBeNull()
		now = 2_001
		expect(store.take(second ?? '')).toBeNull()
	})

	it.each([
		['changed total', (value: SncfExactBookingContext) => { value.fare.amountEur = 75 }],
		['changed train', (value: SncfExactBookingContext) => {
			value.proposal = { ...value.proposal, legs: [{ ...value.proposal.legs[0]!, trainNumber: '9589' }] }
		}],
		['missing seat assignment', (value: SncfExactBookingContext) => {
			value.fare.terms = { ...value.fare.terms, seatReservation: 'unknown' }
		}],
		['wrong replay station', (value: SncfExactBookingContext) => {
			if (value.evidence.kind === 'connect-bff') {
				value.evidence.request.mainJourney.origin.id = 'RESARAIL_STA_8014229'
			}
		}],
		['partner replay without a partner resolver', (value: SncfExactBookingContext) => {
			value.evidence = { kind: 'partner-osdm', reference: 'official-reference' }
		}],
	])('rejects %s before creating a handoff', async (_label, mutate) => {
		const value = context()
		mutate(value)
		const store = createSncfCheckoutHandoffStore({ randomBytes: bytes(2) })
		expect(await createSncfAutomatedBookingResolver(store)(value)).toBeNull()
	})

	it('revalidates through JSON, fills official search and stops before cart mutation', async () => {
		const store = createSncfCheckoutHandoffStore({ randomBytes: bytes(3) })
		const link = await createSncfAutomatedBookingResolver(store)(context())
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		if (!state) throw new Error('state missing')
		const flow = createSncfSellerCheckoutFlow(store)
		const entry = flow.scriptFor('https://www.sncf-connect.com/en-en', state) ?? ''
		const search = flow.scriptFor('https://www.sncf-connect.com/en-en/home/search/od', state) ?? ''
		const results = flow.scriptFor(
			'https://www.sncf-connect.com/en-en/home/shop/results/outward', state,
		) ?? ''

		for (const script of [entry, search, results]) {
			expect(() => new Function(script)).not.toThrow()
			expect(script).not.toContain('/api/v1/book')
			expect(script).not.toContain('/carts')
			expect(script).not.toContain('/payment')
		}
		expect(entry).toContain('/bff/api/v1/itineraries')
		expect(entry).toContain("startsWith('datadome=')")
		expect(entry).toContain('https://api-js.datadome.co/js/')
		expect(entry).toContain('document.cookie=rawCookie')
		expect(entry).toContain('datadome=[A-Za-z0-9._~-]')
		expect(entry.indexOf("startsWith('datadome=')"))
			.toBeLessThan(entry.indexOf('/bff/api/v1/itineraries'))
		expect(entry).toContain("credentials:'include'")
		expect(entry).toContain("x-bff-key")
		expect(entry).toContain('matchingProposals.length !== 1')
		expect(entry).toContain('matchingFares.length !== 1')
		expect(entry).toContain("stage = 'consent'")
		expect(entry).toContain("'SNCF konnte die exakte Buchung nicht vorbereiten (' + stage + ')'" )
		expect(entry).toContain("input[placeholder=\"Station, city, place...\"]")
		expect(entry).toContain("startsWith('continue without agreeing')")
		expect(entry).toContain('matches.length > 1')
		expect(entry).toContain('const consentOrTrains = await waitFor')
		expect(entry).toContain("kind:'trains'")
		expect(entry).not.toContain('const declineConsent = await waitFor')
		expect(entry).toContain("search.click()")
		expect(search).toContain("seePrices[0].click()")
		expect(results).toContain("selectors[0].click()")
		expect(results).toContain("choose.scrollIntoView")
		expect(results).toContain("choose.focus()")
		expect(results).not.toContain('choose.click()')
		expect(results).toContain("kind:'bahnsparer-seller-ready'")
		expect(flow.isReadyUrl('https://www.sncf-connect.com/en-en/home/shop/results/outward', state))
			.toBe(true)
		expect(flow.isReadyUrl('https://www.sncf-connect.com/en-en/home/search/od', state)).toBe(false)
	})

	it('allows only the exact official navigation sequence and destroys claimed state', async () => {
		const store = createSncfCheckoutHandoffStore({ randomBytes: bytes(4) })
		const link = await createSncfAutomatedBookingResolver(store)(context())
		const state = parseAutomatedSellerCheckoutLink(link?.href ?? '')
		if (!state) throw new Error('state missing')
		const flow = createSncfSellerCheckoutFlow(store)
		expect(flow.allowsUrl('https://www.sncf-connect.com/en-en', state)).toBe(true)
		expect(flow.allowsUrl('https://www.sncf-connect.com/en-en/home/search/od', state)).toBe(true)
		expect(flow.allowsUrl('https://www.sncf-connect.com/en-en/home/shop/results/outward', state)).toBe(true)
		expect(flow.allowsUrl('https://www.sncf-connect.com/en-en/home/shop/results/outward?evil=1', state))
			.toBe(false)
		expect(flow.allowsUrl('https://evil.sncf-connect.com/en-en', state)).toBe(false)
		expect(flow.allowsUrl('http://www.sncf-connect.com/en-en', state)).toBe(false)
		expect(flow.scriptFor('https://www.sncf-connect.com/en-en', state)).toContain('itineraries')
		flow.finish?.(state, 'failed')
		expect(flow.scriptFor('https://www.sncf-connect.com/en-en', state))
			.toContain('bahnsparer-seller-error')
	})
})
