import { type Connection, type FareOffer } from '../lib/types.js'
import type { Async } from './TripPanels.js'

/** Two fares closer than this are the same amount. */
export const SAME_PRICE_TOLERANCE = 0.01

/** An offer the traveller's party can buy as it stands, in either class. */
const isPurchasableOffer = (offer: FareOffer, hasBahnCard: boolean): boolean =>
	!offer.partial && !offer.isBahnCardOffer && (hasBahnCard || offer.bahncardSaving === null)

/** A whole ticket in one class: purchasable and not only a supplement. */
const isWholeTicketIn = (offer: FareOffer, firstClass: boolean, hasBahnCard: boolean): boolean =>
	offer.firstClass === firstClass && isPurchasableOffer(offer, hasBahnCard) && !offer.requiresSecondClassTicket

const samePrice = (left: number, right: number): boolean => Math.abs(left - right) < SAME_PRICE_TOLERANCE

/**
 * Whether this row's price buys a ticket or only the upgrade to first class.
 *
 * Null while the ladder is loading, after it failed, and when the ladder
 * describes a different fare than the one on the row - an unproven "this is only
 * a supplement" is as wrong as the silence it would replace, so the row states
 * neither until the answer is in.
 */
const matchingFirstClassOffer = (
	ladder: Async<FareOffer[]> | undefined,
	connection: Connection,
	hasBahnCard: boolean,
): FareOffer | null => {
	const quoted = connection.fareQuotedPrice ?? connection.price
	if (ladder?.kind !== 'ready' || quoted === null) {
		return null
	}
	const matches = ladder.value
		.filter(offer => offer.firstClass && isPurchasableOffer(offer, hasBahnCard) && samePrice(offer.price, quoted))
		.sort((left, right) => hasBahnCard
			? Number(right.bahncardSaving !== null) - Number(left.bahncardSaving !== null)
			: 0)
	return matches[0] ?? null
}

export const upgradeOnlyFrom = (
	ladder: Async<FareOffer[]> | undefined,
	connection: Connection,
	hasBahnCard: boolean,
): boolean | null => matchingFirstClassOffer(ladder, connection, hasBahnCard)?.requiresSecondClassTicket ?? null

export const upgradeOfferFrom = (
	ladder: Async<FareOffer[]> | undefined,
	connection: Connection,
	hasBahnCard: boolean,
): FareOffer | null => {
	const offer = matchingFirstClassOffer(ladder, connection, hasBahnCard)
	return offer?.requiresSecondClassTicket ? offer : null
}

const cheapestPrice = (offers: FareOffer[]): number | null =>
	offers.reduce<number | null>((low, offer) => (low === null || offer.price < low ? offer.price : low), null)

/** The cheapest whole ticket in one class, as the row's price anchor understands "price". */
export const cheapestCompleteFare = (offers: FareOffer[], firstClass: boolean, hasBahnCard: boolean): number | null =>
	cheapestPrice(offers.filter(offer => isWholeTicketIn(offer, firstClass, hasBahnCard)))

/**
 * The cheapest whole Flexpreis in one class, or null when DB sells none for
 * this train - a Play reviewer (1.16.2) wanted the day's cheapest flexible
 * ticket, which the Sparpreis anchor cannot show.
 */
export const flexpreisOf = (offers: FareOffer[], firstClass: boolean, hasBahnCard: boolean): number | null =>
	cheapestPrice(offers.filter(offer => /flexpreis/i.test(offer.name) && isWholeTicketIn(offer, firstClass, hasBahnCard)))

export const cheapestCompleteSecondClassFare = (offers: FareOffer[], hasBahnCard: boolean): number | null =>
	cheapestCompleteFare(offers, false, hasBahnCard)

/** The included second-class fare a ready ladder already names, if any. */
export const includedSecondClassFare = (
	ladder: Async<FareOffer[]> | undefined,
	hasBahnCard: boolean,
): number | null => (ladder?.kind === 'ready' ? cheapestCompleteSecondClassFare(ladder.value, hasBahnCard) : null)

/** A loaded base fare, or null while it is unknown. */
export const readyValue = (state: Async<number> | undefined): number | null =>
	(state?.kind === 'ready' ? state.value : null)

/**
 * What a first-class upgrade costs in total: the supplement alone on a
 * Deutschlandticket, the supplement plus a second-class ticket otherwise, and
 * unknown while that ticket is.
 */
export const upgradeTotal = (offer: FareOffer, usesDeutschlandTicket: boolean, basePrice: number | null): number | null => {
	if (usesDeutschlandTicket) {
		return offer.price
	}
	return basePrice === null ? null : offer.price + basePrice
}

/** A fare request's answer: a price, or DB selling no whole ticket. */
export const pricedState = (price: number | null): Async<number> =>
	(price === null ? { kind: 'none' } : { kind: 'ready', value: price })

/** Not answered yet: never asked, or asked and waiting. */
export const isPending = (state: Async<unknown>): boolean => state.kind === 'idle' || state.kind === 'loading'

export const withoutKey = <T>(record: Record<string, T>, key: string): Record<string, T> => {
	const next = { ...record }
	delete next[key]
	return next
}

/** The row at the upgrade's total price once that total is known. */
export const withUpgradeTotal = (
	connection: Connection | null,
	offer: FareOffer | null,
	usesDeutschlandTicket: boolean,
	basePrice: number | null,
): Connection | null => {
	if (!connection || !offer || usesDeutschlandTicket || basePrice === null) {
		return connection
	}
	return { ...connection, price: offer.price + basePrice }
}

/** Both priced, and the first dearer than the second. */
export const costsMoreThan = (left: Connection | null, right: Connection | null): boolean =>
	typeof left?.price === 'number' && typeof right?.price === 'number' && left.price > right.price

export const verifiedOrNextCompleteFirstClass = (
	candidates: Connection[],
	ladders: Record<string, Async<FareOffer[]>>,
	keyOf: (connection: Connection) => string,
	hasBahnCard: boolean,
): { verified: Connection | null, next: Connection | null } => {
	for (const candidate of candidates) {
		const state = ladders[keyOf(candidate)]
		if (upgradeOnlyFrom(state, candidate, hasBahnCard) === false) {
			return { verified: candidate, next: null }
		}
		if (!state || state.kind === 'loading') {
			return { verified: null, next: state ? null : candidate }
		}
	}
	return { verified: null, next: null }
}
