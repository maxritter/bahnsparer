import { describe, expect, it } from 'vitest'
import {
	createPkpAutomatedBookingResolver, createPkpCheckoutHandoffStore, createPkpSellerCheckoutFlow,
} from '../../src/lib/seller-pkp-checkout.js'
import { parseAutomatedSellerCheckoutLink } from '../../src/lib/seller-checkout-link.js'
import type { PkpExactBookingContext } from '../../src/lib/seller-pkp.js'

const NOW = Date.parse('2026-08-24T16:45:00Z')

const context = (): PkpExactBookingContext => ({
	request: {
		origin: { identifiers: ['pkp:8011102'], displayName: 'Berlin Gesundbrunnen' },
		destination: { identifiers: ['pkp:242'], displayName: 'Warszawa Centralna' },
		isoDay: '2026-09-18',
		travelClass: 'second',
		travellers: [{ type: 'ERWACHSENER', age: 30, bahncard: null, deutschlandTicket: false }],
		bikeCarriage: false,
		itinerary: { legs: [{
			mode: 'rail',
			origin: { identifiers: ['pkp:8011102'], displayName: 'Berlin Gesundbrunnen' },
			destination: { identifiers: ['pkp:242'], displayName: 'Warszawa Centralna' },
			departure: '2026-09-18T07:44:00+02:00',
			arrival: '2026-09-18T13:00:00+02:00',
			trainCategory: 'EC',
			trainNumber: '43',
		}] },
	},
	entryUrl: 'https://ebilet.intercity.pl/polaczenia-miedzynarodowe?' +
		'dwyj=2026-09-18&swyj=8011102&sprzy=5100065&time=07%3A44&przy=0&sprzez=' +
		'&ticket100=1010&ticket50=&polbez=0',
	connectionKey: '2026-09-18 07:44:00_2026-09-18 13:00:00_2_43_8011102',
	proposalId: '5c316780-0d1a-477b-a458-bea06bb4f95b',
	proposalExpiresAt: NOW + 120_000,
	fareName: 'Super Promo International',
	total: { amount: 152.51, currency: 'PLN' },
	travelClass: 2,
	placeType: 1,
	segments: [{
		trainNumber: 43,
		trainCategory: 'EC',
		departureLocal: '2026-09-18 07:44:00',
		arrivalLocal: '2026-09-18 13:00:00',
		originUic: 8011102,
		destinationUic: 5100065,
	}],
})

const setup = async () => {
	const store = createPkpCheckoutHandoffStore({
		now: () => NOW,
		randomBytes: () => new Uint8Array(32).fill(6),
	})
	const booking = await createPkpAutomatedBookingResolver(store, () => NOW)(context())
	const state = parseAutomatedSellerCheckoutLink(booking?.href ?? '')
	return { store, booking, state }
}

describe('PKP exact checkout', () => {
	it('selects the exact connection and fare before PKP ticket generation', async () => {
		const { store, booking, state } = await setup()
		expect(booking).toMatchObject({ precision: 'fare', automation: 'same-origin-webview' })
		expect(state).toMatchObject({
			providerId: 'pkp',
			fareId: '5c316780-0d1a-477b-a458-bea06bb4f95b',
			fareName: 'Super Promo International',
		})

		const flow = createPkpSellerCheckoutFlow(store)
		const entry = flow.entryUrl(state!)
		const entryScript = flow.scriptFor(entry, state!) ?? ''
		expect(entryScript).toContain('2026-09-18 07:44:00_2026-09-18 13:00:00_2_43_8011102')
		expect(entryScript).toContain('SuperPromo-select-seat-type-1')
		expect(entryScript).toContain('button[data-testid="ConfirmButton"]')
		expect(entryScript).toContain("normalized(button.textContent)==='necessarycookiesonly'")
		expect(entryScript).toContain('button,[role="button"]')
		expect(entryScript).toContain('button.getClientRects().length===1')
		expect(entryScript).toContain("throw new Error('ambiguous-consent')")
		expect(entryScript).toContain('/server/private/')
		expect(entryScript).toContain('sprawdzCene')
		expect(entryScript).toContain('PKP checkout mutation blocked')
		expect(entryScript).toContain('full.length>12&&text.includes(full.slice(0,12))')
		expect(entryScript).not.toContain("metoda:'wygenerujBilet'")
		expect(() => Function(entryScript)).not.toThrow()

		const choice = entry.replace('/polaczenia-miedzynarodowe?', '/polaczenia-miedzynarodowe/wybormiejsc?')
		expect(flow.allowsUrl(choice, state!)).toBe(true)
		expect(flow.isReadyUrl(choice, state!)).toBe(true)
		const choiceScript = flow.scriptFor(choice, state!) ?? ''
		expect(choiceScript).toContain("marker.phase!=='confirmed'")
		expect(() => Function(choiceScript)).not.toThrow()
	})

	it('rejects route substitution and consumes the handoff once', async () => {
		const { store, state } = await setup()
		const flow = createPkpSellerCheckoutFlow(store)
		const entry = flow.entryUrl(state!)
		const changed = entry.replace('sprzy=5100065', 'sprzy=5100081')
		const changedChoice = changed.replace(
			'/polaczenia-miedzynarodowe?', '/polaczenia-miedzynarodowe/wybormiejsc?',
		)
		expect(flow.allowsUrl(changedChoice, state!)).toBe(false)

		flow.finish?.(state!, 'failed')
		expect(flow.scriptFor(entry, state!)).toContain('abgelaufen')
	})

	it('fails closed after the official proposal expiry', async () => {
		let now = NOW
		const store = createPkpCheckoutHandoffStore({
			now: () => now,
			randomBytes: () => new Uint8Array(32).fill(7),
		})
		const booking = await createPkpAutomatedBookingResolver(store, () => now)(context())
		const state = parseAutomatedSellerCheckoutLink(booking?.href ?? '')!
		now = NOW + 120_001
		const flow = createPkpSellerCheckoutFlow(store)
		expect(flow.scriptFor(context().entryUrl, state)).toContain('abgelaufen')
	})
})
