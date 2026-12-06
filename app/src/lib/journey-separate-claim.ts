// A delay caused by the Deutschlandticket feeder of a separately bought
// long-distance ticket. DB checks each ticket on its own (bahn.de FAQ
// "deutschlandticket-kombi-fv-dt", read 2026-12-05: "Entschaedigungsansprueche
// werden fuer jedes Ticket einzeln geprueft"), so the long-distance fare must
// not be the base of an estimate for a delay the feeder caused. Runner-safe.

import type { TrackedJourney, TrackedLeg } from './journeys.js'
import { isDeutschlandTicketLeg } from './separate-tickets.js'
import { allTravellersHaveDeutschlandTicket } from './types.js'

/**
 * - `feeder-late`: the feeder's recorded arrival came after the booked
 *   long-distance train had left, and the trip went on with another train.
 * - `cause-open`: the same trip, but the feeder's arrival was not recorded, so
 *   nobody can say which train caused the delay.
 */
export interface SeparateTicketDelay {
	kind: 'feeder-late' | 'cause-open'
	/** The feeder as travelled, with its recorded arrival. */
	feeder: TrackedLeg
	/** Minutes the feeder arrived late, when recorded. */
	feederDelayMin: number | null
	bookedOnward: TrackedLeg
	takenOnward: TrackedLeg | null
}

const ms = (iso: string): number => new Date(iso).getTime()

const sameTrain = (left: TrackedLeg, right: TrackedLeg): boolean =>
	left.line === right.line && left.departure === right.departure

/** Index of the first paid train that a covered train feeds, or -1. */
const contractCut = (legs: TrackedLeg[]): number =>
	legs.findIndex((leg, index) => index > 0 && !isDeutschlandTicketLeg(leg) && isDeutschlandTicketLeg(legs[index - 1]))

interface ContractCut {
	feeder: TrackedLeg
	feederAt: number
	bookedOnward: TrackedLeg
	takenOnward: TrackedLeg | null
}

/**
 * The booked change from a covered to a paid train, when the trip left the
 * booked chain right after the feeder; null when it rode on as booked.
 */
const leftChainAfterFeeder = (journey: TrackedJourney): ContractCut | null => {
	const booked = journey.bookedLegs ?? journey.legs
	const cut = contractCut(booked)
	const feederAt = cut < 0 ? -1 : journey.legs.findIndex(leg => sameTrain(leg, booked[cut - 1]))
	if (feederAt < 0) {
		return null
	}
	const takenOnward = journey.legs[feederAt + 1] ?? null
	const bookedOnward = booked[cut]
	return takenOnward !== null && sameTrain(takenOnward, bookedOnward)
		? null
		: { feeder: journey.legs[feederAt], feederAt, bookedOnward, takenOnward }
}

const delayOf = ({ feeder, bookedOnward, takenOnward }: ContractCut): SeparateTicketDelay | null => {
	if (feeder.actualArrival === null) {
		return { kind: 'cause-open', feeder, feederDelayMin: null, bookedOnward, takenOnward }
	}
	const feederDelayMin = Math.max(0, Math.round((ms(feeder.actualArrival) - ms(feeder.arrival)) / 60_000))
	return ms(feeder.actualArrival) > ms(bookedOnward.departure)
		? { kind: 'feeder-late', feeder, feederDelayMin, bookedOnward, takenOnward }
		: null
}

/**
 * Whether a recorded delay belongs to the feeder's ticket rather than the
 * long-distance one. Every condition must hold: all travellers saved the trip
 * with a Deutschlandticket, the booked chain changes from a covered to a paid
 * train, the fare was not taken from the search (a search for this connection
 * prices one through ticket), and the trip left the booked chain after the
 * feeder. Null otherwise, and the usual estimate applies.
 */
export const separateTicketDelay = (journey: TrackedJourney): SeparateTicketDelay | null => {
	const proven = allTravellersHaveDeutschlandTicket(journey.options?.travellers ?? []) && journey.fareSource !== 'search'
	const cut = proven ? leftChainAfterFeeder(journey) : null
	return cut === null ? null : delayOf(cut)
}

/** The paid ticket as the sentences name it: "ICE-Ticket", or "Fernverkehrsticket". */
export const paidTicketName = (leg: TrackedLeg): string => {
	const category = (leg.category ?? '').trim().toUpperCase()
	return ['ICE', 'IC', 'EC'].includes(category) ? `${category}-Ticket` : 'Fernverkehrsticket'
}

/** The one notification body for such a trip, without an amount. */
export const separateTicketNotificationBody = (delay: SeparateTicketDelay): string => (delay.kind === 'feeder-late'
	? `${delay.feeder.line} kam ${delay.feederDelayMin} min sp\u00e4ter in ${delay.feeder.to} an. ` +
		`Die DB pr\u00fcft Deutschlandticket und ${paidTicketName(delay.bookedOnward)} einzeln.`
	: `Ankunft des ${delay.feeder.line} nicht erfasst, die Ursache bleibt offen. Die Fakten liegen in Fahrten bereit.`)
