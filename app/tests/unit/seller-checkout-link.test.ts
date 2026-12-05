import { describe, expect, it } from 'vitest'
import {
	createAutomatedSellerBookingLink, parseAutomatedSellerCheckoutLink,
} from '../../src/lib/seller-checkout-link.js'
import type { SellerQuoteRequest } from '../../src/lib/seller-quotes.js'

const request = (): SellerQuoteRequest => ({
	origin: { identifiers: ['eva:8000261', 'mav:008020347'] },
	destination: { identifiers: ['eva:5500017', 'mav:005510017'] },
	isoDay: '2026-09-18',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', bahncard: null }],
	bikeCarriage: false,
	itinerary: {
		legs: [{
			mode: 'rail',
			origin: { identifiers: ['eva:8000261', 'mav:008020347'] },
			destination: { identifiers: ['eva:5500017', 'mav:005510017'] },
			departure: '2026-09-18T11:13:00+02:00',
			arrival: '2026-09-18T18:29:00+02:00',
			trainCategory: 'RJX',
			trainNumber: '65',
		}],
	},
})

describe('automated seller checkout link', () => {
	it('round-trips exact provider ids, fare and every train leg', () => {
		const link = createAutomatedSellerBookingLink('mav', request(), 'start-europa-de', 'START Europa DE')
		expect(link?.precision).toBe('fare')
		expect(parseAutomatedSellerCheckoutLink(link?.href ?? '')).toEqual({
			version: 1,
			providerId: 'mav',
			originId: '008020347',
			destinationId: '005510017',
			isoDay: '2026-09-18',
			travelClass: 'second',
			fareId: 'start-europa-de',
			fareName: 'START Europa DE',
			legs: [{
				originId: '008020347',
				destinationId: '005510017',
				departure: '2026-09-18T11:13:00+02:00',
				arrival: '2026-09-18T18:29:00+02:00',
				trainCategory: 'RJX',
				trainNumber: '65',
			}],
		})
	})

	it('carries only a bounded opaque handoff token beside the exact public proof', () => {
		const handoffToken = 'a'.repeat(64)
		const link = createAutomatedSellerBookingLink(
			'mav', request(), 'start-europa-de', 'START Europa DE', handoffToken,
		)
		expect(parseAutomatedSellerCheckoutLink(link?.href ?? '')).toMatchObject({ handoffToken })
		expect(createAutomatedSellerBookingLink(
			'mav', request(), 'start-europa-de', 'START Europa DE', 'guessable',
		)).toBeNull()
	})

	it('fails closed for missing provider aliases and incomplete rail identity', () => {
		expect(createAutomatedSellerBookingLink('cd', request(), 'fare', 'Fare')).toBeNull()
		expect(createAutomatedSellerBookingLink('mav', {
			...request(),
			itinerary: { legs: [{ ...request().itinerary.legs[0]!, trainNumber: null }] },
		}, 'fare', 'Fare')).toBeNull()
	})

	it.each([
		['wrong scheme', 'https://example.com/?state={}'],
		['invalid escape', 'bahnsparer-seller://open?state=%zz'],
		['non-object', `bahnsparer-seller://open?state=${encodeURIComponent('[]')}`],
		['missing legs', `bahnsparer-seller://open?state=${encodeURIComponent(JSON.stringify({
			version: 1, providerId: 'mav',
		}))}`],
		['unknown field', `bahnsparer-seller://open?state=${encodeURIComponent(JSON.stringify({
			...parseAutomatedSellerCheckoutLink(
				createAutomatedSellerBookingLink('mav', request(), 'fare', 'Fare')?.href ?? '',
			),
			remoteScript: 'doNotRun()',
		}))}`],
		['remote script field', `bahnsparer-seller://open?state=${encodeURIComponent(JSON.stringify({
			...parseAutomatedSellerCheckoutLink(
				createAutomatedSellerBookingLink('mav', request(), 'fare', 'Fare')?.href ?? '',
			),
			providerId: '<script>',
		}))}`],
	])('rejects %s', (_label, href) => {
		expect(parseAutomatedSellerCheckoutLink(href)).toBeNull()
	})
})
