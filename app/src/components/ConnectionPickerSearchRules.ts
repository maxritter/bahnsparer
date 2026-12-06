import { samePhysicalConnection } from '../lib/dticket.js'
import type { ExistingTicket } from '../lib/journeys.js'
import { recommendConnection, recommendExistingTicketConnection } from '../lib/recommend.js'
import type { Connection } from '../lib/types.js'
import { byPriceThenDuration, isCompletelyPriced } from './ConnectionPickerChoice.js'
import type { LadderFare } from './ConnectionPickerLadderFare.js'
import { usesLongDistanceTrain } from './ConnectionPickerMatching.js'

export type Recommendation = ReturnType<typeof recommendConnection>

/** An existing ticket's pick, in the shape the rows and marks read. */
export const existingTicketRecommendation = (
	candidates: Connection[],
	scoreOf: (connection: Connection) => number | null,
): Recommendation => {
	const answer = recommendExistingTicketConnection(candidates, scoreOf)
	return answer ? {
		connection: answer.connection,
		cheapest: answer.baseline,
		reason: answer.reason,
	} : null
}

/** The pick among `candidates`, by the existing ticket's rule when the traveller holds one. */
export const recommendFor = (
	existingTicket: ExistingTicket | undefined,
	candidates: Connection[],
	scoreValueOf: (connection: Connection) => number | null,
): Recommendation => (existingTicket
	? existingTicketRecommendation(candidates, scoreValueOf)
	: recommendConnection(candidates, scoreValueOf))

export const NO_FARE: LadderFare = { verification: null, upgradeOffer: null, usesDeutschlandTicket: false, basePrice: null }

/** What a first-class search's top fare turned out to be, and the complete fare that may stand in for it. */
export interface SearchVerification {
	firstClass: boolean
	primary: Connection | null
	verification: boolean | null
	primaryPrice: number | null
	longDistanceVerified: Connection | null
}

/** In a first-class search with an upgrade at the top, only proven totals have a price. */
const upgradeSearchPrice = (connection: Connection, primary: Connection, state: SearchVerification): number | null => {
	if (samePhysicalConnection(connection, primary)) {
		return state.primaryPrice
	}
	const verified = state.longDistanceVerified
	return verified && samePhysicalConnection(connection, verified) ? verified.price : null
}

/** The price a row ranks and compares by, once the search's top fare is proven. */
export const searchPriceOf = (connection: Connection, state: SearchVerification): number | null => {
	if (!state.firstClass || !state.primary) {
		return connection.price
	}
	if (state.verification === false) {
		return connection.firstClassFareChecked === false ? null : connection.price
	}
	return state.verification === true ? upgradeSearchPrice(connection, state.primary, state) : null
}

/**
 * The connections the recommendation may choose from. A first-class fare is
 * not a second-class answer, and in a first-class search an unproven upgrade at
 * the top holds the pick back until its ladder answers.
 */
export const recommendationCandidates = (
	all: Connection[],
	firstClass: boolean,
	primary: Connection | null,
	primaryLadderReady: boolean,
	state: SearchVerification,
): Connection[] => {
	// A first-class fare is not a second-class answer, so it may not win the
	// second-class recommendation: the NRW upgrade at 12,90 EUR against
	// 17,99 EUR would take the "Guenstigste" chip and leave the comparison row
	// comparing that fare against itself. Broader than `shownAsComparison` on
	// purpose - the chip is a claim about the searched class, whichever first-
	// class fare is standing in front of it.
	const rankable = all.filter(candidate =>
		!(candidate.firstClass === true && !firstClass) && candidate.firstClassFareChecked !== false)
	if (!firstClass || !primary) {
		return rankable
	}
	if (!primaryLadderReady || state.verification === null) {
		return []
	}
	return state.verification === false ? rankable : provenCandidates(primary, state)
}

/** The upgrade at its proven total and the complete fare that may replace it. */
const provenCandidates = (primary: Connection, state: SearchVerification): Connection[] => {
	const candidates: Connection[] = []
	if (state.primaryPrice !== null) {
		candidates.push({ ...primary, price: state.primaryPrice })
	}
	if (state.longDistanceVerified) {
		candidates.push(state.longDistanceVerified)
	}
	return candidates
}

/** The day's pick before a first-class upgrade is proven. */
export const rawRecommendation = (
	existingTicket: ExistingTicket | undefined,
	all: Connection[],
	pricedAll: Array<Connection & { price: number }>,
	usable: (connection: { departure: string }) => boolean,
	scoreValueOf: (connection: Connection) => number | null,
): Recommendation => {
	if (existingTicket) {
		return existingTicketRecommendation(all.filter(usable), scoreValueOf)
	}
	const complete = pricedAll.filter(candidate => usable(candidate) && candidate.firstClassFareChecked !== false)
	// Restored supplements keep their warning reachable, but cannot displace
	// the complete ticket the automatic calendar pass already established.
	return recommendConnection(complete.length ? complete : pricedAll.filter(usable), scoreValueOf)
}

/** The complete long-distance fares that may replace an upgrade at the top, cheapest first. */
export const longDistanceAlternatives = (all: Connection[], primary: Connection): Connection[] =>
	all.filter(connection =>
		isCompletelyPriced(connection) && !samePhysicalConnection(connection, primary) &&
		usesLongDistanceTrain(connection))
		.sort(byPriceThenDuration)
