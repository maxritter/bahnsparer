// Offers that bundle separate tickets of several carriers (DB plus FlixTrain).
// Split from db-api-offers.ts.

import type { RawJourney, RawOffer, RawSection, RawTicketPart } from './db-api-raw.js'
import type { FareOffer } from './types.js'

type Availability = { buchbarkeit?: string, angebotAbgelaufen?: boolean }

/** An offer or ticket DB marks as expired or not on sale. */
export const unavailable = (value: Availability): boolean =>
	value.angebotAbgelaufen === true ||
	(typeof value.buchbarkeit === 'string' && value.buchbarkeit !== 'BUCHBAR')

/**
 * DB's mark on an offer that bundles separate tickets of several carriers.
 *
 * Measured 2026-12-06, Berlin Hbf -> Stuttgart Hbf (FLX 1237 + ICE 1097): the
 * "Nicht flexibel" bundle at 85,37 is a FlixTrain Standard-Ticket at 67,38 plus
 * a DB Super Sparpreis at 17,99, each its own contract of carriage. The same
 * answer lists a first-class "Super Sparpreis" at 23,99 that covers only the DB
 * section, with `teilpreis: false`. Before DB opened FlixTrain sales every
 * FlixTrain part read `buchbarkeit: NICHT_BUCHBAR`.
 */
export const CARRIER_CHAIN = 'REISEKETTE'

const trainSections = (journey: RawJourney): RawSection[] =>
	(journey.verbindungsAbschnitte ?? []).filter(section => section.verkehrsmittel?.produktGattung !== 'WALK')

/** Whether the chain's tickets run from the journey's first stop to its last, without a gap. */
const chainCoversJourney = (journey: RawJourney, parts: RawTicketPart[]): boolean => {
	const sections = trainSections(journey)
	const start = sections[0]?.startHalt?.name
	const end = sections.at(-1)?.zielHalt?.name
	if (parts.length === 0 || !start || !end) {
		return false
	}
	const joined = parts.every((part, index) =>
		index === 0 || parts[index - 1].haltIntervall?.ankunftHalt === part.haltIntervall?.abfahrtHalt)
	return joined && parts[0].haltIntervall?.abfahrtHalt === start && parts.at(-1)?.haltIntervall?.ankunftHalt === end
}

const carrierName = (part: RawTicketPart): string =>
	part.issuer?.toUpperCase() === 'FLIXTRAIN' ? 'FlixTrain' : (part.issuer ?? 'DB')

/** "2 Fahrkarten: FlixTrain bis Heidelberg Hbf, DB ab Heidelberg Hbf". */
const ticketEnd = (part: RawTicketPart, index: number): string => (index === 0
	? `${carrierName(part)} bis ${part.haltIntervall?.ankunftHalt ?? ''}`
	: `${carrierName(part)} ab ${part.haltIntervall?.abfahrtHalt ?? ''}`)

const chainTicketsLine = (parts: RawTicketPart[]): string =>
	`${parts.length} Fahrkarten: ${parts.map(ticketEnd).join(', ')}`

/**
 * A carrier chain as the traveller can buy it: null while any of its tickets is
 * not on sale, partial when its tickets do not reach end to end, otherwise the
 * whole fare with its tickets named.
 */
export const chainOffer = (journey: RawJourney, raw: RawOffer, offer: FareOffer): FareOffer | null => {
	const parts = raw.hinfahrt?.fahrtAngebote ?? []
	if (parts.some(unavailable)) {
		return null
	}
	if (!chainCoversJourney(journey, parts)) {
		return { ...offer, partial: true }
	}
	return parts.length > 1 ? { ...offer, conditions: [chainTicketsLine(parts), ...offer.conditions] } : offer
}
