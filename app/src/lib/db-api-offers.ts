// Fare offers and reservation fees in an int.bahn.de recon answer. Split from
// db-api.ts.

import { bahncardSavingParts } from './db-api-bahncard-saving.js'
import type {
	RawCondition, RawJourney, RawMoney, RawOffer, RawReservationFee, RawSeatOffer, RawSection,
} from './db-api-raw.js'
import { parseJourney } from './db-api-journey.js'
import { CARRIER_CHAIN, chainOffer, flixJourney, unavailable } from './db-api-offers-chain.js'
import {
	acceptsDeutschlandTicketText, isNonPassengerAddonOffer, requiresSecondClassTicket,
} from './db-offer-rules.js'
import { requestedBahnCardLabel } from './fare-bahncard.js'
import { fareQuoteItinerary, type Connection, type FareOffer, type FareOptions, type Leg } from './types.js'

/** BahnCard products DB advertises next to the ticket fares. */
export const isBahnCardProduct = (name: string): boolean => /bahncard/i.test(name)

const conditionFullText = (condition: RawCondition): string =>
	[condition.textKurz, condition.textLang, condition.anzeigeUeberschrift]
		.filter((text): text is string => typeof text === 'string')
		.join(' ')

const acceptsDeutschlandTicket = (condition: RawCondition): boolean =>
	acceptsDeutschlandTicketText(conditionFullText(condition))

const conditionText = (condition: RawCondition): string =>
	(condition.textKurz ?? condition.anzeigeUeberschrift ?? '').trim()

const bahncardSavingIn = (text: string): number | null => {
	const saving = bahncardSavingParts(text)
	return saving ? Number(`${saving.euros.replace('.', '')}.${saving.cents}`) : null
}

const seatFlagsOf = (seats: RawSeatOffer[] | undefined): Pick<
	FareOffer,
	'reservationRequired' | 'reservationIncluded' | 'reservationSoldOut'
> => {
	if (!seats || seats.length === 0) {
		return {}
	}
	return {
		...(seats.some(seat => seat.reservierungspflicht === true) ? { reservationRequired: true } : {}),
		...(seats.some(seat => seat.reservierungInklusive === true) ? { reservationIncluded: true } : {}),
		...(seats.every(seat => seat.verbindungAusreserviert === true) ? { reservationSoldOut: true } : {}),
	}
}

export const parseOffer = (offer: RawOffer): FareOffer | null => {
	const price = offer.preis?.betrag
	if (typeof price !== 'number' || !offer.name || isNonPassengerAddonOffer(offer.name)) {
		return null
	}
	const rawConditions = offer.konditionsAnzeigen ?? []
	const texts = rawConditions.map(conditionText).filter(Boolean)
	const conditions = [...new Set(texts)]
	const firstClass = offer.klasse === 'KLASSE_1'
	return {
		name: offer.name,
		firstClass,
		price,
		conditions,
		partial: offer.teilpreis === true,
		requiresSecondClassTicket: requiresSecondClassTicket(firstClass, offer.name, conditions),
		acceptsDeutschlandTicketAsBase: rawConditions.some(acceptsDeutschlandTicket),
		// The last condition that states a saving wins, as DB lists them.
		bahncardSaving: texts.reduce<number | null>((saving, text) => bahncardSavingIn(text) ?? saving, null),
		isBahnCardOffer: isBahnCardProduct(offer.name),
		...seatFlagsOf(offer.hinfahrt?.sitzplatzAngebote),
	}
}

const sameScheduledMinute = (left: string | undefined, right: string): boolean =>
	typeof left === 'string' && left.slice(0, 16) === right.slice(0, 16)

/** DB's id for a train or stop is the one the selected connection carries. */
const sameId = (raw: string | undefined, parsed: string | null | undefined): boolean =>
	raw === parsed

const sameTrain = (section: RawSection, train: Leg): boolean =>
	sameId(section.verkehrsmittel?.kategorie, train.category) &&
	sameId(section.verkehrsmittel?.nummer, train.number)

const sameEnds = (section: RawSection, train: Leg): boolean =>
	sameId(section.startHalt?.extId, train.fromExtId) &&
	sameId(section.zielHalt?.extId, train.toExtId)

const sameSchedule = (section: RawSection, train: Leg): boolean =>
	sameScheduledMinute(section.startHalt?.abfahrt?.sollzeit, train.departure) &&
	sameScheduledMinute(section.zielHalt?.ankunft?.sollzeit, train.arrival)

const sameTrainSection = (section: RawSection, train: Leg): boolean =>
	sameTrain(section, train) && sameEnds(section, train) && sameSchedule(section, train)

/**
 * The recon answered for exactly the chosen journey: every train, in order.
 *
 * DB sells one reservation per direction whatever the number of trains and
 * prices it on the whole journey, so the fee is read for the whole journey -
 * the RE feeder before the ICE included (2026-09-06). Requiring a single
 * section threw the reference away on every connection with a change.
 */
const exactReservationJourney = (raw: RawJourney, connection: Connection): boolean => {
	if (raw.hasTeilpreis !== false) {
		return false
	}
	const expected = connection.legs.filter(leg => leg.product !== 'WALK')
	const actual = (raw.verbindungsAbschnitte ?? []).filter(section =>
		section.verkehrsmittel?.produktGattung !== 'WALK')
	if (expected.length === 0 || expected.length !== actual.length) {
		return false
	}
	return expected.every((train, index) => sameTrainSection(actual[index], train))
}

