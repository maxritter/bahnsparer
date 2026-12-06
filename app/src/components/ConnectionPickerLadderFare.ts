import type { Connection, FareInterval, FareOffer } from '../lib/types.js'
import { connectionKey } from './ConnectionPickerChoice.js'
import { coveredOnDay } from './ConnectionPickerDticket.js'
import {
	includedSecondClassFare, readyValue, upgradeOfferFrom, upgradeOnlyFrom, upgradeTotal,
} from './ConnectionPickerFares.js'
import type { FareStates, Ladders } from './ConnectionPickerLadders.js'

/** What the picker knows about fares beyond the day response: ladders, base fares and the party's tickets. */
export interface FareContext {
	ladders: Ladders
	upgradeBaseFares: FareStates
	hasBahnCard: boolean
	allDeutschlandTicket: boolean
	listIntervals: FareInterval[]
}

/**
 * An upgrade whose base the traveller already holds: every traveller owns a
 * Deutschlandticket, the supplement accepts it and the probe confirmed the train.
 */
export const ridesOnDeutschlandTicket = (
	offer: FareOffer | null,
	connection: Connection,
	context: Pick<FareContext, 'allDeutschlandTicket' | 'listIntervals'>,
): boolean =>
	offer !== null && context.allDeutschlandTicket && offer.acceptsDeutschlandTicketAsBase === true &&
	coveredOnDay(context.listIntervals, connection)

/** One connection's fare as its own ladder proves it. */
export interface LadderFare {
	/** True for an upgrade, false for a whole ticket, null while unproven. */
	verification: boolean | null
	upgradeOffer: FareOffer | null
	usesDeutschlandTicket: boolean
	basePrice: number | null
}

/**
 * Only ever from THIS connection's own ladder. A price shared with a proven
 * upgrade is not proof of one - DB may sell a genuine ticket for the same
 * amount - so an unchecked connection says nothing rather than guessing.
 */
export const ladderFare = (connection: Connection, context: FareContext): LadderFare => {
	const key = connectionKey(connection)
	const ladder = context.ladders[key]
	const verification = upgradeOnlyFrom(ladder, connection, context.hasBahnCard)
	const upgradeOffer = verification === true ? upgradeOfferFrom(ladder, connection, context.hasBahnCard) : null
	return {
		verification,
		upgradeOffer,
		usesDeutschlandTicket: ridesOnDeutschlandTicket(upgradeOffer, connection, context),
		basePrice: includedSecondClassFare(ladder, context.hasBahnCard) ?? readyValue(context.upgradeBaseFares[key]),
	}
}

/** The upgrade's total once known; a proven whole ticket keeps `wholeTicketPrice`. */
export const ladderTotal = (fare: LadderFare, wholeTicketPrice: number | null): number | null =>
	fare.upgradeOffer === null
		? wholeTicketPrice
		: upgradeTotal(fare.upgradeOffer, fare.usesDeutschlandTicket, fare.basePrice)
