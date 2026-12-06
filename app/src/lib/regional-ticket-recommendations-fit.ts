// Whether a regional ticket offer fits the chosen journey, its traffic and the
// travelling party (`regional-ticket-recommendations.ts`).

import type { RegionalTicketProduct } from './regional-ticket-catalog.js'
import { providerText, sameInstant } from './regional-ticket-recommendations-time.js'
import {
	fareQuoteItinerary, type Connection, type FareOffer, type FareOptions, type Leg, type Traveller,
} from './types.js'

type ItineraryLeg = NonNullable<ReturnType<typeof fareQuoteItinerary>>['legs'][number]
type Itinerary = NonNullable<ReturnType<typeof fareQuoteItinerary>>

const RAIL_PRODUCTS = new Set<string>(['REGIONAL', 'SBAHN'])
const LOCAL_TRANSIT_PRODUCTS = new Set<string>(['REGIONAL', 'SBAHN', 'BUS', 'UBAHN', 'TRAM'])
const ADULT_TYPES = new Set<string>(['ERWACHSENER', 'SENIOR', 'JUGENDLICHER'])
const MAX_PARTY = 5

const movingLegs = (connection: Connection): Leg[] => connection.legs.filter(leg => leg.product !== 'WALK')

const sameTimes = (actual: { departure: string, arrival: string }, expected: { departure: string, arrival: string }): boolean =>
	sameInstant(actual.departure, expected.departure) && sameInstant(actual.arrival, expected.arrival)

const sameShape = (actual: Itinerary, expected: Itinerary): boolean =>
	actual.legs.length > 0 && actual.legs.length === expected.legs.length && sameTimes(actual, expected)

const sameStations = (leg: ItineraryLeg, chosen: ItineraryLeg): boolean =>
	Boolean(leg.fromExtId && leg.toExtId) && leg.fromExtId === chosen.fromExtId && leg.toExtId === chosen.toExtId

const sameTrain = (leg: ItineraryLeg, chosen: ItineraryLeg): boolean =>
	leg.product === chosen.product && leg.line === chosen.line
	&& leg.category === chosen.category && leg.number === chosen.number

/** Compare the actual provider response, never just the request token or endpoints. */
export const matchesJourney = (connection: Connection, offer: FareOffer): boolean => {
	const actual = offer.regionalEvidence?.itinerary
	const expected = fareQuoteItinerary(connection)
	if (!actual || !expected || !sameShape(actual, expected)) {
		return false
	}
	return actual.legs.every((leg, i) => {
		const chosen = expected.legs[i]
		if (!chosen) {
			return false
		}
		return sameStations(leg, chosen) && sameTrain(leg, chosen) && sameTimes(leg, chosen)
	})
}

const isErfurtGera = (leg: Leg): boolean =>
	(leg.from === 'Erfurt Hbf' && leg.to === 'Gera Hbf') || (leg.from === 'Gera Hbf' && leg.to === 'Erfurt Hbf')

const isCentralIcLeg = (leg: Leg): boolean =>
	leg.product === 'EC_IC' && ['IC', 'EC'].includes(leg.category ?? '') && isErfurtGera(leg)

export const centralIc = (connection: Connection): boolean => movingLegs(connection)
	.every(leg => RAIL_PRODUCTS.has(leg.product) || isCentralIcLeg(leg))

/** Cheap eligibility gate only; the quote still has to prove every movement. */
export const canCheckRegionalTickets = (connection: Connection): boolean => {
	const legs = movingLegs(connection)
	return legs.length > 0 && !connection.cancelled &&
		(legs.every(leg => LOCAL_TRANSIT_PRODUCTS.has(leg.product)) || centralIc(connection))
}

interface PartyCount {
	adults: number
	children: number
	infants: number
	dogs: number
}

const hasInvalidAge = (traveller: Traveller): boolean =>
	typeof traveller.age === 'number' && (!Number.isFinite(traveller.age) || traveller.age < 0)

const childAgeFits = (age: number | undefined): boolean => age === undefined || (age >= 6 && age <= 14)

/** Which head count the traveller adds to, or null when the ticket cannot carry them. */
const partyRole = (traveller: Traveller): keyof PartyCount | null => {
	if (hasInvalidAge(traveller)) {
		return null
	}
	switch (traveller.type) {
		case 'KIND':
			return childAgeFits(traveller.age) ? 'children' : null
		case 'KLEINKIND':
			return traveller.age === undefined || traveller.age < 6 ? 'infants' : null
		case 'HUND':
			return 'dogs'
		default:
			return ADULT_TYPES.has(traveller.type) ? 'adults' : null
	}
}

const countParty = (travellers: Traveller[]): PartyCount | null => {
	const party: PartyCount = { adults: 0, children: 0, infants: 0, dogs: 0 }
	for (const traveller of travellers) {
		const role = partyRole(traveller)
		if (role === null) {
			return null
		}
		party[role]++
	}
	return party
}

const withinParty = (count: number): boolean => count >= 1 && count <= MAX_PARTY

const PARTY_RULES: Record<RegionalTicketProduct['party'], (party: PartyCount) => boolean> = {
	single: party => party.adults + party.children === 1,
	nrw: party => withinParty(party.adults + party.children),
	hessen: party => party.infants <= 3 && withinParty(party.adults + party.children),
	standard: party => {
		const freeChildren = party.adults > 0 ? 3 : 0
		return withinParty(party.adults + party.dogs + Math.max(0, party.children - freeChildren))
	},
}

export const partyFits = (product: RegionalTicketProduct, options: FareOptions): boolean => {
	if (options.bikeCarriage || options.travellers.length === 0) {
		return false
	}
	const party = countParty(options.travellers)
	return party !== null && PARTY_RULES[product.party](party)
}

export const trafficFits = (product: RegionalTicketProduct, connection: Connection, offer: FareOffer): boolean => {
	const legs = movingLegs(connection)
	if (legs.some(leg => leg.product === 'ICE')) {
		return false
	}
	if (legs.some(leg => leg.product === 'EC_IC')) {
		return product.traffic === 'central' && centralIc(connection)
	}
	if (legs.every(leg => RAIL_PRODUCTS.has(leg.product))) {
		return true
	}
	// Broader local transit needs the provider's actual inclusion condition as well.
	return product.traffic === 'transit' && /inkl\.?\s*verbundnutzung|verkehrsverbund|hamburg ab/.test(providerText(offer)) &&
		legs.every(leg => LOCAL_TRANSIT_PRODUCTS.has(leg.product))
}