/** An amount DB states in euros, or null for any other currency or none. */
const euroAmount = (money: RawMoney | null | undefined): number | null =>
	money?.waehrung === 'EUR' && typeof money.betrag === 'number' ? money.betrag : null

const seatBookable = (seat: RawSeatOffer): boolean =>
	seat.reservierungVerfuegbar === true &&
	seat.verbindungAusreserviert !== true &&
	seat.reservierungInklusive !== true

const feeBookable = (fee: RawReservationFee | null | undefined): fee is RawReservationFee =>
	fee?.angebotsTyp === 'RESERVIERUNGSENTGELT' && fee.buchbarkeit === 'BUCHBAR' && fee.angebotAbgelaufen !== true

/** The positive euro reservation fee one seat offer can be booked at, or null. */
const seatFee = (seat: RawSeatOffer): number | null => {
	if (!seatBookable(seat) || !feeBookable(seat.angebot)) {
		return null
	}
	const amount = euroAmount(seat.angebot.preis)
	return amount !== null && amount > 0 ? amount : null
}

/** Seat fees of one offer in the expected class that match the offer's own price. */
const offerSeatFees = (offer: RawOffer, expectedClass: string): number[] => {
	const offerPrice = offer.klasse === expectedClass ? euroAmount(offer.preis) : null
	if (offerPrice === null) {
		return []
	}
	return (offer.hinfahrt?.sitzplatzAngebote ?? [])
		.map(seatFee)
		.filter((fee): fee is number => fee !== null && Math.abs(fee - offerPrice) <= 0.001)
}

export const reservationFee = (raw: RawJourney, connection: Connection, firstClass: boolean): number | null => {
	if (!exactReservationJourney(raw, connection)) {
		return null
	}
	const expectedClass = firstClass ? 'KLASSE_1' : 'KLASSE_2'
	const prices = (raw.reiseAngebote ?? []).flatMap(offer => offerSeatFees(offer, expectedClass))
	const unique = [...new Set(prices)]
	return unique.length === 1 ? unique[0] : null
}

/** The BahnCard a discounted fare needs: DB's own card product beside it, or the one asked for. */
const bahncardRequirementOf = (
	offer: FareOffer, raw: RawOffer, card: RawOffer | undefined, options: FareOptions,
): string => {
	if (card?.name && isBahnCardProduct(card.name) && card.klasse === raw.klasse) {
		return card.name.replace(/^Probe\s+/i, '')
	}
	return requestedBahnCardLabel(options, offer.firstClass)
}

const regionalEvidenceOf = (
	journey: RawJourney, raw: RawOffer, options: FareOptions,
): NonNullable<FareOffer['regionalEvidence']> => ({
	itinerary: fareQuoteItinerary(parseJourney(journey, null, options.firstClass)),
	conditions: (raw.konditionsAnzeigen ?? []).map(condition => ({
		shortText: condition.textKurz ?? condition.anzeigeUeberschrift ?? '',
		longText: condition.textLang ?? '',
		type: condition.anzeigeUeberschrift ?? '',
	})),
	currency: raw.preis?.waehrung ?? null,
	partyKey: JSON.stringify(options.travellers),
	coverageKnown: typeof raw.teilpreis === 'boolean',
	classKnown: raw.klasse === 'KLASSE_1' || raw.klasse === 'KLASSE_2',
	explicitlyUnavailable: unavailable(raw) ||
		(raw.hinfahrt?.fahrtAngebote ?? []).some(unavailable),
})

const ladderOfferOf = (
	journey: RawJourney, raw: RawOffer, card: RawOffer | undefined, options: FareOptions, hasFlix: boolean,
): FareOffer | null => {
	const parsed = parseOffer(raw)
	const offer = parsed && (hasFlix || raw.klammerTyp === CARRIER_CHAIN) && !parsed.isBahnCardOffer
		? chainOffer(journey, raw, parsed) : parsed
	if (!offer) {
		return null
	}
	if (!offer.isBahnCardOffer && offer.bahncardSaving !== null) {
		offer.bahncardRequirement = bahncardRequirementOf(offer, raw, card, options)
	}
	return { ...offer, regionalEvidence: regionalEvidenceOf(journey, raw, options) }
}

/** Every fare one recon journey offers; a BahnCard product follows the fare it discounts. */
const journeyLadder = (journey: RawJourney, options: FareOptions): FareOffer[] => {
	if (journey.verbindungsAbschnitte?.some(section => section.originCancelled || section.destinationCancelled)) {
		return []
	}
	const hasFlix = flixJourney(journey)
	return (journey.reiseAngebote ?? [])
		.map((raw, index, all) => ladderOfferOf(journey, raw, all[index + 1], options, hasFlix))
		.filter((offer): offer is FareOffer => offer !== null)
}

/** The fare ladder of a recon answer. */
export const fareLadderOf = (journeys: RawJourney[], options: FareOptions): FareOffer[] => {
	const offers = journeys.flatMap(journey => journeyLadder(journey, options))
	// DB repeats the same fare once per traveller group and once per
	// upsell context, so identical (name, class, price) rows collapse.
	const seen: Record<string, true> = {}
	return offers.filter(offer => {
		const key = `${offer.name}|${offer.firstClass}|${offer.price}|` +
			JSON.stringify([offer.regionalEvidence?.itinerary, offer.regionalEvidence?.explicitlyUnavailable])
		if (seen[key]) {
			return false
		}
		seen[key] = true
		return true
	})
}
