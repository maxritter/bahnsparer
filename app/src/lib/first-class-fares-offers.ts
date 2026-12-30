import { isChildOnlyOffer } from './db-offer-rules.js'
import type { FareOffer } from './types.js'

const hasValidPrice = (offer: FareOffer): boolean => Number.isFinite(offer.price) && offer.price >= 0

const isWholeOffer = (offer: FareOffer): boolean => !offer.partial && !offer.isBahnCardOffer

const isUsableOffer = (
	offer: FareOffer,
	firstClass: boolean,
	hasCard: boolean,
	allowChildOnly: boolean,
): boolean => {
	if (offer.firstClass !== firstClass || !isWholeOffer(offer) || offer.regionalEvidence?.explicitlyUnavailable) {
		return false
	}
	if (!allowChildOnly && isChildOnlyOffer(offer.name, offer.conditions)) {
		return false
	}
	const cardMatches = hasCard || offer.bahncardSaving === null
	return cardMatches && hasValidPrice(offer)
}

const usableOffers = (
	offers: FareOffer[],
	firstClass: boolean,
	hasCard: boolean,
	allowChildOnly: boolean,
): FareOffer[] =>
	offers.filter(offer => isUsableOffer(offer, firstClass, hasCard, allowChildOnly))

export const lowestNumber = (values: number[]): number | null =>
	values.reduce<number | null>((best, value) => (best === null ? value : Math.min(best, value)), null)

const lowestOfferPrice = (offers: FareOffer[]): number | null =>
	lowestNumber(offers.map(offer => offer.price))

const lowestUpgradeOffer = (offers: FareOffer[]): FareOffer | null =>
	offers.reduce<FareOffer | null>((best, offer) => (!best || offer.price < best.price ? offer : best), null)

const lowestCompletePrice = (offers: FareOffer[]): number | null =>
	lowestOfferPrice(offers.filter(offer => !offer.requiresSecondClassTicket))

export type VerifiedPrice = { complete: number | null, quotedPrice: number | null }

/**
 * Lowest complete first-class price: a whole first-class ticket, or a regional
 * upgrade plus its second-class base fare when no travel pass covers the base.
 */
export const resolveVerifiedPrice = async (
	listedPrice: number | null,
	offers: FareOffer[],
	hasCard: boolean,
	hasDeutschlandTicket: boolean,
	secondClassOffers: () => Promise<FareOffer[] | null>,
	{ allowChildOnly = false }: { allowChildOnly?: boolean } = {},
): Promise<VerifiedPrice> => {
	const fares = usableOffers(offers, true, hasCard, allowChildOnly)
	const complete = lowestCompletePrice(fares)
	const quotedPrice = complete ?? listedPrice
	const upgrade = lowestUpgradeOffer(fares.filter(offer => offer.requiresSecondClassTicket))
	if (!upgrade || hasDeutschlandTicket) {
		return { complete, quotedPrice }
	}

	// Existing travel passes need confirmed coverage, which the ordinary
	// day quote cannot establish. The opened-day D-Ticket path owns that.
	const included = usableOffers(offers, false, hasCard, allowChildOnly)
		.filter(offer => !offer.requiresSecondClassTicket)
	const baseOffers = included.length
		? included
		: usableOffers(await secondClassOffers() ?? [], false, hasCard, allowChildOnly)
	const base = lowestCompletePrice(baseOffers)
	if (base === null) {
		return { complete, quotedPrice }
	}

	const total = Math.round((upgrade.price + base) * 100) / 100
	if (complete === null || total < complete) {
		return { complete: total, quotedPrice: upgrade.price }
	}
	return { complete, quotedPrice }
}
