// What one journey saved - the one number only this app can put on a trip.
//
// ⛔ Read `watchOverviewStats` in `product-stats.ts` before changing anything
// here. It states the standing rule: "A lower observed price is not a saving:
// the app cannot know whether either fare was booked. Surfaces must call this a
// price drop, never money saved." That rule is not relaxed by this file - this
// is the one case it does not cover.
//
// The difference is `farePaidEur`. A price drop between two observations is two
// prices and no purchase; a saving here is a price the app RECORDED for that
// travel day against a complete selected-connection fare or a later manual
// correction. Take that journey fare away and this must go back to being a
// price drop.
//
// Two absences, and neither may collapse into zero: no known fare is not a
// free journey, and no price series for that day is not a journey that saved
// nothing. Both return null.

import type { TrackedJourney } from './journeys.js'
import type { Watch } from './types.js'

/** What one journey saved, against a price this app actually recorded. */
export interface JourneySaving {
	paidEur: number
	/**
	 * The HIGHEST price observed for this travel day.
	 *
	 * The highest rather than the first: the series is a step function of real
	 * fares (`watch-history.ts`), and the honest baseline is the worst the
	 * traveller would have paid had they booked while watching, not whichever
	 * point happens to sit at the start of the array.
	 */
	baselineEur: number
	/** When that baseline was observed, epoch ms. A figure never travels alone. */
	baselineAt: number
	/** `baseline - paid`, floored at zero. */
	savedEur: number
}

/** The ISO travel day a journey departs on, in the departure's own offset. */
const travelDay = (journey: TrackedJourney): string => journey.legs[0].departure.slice(0, 10)

/** Key-order-independent equality, so two equal queries built by different code paths match. */
const stable = (value: unknown): string => JSON.stringify(value, (_key, inner: unknown) => {
	if (typeof inner !== 'object' || inner === null || Array.isArray(inner)) {
		return inner
	}
	const record = inner as Record<string, unknown>
	return Object.fromEntries(Object.keys(record).sort((a, b) => a.localeCompare(b)).map(key => [key, record[key]]))
})

/**
 * Whether this watch priced the same QUESTION the journey answers.
 *
 * Route is matched on `extId` - the EVA number - because that is the one
 * identifier both sides carry. A watch stores a `Station`, whose `id` is the
 * Vendo location string with its volatile suffix (`bahnsparer-db-api.md`); a
 * tracked leg only ever kept the EVA.
 *
 * ⛔ The route is NOT enough, and matching on it alone was a real defect: a
 * first-class watch observing 189.99 supplied the baseline for a second-class
 * journey paid at 49.99 and reported 140 EUR saved. Same for a two-adult watch
 * against a solo trip, or a watch carrying a BahnCard the journey did not use.
 * `mergeConfigs` sets the precedent - its `sameQuery` treats a stored price as
 * belonging to the query that found it, and a price found under other options
 * is a different number about a different journey.
 *
 * A journey with no recorded `options` (written before that field existed)
 * therefore gets NO baseline. An unknown query cannot be matched, and the
 * absence must not resolve to a wrong figure.
 */
const sameQuery = (watch: Watch, journey: TrackedJourney): boolean => {
	const first = journey.legs[0]
	const last = journey.legs.at(-1)
	if (!last || watch.origin.extId !== first.fromExtId) {
		return false
	}
	if (watch.destination.extId !== last.toExtId) {
		return false
	}
	if (!journey.options) {
		return false
	}
	return stable(watch.options) === stable(journey.options)
}

interface Baseline { price: number, at: number }

/** The highest same-query price for the travel day observed at or before the journey was recorded. */
const highestBaseline = (journey: TrackedJourney, watches: Watch[]): Baseline | null => {
	const day = travelDay(journey)
	const recordedAt = journey.bookedAt ?? journey.createdAt
	let best: Baseline | null = null
	for (const watch of watches.filter(candidate => sameQuery(candidate, journey))) {
		for (const point of watch.observations?.[day] ?? []) {
			if (point.at <= recordedAt && (best === null || point.price > best.price)) {
				best = { price: point.price, at: point.at }
			}
		}
	}
	return best
}

/**
 * What this journey saved against the app's own record of that day, or null.
 *
 * Null in two different situations that must both stay null: no fare is known,
 * and no watch priced that day under the same query.
 * Neither is a saving of zero - a zero here would claim a measurement that was
 * never made.
 *
 * ⛔ Only prices observed at or BEFORE `bookedAt ?? createdAt` count. A Sparpreis
 * contingent usually sells out as the day approaches, so the highest price
 * ever seen for a travel day is typically a LATE one - taking it made the
 * normal case overstate: a fare recorded at 49.99 in June against a 199.99
 * Flexpreis that appeared in July reported 150 EUR "saved" the traveller could
 * never have avoided. A baseline has to be a price they could still have
 * booked instead, which is one from before they recorded the journey.
 *
 * A DB-account journey carries its real booking time. Older and manually added
 * records fall back to `createdAt`, the moment the app learned about the trip;
 * unknown timing never becomes a fabricated earlier purchase date.
 */
export const journeySaving = (
	journey: TrackedJourney, watches: Watch[],
): JourneySaving | null => {
	const paid = journey.farePaidEur
	if (paid === null) {
		return null
	}

	const best = highestBaseline(journey, watches)
	if (best === null) {
		return null
	}

	return {
		paidEur: paid,
		baselineEur: best.price,
		baselineAt: best.at,
		// Floored at zero: a fare above everything the app saw means the traveller
		// bought a different product (a flexible ticket, another class), not that
		// they lost money against a Sparpreis they never held.
		savedEur: Math.max(0, best.price - paid),
	}
}
