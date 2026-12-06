import { createCdSellerProvider } from '../../src/lib/seller-cd.js'
import { resolveMeasuredCdRoute } from '../../src/lib/seller-stations.js'
import type { SellerQuoteProvider, SellerQuoteRequest } from '../../src/lib/seller-quotes.js'

export const DAY = '2026-09-17'
export const berlin = { extId: '8098160', name: 'Berlin Hbf' }
export const breclav = { extId: '5400202', name: 'B\u0159eclav' }
export const wien = { extId: '8103000', name: 'Wien Hbf' }
export const station = (value: typeof berlin) => ({ ...value, id: `A=1@O=${value.name}@L=${value.extId}@` })
const time = (clock: string) => `${DAY}T${clock}:00`
interface SectionSpec {
	from: typeof berlin
	to: typeof berlin
	departure: string
	arrival: string
	category: string
	number: string
}
const section = ({ from, to, departure, arrival, category, number }: SectionSpec) => ({
	startHalt: { ...station(from), abfahrt: { sollzeit: time(departure) } },
	zielHalt: { ...station(to), ankunft: { sollzeit: time(arrival) } },
	verkehrsmittel: { produktGattung: category === 'WALK' ? 'WALK' : 'EC_IC', kategorie: category, name: category === 'WALK' ? 'Fu\u00dfweg' : `${category} ${number}`, nummer: number, richtung: to.name },
	halte: [
		{ ...station(from), abfahrt: { sollzeit: time(departure) } },
		{ ...station(to), ankunft: { sollzeit: time(arrival) } },
	],
})
const secondSection = () => section({ from: breclav, to: wien, departure: '18:55', arrival: '19:49', category: 'EC', number: '207' })
export const journey = (secondOnly = false) => ({
	ctxRecon: 'johannes-exact-175-207', umstiegsAnzahl: secondOnly ? 0 : 1,
	verbindungsDauerInSeconds: (secondOnly ? 54 : 501) * 60,
	hasTeilpreis: false, angebotsPreis: { betrag: secondOnly ? 20 : 119.99, waehrung: 'EUR' },
	verbindungsAbschnitte: secondOnly ? [secondSection()] : [
		section({ from: berlin, to: breclav, departure: '11:28', arrival: '18:47', category: 'RJ', number: '175' }),
		section({ from: breclav, to: breclav, departure: '18:47', arrival: '18:55', category: 'WALK', number: '' }),
		secondSection(),
	],
})
export const dayFares = () => ({ intervalle: [{
	ab: time('11:00'), bis: time('12:00'), preis: { betrag: 119.99, waehrung: 'EUR' }, bestpreis: true, teilpreis: false,
	verbindungen: [{ abPreis: { betrag: 119.99, waehrung: 'EUR' }, klasse: 'KLASSE_2', teilpreis: false, verbindung: journey() }],
}] })

interface FixtureState {
	mode: 'both' | 'mixed' | 'wrong' | 'hidden'
	calls: SellerQuoteRequest[]
	opened: string[]
}
const state = (): FixtureState => (globalThis as unknown as { __splitE2e: FixtureState }).__splitE2e
const actual = createCdSellerProvider({
	resolveRoute: resolveMeasuredCdRoute,
	transport: async () => {
		throw new Error('No live provider network in offline E2E')
	},
	resolveFareEvidence: async () => null, resolveExactBooking: async () => null,
})

/** Mock only the provider quote boundary; eligibility, matching, DP and UI remain production code. */
export const splitSellerFixture: SellerQuoteProvider = {
	id: 'cd', name: '\u010cD', blocks: request => actual.blocks(request),
	quotes: async request => {
		state().calls.push(request)
		const second = request.origin.identifiers.includes(`eva:${breclav.extId}`)
		if (second && state().mode === 'mixed') {
			return { kind: 'success', quotes: [] }
		}
		const itinerary = second && state().mode === 'wrong' ? { legs: [{
			...request.itinerary.legs[0], trainCategory: 'RJ', trainNumber: '257',
			departure: `${DAY}T19:55:00+02:00`, arrival: `${DAY}T20:49:00+02:00`,
		}] } : request.itinerary
		return { kind: 'success', quotes: [{
			id: 'cd-exact-part', providerId: 'cd', seller: { id: 'cd', name: '\u010cD' },
			operators: [{ id: 'cd', name: '\u010cD' }], fareName: 'First Minute Europe',
			quotedFor: request, itinerary, total: { amount: second ? 295 : 1722, currency: 'CZK' },
			completeness: { partyTotal: 'complete', itinerary: 'complete', requiredFees: 'included', requiredAddOns: 'none' },
			terms: { trainBinding: 'bound', validity: { kind: 'itinerary' }, refund: 'not-permitted', exchange: 'not-permitted', seatReservation: 'not-included', localTransit: 'not-included' },
			discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
			booking: { href: `bahnsparer-seller://open?state=part-${second ? '2' : '1'}-${state().calls.length}`, precision: 'fare' },
		}] }
	},
}
export const fixtureCheckout = {
	open: async (href: string) => {
		state().opened.push(href)
	},
}
