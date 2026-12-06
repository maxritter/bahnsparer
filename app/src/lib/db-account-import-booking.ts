import type { JourneyBookingDetails, JourneyClaimStatus, TrackedJourney } from './journeys.js'
import { nestedObject, objectValue, stringValue, validIso } from './db-account-import-values.js'

type JsonObject = Record<string, unknown>

const TRAVEL_CLASSES = new Map<string, 'first' | 'second'>([
	['KLASSE_1', 'first'],
	['KLASSE_2', 'second'],
])

const RETURN_WORDING = /r(\u00fc|ue)ck/i

const travelClassOf = (raw: string | null): 'first' | 'second' | undefined =>
	raw === null ? undefined : TRAVEL_CLASSES.get(raw)

/*
 * DB's own wording for the direction is not documented, so it is mapped only
 * when it unambiguously says outbound or return - anything else stays
 * unknown rather than becoming a guessed label.
 */
const directionOf = (raw: string | null): 'outbound' | 'return' | undefined => {
	if (raw === null) {
		return undefined
	}
	if (RETURN_WORDING.test(raw)) {
		return 'return'
	}
	return /hin/i.test(raw) ? 'outbound' : undefined
}

const finiteNumber = (value: unknown): number | undefined =>
	typeof value === 'number' && Number.isFinite(value) ? value : undefined

/*
 * `fgrInfo` is DB's own passenger-rights answer for this order. It is far
 * stronger evidence than the app's delay-based estimate, and `antragIds`
 * is the only way to know a claim already exists - without it the app would
 * keep pushing a traveller toward a second submission.
 */
const claimOf = (fgr: JsonObject | null): JourneyClaimStatus | undefined => {
	if (!fgr) {
		return undefined
	}
	const claim: JourneyClaimStatus = {}
	if (typeof fgr.fgrMoeglich === 'boolean') {
		claim.possible = fgr.fgrMoeglich
	}
	if (Array.isArray(fgr.antragIds)) {
		claim.filedCount = fgr.antragIds.length
	}
	if (typeof fgr.mehrfacheinreichungPossible === 'boolean') {
		claim.multipleAllowed = fgr.mehrfacheinreichungPossible
	}
	return claim
}

/** Offer, class, party size and reservation, in DB's own field order. */
const ticketFacts = (reiseInfos: JsonObject): JourneyBookingDetails => {
	const facts: JourneyBookingDetails = {}
	const offerName = stringValue(reiseInfos.angebotsname)
	if (offerName) {
		facts.offerName = offerName
	}
	const travelClass = travelClassOf(stringValue(reiseInfos.klasse))
	if (travelClass) {
		facts.travelClass = travelClass
	}
	const travellers = Array.isArray(reiseInfos.reisendenInformation) ? reiseInfos.reisendenInformation.length : 0
	if (travellers > 0) {
		facts.travellerCount = travellers
	}
	if (Array.isArray(reiseInfos.reservierungen)) {
		facts.seatReservation = reiseInfos.reservierungen.length > 0
	}
	return facts
}

const orderFacts = (standardInfos: JsonObject | null): JourneyBookingDetails => {
	const facts: JourneyBookingDetails = {}
	const orderNumber = stringValue(standardInfos?.auftragsnummer)
	if (orderNumber) {
		facts.orderNumber = orderNumber
	}
	const validity = nestedObject(standardInfos, 'zeitlicheGueltigkeit')
	const validFrom = validIso(validity?.ersterGeltungszeitpunkt)
	if (validFrom) {
		facts.validFrom = validFrom
	}
	const validUntil = validIso(validity?.letzterGeltungszeitpunkt)
	if (validUntil) {
		facts.validUntil = validUntil
	}
	return facts
}

const travelFacts = (reiseInfos: JsonObject): JourneyBookingDetails => {
	const facts: JourneyBookingDetails = {}
	const direction = directionOf(stringValue(reiseInfos.fahrtrichtung))
	if (direction) {
		facts.direction = direction
	}
	const wheelchairSpaces = finiteNumber(
		nestedObject(reiseInfos, 'mobilitaetseingeschraenktereisendeInfo')?.anzahlRollstuehle,
	)
	if (wheelchairSpaces !== undefined) {
		facts.wheelchairSpaces = wheelchairSpaces
	}
	const claim = claimOf(nestedObject(reiseInfos, 'fgrInfo'))
	if (claim && Object.keys(claim).length > 0) {
		facts.claim = claim
	}
	return facts
}

export const bookingDetails = (document: unknown): Pick<TrackedJourney, 'bookedAt' | 'booking'> => {
	const reise = nestedObject(objectValue(document), 'reise')
	const standardInfos = nestedObject(reise, 'standardInfos')
	const reiseInfos = nestedObject(reise, 'reiseInfos') ?? {}
	const booking = { ...ticketFacts(reiseInfos), ...orderFacts(standardInfos), ...travelFacts(reiseInfos) }
	const details: Pick<TrackedJourney, 'bookedAt' | 'booking'> = {}
	const bookedIso = validIso(standardInfos?.buchungsdatum)
	if (bookedIso) {
		details.bookedAt = Date.parse(bookedIso)
	}
	if (Object.keys(booking).length > 0) {
		details.booking = booking
	}
	return details
}
