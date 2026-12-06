import type {
	OebbExactFareContext, OebbExactLegEvidence, OebbExactReservationQuote, OebbReservationOnlyEvidence,
} from './seller-oebb.js'
import { exactReturnedLeg, type ExactConnection } from './seller-oebb-legs.js'
import {
	FARE_ID, arrayValue, emptyArray, englishText, finiteNumber, normalizedTrain, objectArray, objectValue,
	positive, property, rideName, stringValue, textKey, validityNamesTimes,
} from './seller-oebb-values.js'

type ReservationParse =
	| { kind: 'valid', reservation: OebbExactReservationQuote | null }
	| { kind: 'invalid' }

interface OfferSection {
	section: Record<string, unknown>
	returnedLeg: OebbExactLegEvidence
}

const INVALID_PARSE: ReservationParse = { kind: 'invalid' }
const NO_RESERVATION: ReservationParse = { kind: 'valid', reservation: null }

const sectionMatchesLeg = (
	section: Record<string, unknown>,
	leg: OebbExactLegEvidence,
	context: OebbExactFareContext,
): boolean =>
	stringValue(objectValue(section.from)?.departure) === leg.departure &&
	stringValue(objectValue(section.to)?.arrival) === leg.arrival &&
	normalizedTrain(stringValue(section.rideNames) ?? '') === rideName(context.leg)

/** The single offer section of an offers payload, checked against the leg it was read for. */
export const exactOfferSection = (
	value: unknown,
	context: OebbExactFareContext,
	readLeg: (sections: readonly unknown[]) => OebbExactLegEvidence | null,
): OfferSection | null => {
	const root = objectValue(value)
	const returnedConnection = objectValue(root?.connection)
	if (root?.offerError !== false || !returnedConnection) {
		return null
	}
	const returnedLeg = readLeg(arrayValue(returnedConnection.sections))
	const offerSections = objectArray(root.offerSections)
	const section = offerSections.length === 1 ? offerSections[0] : null
	if (!returnedLeg || section?.id !== '0') {
		return null
	}
	return sectionMatchesLeg(section, returnedLeg, context) ? { section, returnedLeg } : null
}

const reservationPropertiesMatch = (properties: unknown, leg: OebbExactLegEvidence): boolean => {
	const validity = property(properties, 'VALIDITY')
	const rides = property(properties, 'RIDES')
	const note = property(properties, 'NOTE')
	if (!validity || !rides || !note) {
		return false
	}
	return validityNamesTimes(validity, leg) && textKey(rides).includes(rideName(leg)) &&
		/^valid only in combination with a ticket/i.test(englishText(note.text))
}

const reservationOfferMatches = (offer: Record<string, unknown>, leg: OebbExactLegEvidence): boolean =>
	offer.isSelected === false && emptyArray(offer.relevantReductions) &&
	emptyArray(offer.vehicleSpaces) && reservationPropertiesMatch(offer.properties, leg)

export const parsedReservationOnly = (
	value: unknown,
	leg: OebbExactLegEvidence,
): OebbReservationOnlyEvidence | null => {
	const root = objectValue(value)
	const second = objectArray(root?.offers).filter(offer => offer?.class === '2')
	const offer = second.length === 1 ? second[0] : null
	if (root?.isSelected !== false || !offer) {
		return null
	}
	const offerId = stringValue(offer.id)
	const amountEur = finiteNumber(offer.price)
	if (!offerId || !FARE_ID.test(offerId) || !positive(amountEur)) {
		return null
	}
	return reservationOfferMatches(offer, leg) ? { offerId, travelClass: 'second', amountEur } : null
}

const reservationOnlyResult = (
	value: unknown,
	leg: OebbExactLegEvidence,
	connectionId: string,
): ReservationParse => {
	const rootReservation = objectValue(value)
	const offers = rootReservation?.offers
	if (!rootReservation || !Array.isArray(offers)) {
		return INVALID_PARSE
	}
	if (offers.length === 0) {
		return NO_RESERVATION
	}
	const evidence = parsedReservationOnly(rootReservation, leg)
	return evidence
		? { kind: 'valid', reservation: { connectionId, leg, evidence } }
		: INVALID_PARSE
}

export const reservationFromOffers = (
	value: unknown,
	connection: ExactConnection,
	context: OebbExactFareContext,
): ReservationParse => {
	const offer = exactOfferSection(value, context, sections =>
		sections.length === 1 ? exactReturnedLeg(sections[0], context) : null)
	if (!offer) {
		return INVALID_PARSE
	}
	const reservationOnly = offer.section.reservationOnly
	if (reservationOnly === undefined || reservationOnly === null) {
		return NO_RESERVATION
	}
	return reservationOnlyResult(reservationOnly, offer.returnedLeg, connection.id)
}
