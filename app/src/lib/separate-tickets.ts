// Deutschlandticket feeder plus a paid long-distance train: two contracts of
// carriage. bahn.de FAQ "deutschlandticket-kombi-fv-dt", read 2026-12-05: "Kommt
// es zu einer Verspaetung im Nahverkehr und Sie verpassen dadurch den
// Fernverkehrszug, bleibt die Zugbindung bestehen" and "Entschaedigungsansprueche
// werden fuer jedes Ticket einzeln geprueft". Runner-safe: no DOM, Intl or URL.

import { isCoveredProduct, withinDeutschlandTicketRelease } from './dticket-coverage.js'

/** The part of a booked or live leg these rules read. */
export interface TicketLeg {
	/** DB's product group on a search leg; a stored leg repeats its category here. */
	product?: string
	category: string | null
	fromExtId: string | null
	toExtId: string | null
}

// DB train categories (`kategorie`). Anything else is unknown and proves nothing.
const REGIONAL_CATEGORIES = new Set(['RE', 'RB', 'S', 'IRE', 'MEX', 'RS', 'SE', 'BUS', 'STR', 'U', 'TRAM'])
const LONG_DISTANCE_CATEGORIES = new Set(['ICE', 'IC', 'EC', 'ECE', 'ICD', 'RJ', 'RJX'])
const LONG_DISTANCE_PRODUCTS = new Set(['ICE', 'EC_IC'])

const categoryOf = (leg: TicketLeg): string => (leg.category ?? '').trim().toUpperCase()

const onReleasedSection = (leg: TicketLeg): boolean => withinDeutschlandTicketRelease(leg.fromExtId, leg.toExtId)

/** A long-distance train no Deutschlandticket release covers. Unknown is not long-distance. */
export const isPaidLongDistanceLeg = (leg: TicketLeg): boolean => {
	const category = categoryOf(leg)
	const longDistance = LONG_DISTANCE_CATEGORIES.has(category) ||
		(category === '' && LONG_DISTANCE_PRODUCTS.has(leg.product ?? ''))
	return longDistance && !onReleasedSection(leg)
}

/** A train the Deutschlandticket covers, proven by its category or product. Unknown is not covered. */
export const isDeutschlandTicketLeg = (leg: TicketLeg): boolean => {
	const category = categoryOf(leg)
	if (LONG_DISTANCE_CATEGORIES.has(category)) {
		return onReleasedSection(leg)
	}
	return REGIONAL_CATEGORIES.has(category) || isCoveredProduct(leg.product ?? '')
}

/**
 * What a missed change means for the ticket of the next train.
 *
 * - `lifted`: the late train was itself a long-distance train, so the usual
 *   rule holds: from +20 min at the destination DB lifts the Zugbindung.
 * - `bound`: every traveller saved the trip with a Deutschlandticket, the late
 *   train is one it covers and the missed train is a paid long-distance train.
 *   Two contracts: the Sparpreis stays bound to the missed train.
 * - `open`: anything else, including unknown categories. DB decides.
 */
export type MissedChangeTicket = 'lifted' | 'bound' | 'open'

export const missedChangeTicket = (
	arriving: TicketLeg,
	onward: TicketLeg,
	deutschlandTicketForAll: boolean,
): MissedChangeTicket => {
	if (isPaidLongDistanceLeg(arriving)) {
		return 'lifted'
	}
	if (deutschlandTicketForAll && isDeutschlandTicketLeg(arriving) && isPaidLongDistanceLeg(onward)) {
		return 'bound'
	}
	return 'open'
}

/** The word a sentence uses for the paid train: its category, or "Fernzug". */
export const longDistanceWord = (leg: TicketLeg): string => {
	const category = categoryOf(leg)
	return LONG_DISTANCE_CATEGORIES.has(category) ? category : 'Fernzug'
}
