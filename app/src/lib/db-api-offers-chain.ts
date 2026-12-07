import { parseLeg } from './db-api-leg.js'
import type { RawJourney, RawOffer, RawTicketPart } from './db-api-raw.js'
import { isFlixLeg } from './flix-db-fares.js'
import type { FlixTicketQuote } from './flix-ticket-quote.js'
import type { FareOffer, Leg } from './types.js'

type Availability = { buchbarkeit?: string, angebotAbgelaufen?: boolean }

export const unavailable = (value: Availability): boolean =>
	value.angebotAbgelaufen === true ||
	(typeof value.buchbarkeit === 'string' && value.buchbarkeit !== 'BUCHBAR')

export const CARRIER_CHAIN = 'REISEKETTE'

const trainLegs = (journey: RawJourney): Leg[] =>
	(journey.verbindungsAbschnitte ?? []).map(parseLeg).filter(leg => leg.product !== 'WALK')

export const flixJourney = (journey: RawJourney): boolean => trainLegs(journey).some(isFlixLeg)

const isFlixTicket = (part: RawTicketPart): boolean => part.issuer?.trim().toUpperCase() === 'FLIXTRAIN'

const coversLeg = (leg: Leg, part: RawTicketPart): boolean =>
	isFlixLeg(leg) ? isFlixTicket(part) : !part.issuer || part.issuer.toUpperCase() === 'DB'

const sameTransferStop = (before: Leg, after: Leg): boolean =>
	before.to === after.from && (!before.toExtId || !after.fromExtId || before.toExtId === after.fromExtId)

/** Match ordered tickets to real leg boundaries, not just the first and last stops. */
const coversJourney = (legs: Leg[], parts: RawTicketPart[]): boolean => {
	if (legs.length === 0 || parts.length === 0) {
		return false
	}
	let next = 0
	for (const part of parts) {
		const from = part.haltIntervall?.abfahrtHalt
		const to = part.haltIntervall?.ankunftHalt
		if (!from || !to || legs[next]?.from !== from) {
			return false
		}
		const end = legs.findIndex((leg, index) => index >= next && leg.to === to)
		if (end < next || !legs.slice(next, end + 1).every((leg, index) =>
			coversLeg(leg, part) && (next + index === 0 || sameTransferStop(legs[next + index - 1], leg)))) {
			return false
		}
		next = end + 1
	}
	return next === legs.length
}

const euro = (money: RawOffer['preis']): number | null => {
	const price = money?.betrag
	return money?.waehrung === 'EUR' && typeof price === 'number' && Number.isFinite(price) && price >= 0
		? price : null
}

const partOf = (raw: RawTicketPart, direct?: Leg): FlixTicketQuote['parts'][number] | null => {
	const price = euro(raw.preis)
	const from = raw.haltIntervall?.abfahrtHalt ?? direct?.from
	const to = raw.haltIntervall?.ankunftHalt ?? direct?.to
	if (price === null || !raw.name || !from || !to ||
		(raw.klasse !== 'KLASSE_1' && raw.klasse !== 'KLASSE_2') ||
		(raw.angebotsTyp && raw.angebotsTyp !== 'REISEANGEBOT')) {
		return null
	}
	return {
		issuer: isFlixTicket(raw) ? 'FlixTrain' : raw.issuer ?? 'DB',
		name: raw.name,
		price,
		firstClass: raw.klasse === 'KLASSE_1',
		from,
		to,
		conditions: [...new Set((raw.konditionsAnzeigen ?? [])
			.map(value => (value.textKurz ?? value.anzeigeUeberschrift ?? value.textLang ?? '').trim())
			.filter(Boolean))],
	}
}

export const ticketQuote = (journey: RawJourney, raw: RawOffer): FlixTicketQuote | null => {
	const price = euro(raw.preis)
	const tickets = raw.hinfahrt?.fahrtAngebote ?? []
	if (price === null || tickets.length === 0 || (raw.typ && raw.typ !== 'REISEANGEBOT')) {
		return null
	}
	const legs = trainLegs(journey)
	// A direct Flix ticket omits haltIntervall. The matched journey explains
	// the quoted route but is not evidence that DB can sell that ticket.
	const direct = journey.verbindungsAbschnitte?.length === 1 && legs.length === 1 &&
		tickets.length === 1 && !tickets[0].haltIntervall && isFlixTicket(tickets[0]) &&
		isFlixLeg(legs[0]) ? legs[0] : undefined
	const parts = tickets.map(ticket => partOf(ticket, direct))
	if (!parts.every(part => part !== null)) {
		return null
	}
	const complete = raw.teilpreis === false && coversJourney(legs, tickets)
	const mixedClass = raw.klasse === 'KLASSENMIX' || new Set(parts.map(part => part.firstClass)).size > 1
	const classMatches = (raw.klasse === 'KLASSE_1' || raw.klasse === 'KLASSE_2') &&
		parts.every(part => part.firstClass === (raw.klasse === 'KLASSE_1'))
	const totalsMatch = Math.round(price * 100) === parts.reduce((sum, part) => sum + Math.round(part.price * 100), 0)
	const bookable = complete && !mixedClass && classMatches && totalsMatch && !unavailable(raw) &&
		!legs.some(leg => leg.cancelled) &&
		tickets.every(ticket => ticket.buchbarkeit === 'BUCHBAR' && ticket.angebotAbgelaufen === false)
	return { price, partial: !complete && !(direct && raw.teilpreis === false), mixedClass, bookable, parts }
}

/** The general ladder exposes only eligible chain prices, or explicit partial tickets. */
export const chainOffer = (journey: RawJourney, raw: RawOffer, offer: FareOffer): FareOffer | null => {
	const quote = ticketQuote(journey, raw)
	if (!quote || unavailable(raw) ||
		!(raw.hinfahrt?.fahrtAngebote ?? []).every(ticket =>
			ticket.buchbarkeit === 'BUCHBAR' && ticket.angebotAbgelaufen === false)) {
		return null
	}
	if (quote.partial) {
		return { ...offer, partial: true }
	}
	if (!quote.bookable) {
		return null
	}
	const tickets = quote.parts.map((part, index) =>
		index === 0 ? `${part.issuer} bis ${part.to}` : `${part.issuer} ab ${part.from}`)
	return tickets.length > 1
		? { ...offer, conditions: [`${tickets.length} Fahrkarten: ${tickets.join(', ')}`, ...offer.conditions] }
		: offer
}
