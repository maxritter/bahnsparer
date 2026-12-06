// The same tariff in the other class. Split from filters.ts, which re-exports
// it.

import type { FareOffer } from './types.js'

/**
 * The same tariff in the other class, and what the change costs.
 *
 * One recon response carries both classes - measured, Super Sparpreis 75.99 in
 * 2nd against 99.99 in 1st - so this is arithmetic on data already on screen.
 * Asking the same question through the search options flips `klasse`, which
 * changes the cache key and spends a fresh 28-request scan on a number the app
 * is already holding.
 *
 * Three rules, each one a way of quoting a price that is not real:
 *
 * - The SAME tariff on both sides. "Cheapest of the other class" would compare
 *   a Sparpreis against a Super Sparpreis and understate the upgrade, because
 *   the two are different products with different conditions.
 * - Never a partial fare. A gap between a whole journey and part of one is not
 *   a number anybody can act on (`bahnsparer-db-api.md`).
 * - Never a BahnCard product. Card-discounted fares apply only to holders;
 *   a comparison without a card uses the regular fare.
 */
export interface ClassDelta {
	name: string
	price: number
	/** Positive when the other class costs more. */
	difference: number
	firstClass: boolean
}

export const otherClassDelta = (offers: FareOffer[], firstClass: boolean, hasBahnCard = false): ClassDelta | null => {
	const real = offers.filter(offer =>
		!offer.isBahnCardOffer && (hasBahnCard || offer.bahncardSaving === null) && !offer.partial)
	const here = real
		.filter(offer => offer.firstClass === firstClass)
		.reduce<FareOffer | null>((best, offer) => (best === null || offer.price < best.price ? offer : best), null)
	if (!here) {
		return null
	}

	const there = real
		.filter(offer => offer.firstClass !== firstClass && offer.name === here.name)
		.reduce<FareOffer | null>((best, offer) => (best === null || offer.price < best.price ? offer : best), null)
	if (!there) {
		return null
	}

	return {
		name: there.name,
		price: there.price,
		difference: there.price - here.price,
		firstClass: there.firstClass,
	}
}
