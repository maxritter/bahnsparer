import { parseJourney } from './db-api-journey.js'
import { ticketQuote } from './db-api-offers-chain.js'
import type { RawJourney, RawOffer } from './db-api-raw.js'
import { hasFlixLeg, isFlixLeg } from './flix-db-fares.js'
import type { FlixTicketQuote } from './flix-ticket-quote.js'
import type { Connection, FareOptions, Leg } from './types.js'

const HAS_ZONE = /(?:Z|[+-]\d{2}:\d{2})$/

/** Web omits timezone suffixes while Vendo includes them; compare wall-clock seconds across that boundary. */
const sameTimestamp = (expected: string, actual: string): boolean =>
	expected === actual || (
		HAS_ZONE.test(expected) !== HAS_ZONE.test(actual) &&
		expected.length >= 19 && actual.length >= 19 &&
		expected.slice(0, 19) === actual.slice(0, 19)
	)

/** Web encodes FlixTrain category as `DRF` while Vendo returns `FLX`; line and number still match strictly. */
const sameCategory = (expected: Leg, actual: Leg): boolean =>
	expected.category === actual.category || (isFlixLeg(expected) && isFlixLeg(actual))

const sameMovement = (expected: Leg, actual: Leg): boolean =>
	expected.product === actual.product &&
	sameTimestamp(expected.departure, actual.departure) && sameTimestamp(expected.arrival, actual.arrival) &&
	(expected.product === 'WALK' ? expected.from === actual.from && expected.to === actual.to
		: Boolean(expected.fromExtId && expected.toExtId && expected.number) &&
			expected.fromExtId === actual.fromExtId && expected.toExtId === actual.toExtId &&
			sameCategory(expected, actual) && expected.number === actual.number &&
			expected.line === actual.line &&
			(!expected.operator || !actual.operator || expected.operator === actual.operator))

export const sameJourney = (expected: Connection, actual: Connection): boolean =>
	sameTimestamp(expected.departure, actual.departure) && sameTimestamp(expected.arrival, actual.arrival) &&
	expected.legs.length === actual.legs.length &&
	expected.legs.every((leg, index) => sameMovement(leg, actual.legs[index]))

const forClass = (raw: RawOffer, firstClass: boolean): boolean =>
	firstClass ? raw.klasse === 'KLASSE_1' || raw.klasse === 'KLASSENMIX' : raw.klasse === 'KLASSE_2'

export const quoteRank = (quote: FlixTicketQuote): number =>
	Number(quote.partial) * 4 + Number(quote.mixedClass) * 2 + Number(!quote.bookable)

export const flixTicketQuoteOf = (
	journeys: RawJourney[], at: string, options: FareOptions, expected?: Connection,
): FlixTicketQuote | null => {
	if (options.travellers.length === 0) {
		return null
	}
	const matches = journeys.filter(journey => {
		const parsed = parseJourney(journey, null, options.firstClass)
		return parsed && !parsed.cancelled && hasFlixLeg(parsed) &&
			parsed.departure.slice(0, 10) === at.slice(0, 10) &&
			(expected === undefined || sameJourney(expected, parsed))
	})
	if (matches.length !== 1) {
		return null
	}
	const journey = matches[0]
	const quotes = (journey.reiseAngebote ?? [])
		.filter(offer => forClass(offer, options.firstClass))
		.flatMap(offer => ticketQuote(journey, offer) ?? [])
		.filter(quote => quote.parts.some(part => part.issuer === 'FlixTrain'))
		.sort((left, right) => quoteRank(left) - quoteRank(right) || left.price - right.price)
	return quotes[0] ?? null
}
