import { describe, expect, it } from 'vitest'
import {
	createDbSellerReference, dbReferenceFareOffer,
} from '../../src/lib/seller-db-reference.js'
import { isCompleteSellerFareQuote, type SellerQuoteRequest } from '../../src/lib/seller-quotes.js'
import { defaultFareOptions, type Connection, type FareOffer } from '../../src/lib/types.js'

const request: SellerQuoteRequest = {
	origin: { identifiers: ['eva:a'] },
	destination: { identifiers: ['eva:b'] },
	isoDay: '2026-10-13',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', bahncard: null }],
	bikeCarriage: false,
	itinerary: { legs: [{
		mode: 'rail', origin: { identifiers: ['eva:a'] }, destination: { identifiers: ['eva:b'] },
		departure: '2026-10-13T08:00:00+02:00', arrival: '2026-10-13T10:00:00+02:00',
		trainCategory: 'ICE', trainNumber: '1',
	}] },
}

const connection = (over: Partial<Connection> = {}): Connection => ({
	departure: '2026-10-13T08:00:00+02:00', arrival: '2026-10-13T10:00:00+02:00',
	durationMs: 2 * 60 * 60_000, changes: 0, price: 49.99,
	legs: [], stopovers: [], occupancy: null, departureRealtime: null, arrivalRealtime: null,
	disruption: null, notices: [], hasPartialPrice: false, cancelled: false, runsOn: null,
	...over,
})

const fare = (over: Partial<FareOffer> = {}): FareOffer => ({
	name: 'Super Sparpreis Europa', firstClass: false, price: 49.99,
	conditions: ['Zugbindung'], partial: false, requiresSecondClassTicket: false,
	bahncardSaving: null, isBahnCardOffer: false,
	...over,
})

describe('DB seller reference', () => {
	it('selects only the exact complete ticket price and class', () => {
		const options = defaultFareOptions()
		expect(dbReferenceFareOffer([
			fare({ price: 39.99 }),
			fare({ firstClass: true }),
			fare({ partial: true }),
			fare(),
		], connection(), options)).toEqual(fare())
		expect(dbReferenceFareOffer([fare()], connection({ hasPartialPrice: true }), options)).toBeNull()
		expect(dbReferenceFareOffer([fare({ requiresSecondClassTicket: true })], connection(), options)).toBeNull()
	})

	it('builds a complete non-refundable train-bound Super Sparpreis reference', () => {
		const options = defaultFareOptions()
		const reference = createDbSellerReference({
			request,
			offer: fare(),
			bookingHref: 'https://int.bahn.de/exact',
			options,
			operatorNames: ['DB Fernverkehr', 'DB Fernverkehr'],
		})
		expect(reference).toMatchObject({
			fareName: 'Super Sparpreis Europa',
			total: { amount: 49.99, currency: 'EUR' },
			operators: [{ name: 'DB Fernverkehr' }],
			terms: {
				trainBinding: 'bound', validity: { kind: 'itinerary' },
				refund: 'not-permitted', exchange: 'not-permitted',
			},
		})
		expect(isCompleteSellerFareQuote(reference)).toBe(true)
	})

	it('prices the reference after a personal DB voucher, because that is what the traveller pays', () => {
		const reference = createDbSellerReference({
			request, offer: fare(), bookingHref: 'https://int.bahn.de/exact',
			options: defaultFareOptions(), operatorNames: [],
			vouchers: [{ amount: 10, minimum: 29.99 }, { amount: 20, minimum: 60 }],
		})
		expect(reference.total).toEqual({ amount: 39.99, currency: 'EUR' })
		// Below every minimum the list price stands.
		expect(createDbSellerReference({
			request, offer: fare({ price: 19.99 }), bookingHref: 'https://int.bahn.de/exact',
			options: defaultFareOptions(), operatorNames: [], vouchers: [{ amount: 10, minimum: 29.99 }],
		}).total.amount).toBe(19.99)
	})

	it('fails completeness for an unrecognized DB fare instead of guessing conditions', () => {
		const reference = createDbSellerReference({
			request, offer: fare({ name: 'Unbekannter Tarif' }), bookingHref: 'https://int.bahn.de/exact',
			options: defaultFareOptions(), operatorNames: [],
		})
		expect(isCompleteSellerFareQuote(reference)).toBe(false)
	})

	it('recognizes refundable Sparpreis and flexible City-Ticket terms', () => {
		const options = defaultFareOptions()
		const spar = createDbSellerReference({
			request, offer: fare({ name: 'Sparpreis Europa' }), bookingHref: 'https://int.bahn.de/exact',
			options, operatorNames: [],
		})
		expect(spar.terms.refund).toBe('permitted-with-fee')
		const flex = createDbSellerReference({
			request, offer: fare({ name: 'Flexpreis Europa', conditions: ['City-Ticket in Berlin'] }),
			bookingHref: 'https://int.bahn.de/exact', options, operatorNames: [],
		})
		expect(flex.terms).toMatchObject({
			trainBinding: 'unbound', validity: { kind: 'day' },
			refund: 'permitted-free', localTransit: 'included',
		})
	})
})
