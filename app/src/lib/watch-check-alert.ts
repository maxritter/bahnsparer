// When a checked fare is worth a notification, and what that notification
// carries. Split out of watch-check.ts, which re-exports the public names; it
// runs in the Background Runner too, so no Intl, URL or DOM.

import { SIGNIFICANT_PRICE_GAP_RATIO, type BookingGuidance } from './booking-guidance.js'
import { euroCents } from './filters-format.js'
import type { OperatorPriceApproximation, OperatorTrip } from './operators.js'

/**
 * How far a fare must climb before it counts as the cheap contingent selling out.
 *
 * Relative rather than a euro amount, because a Sparpreis moves in buckets and
 * the buckets scale with the route: 5 EUR is a whole price step on a 19.90 fare
 * and a rounding difference on a 119 EUR one. At 20 % the measured 29.90 -> 69.90
 * fires and a different train happening to be cheapest does not.
 */
export const RISE_ALERT_RATIO = SIGNIFICANT_PRICE_GAP_RATIO

/**
 * How much cheaper the other operator has to be before it is worth waking
 * somebody up.
 *
 * A euro would be noise: the traveller would swap operator, seat comfort and
 * BahnCard validity to save less than a coffee, and after two such alerts they
 * stop reading the third. Five is the smallest gap that survived that test.
 */
export const OPERATOR_ALERT_MIN_SAVING = 5

export interface FareAlert {
	watchId: string
	route: string
	isoDay: string
	price: number
	/** Previous price for that day, when one was known. */
	previousPrice: number | null
	threshold: number | null
	/**
	 * Departure of the connection this price belongs to, when one is known.
	 *
	 * A day carries six time-of-day intervals and the traveller is rarely free
	 * across all of them. "27.99 EUR on Monday" that turns out to mean the 11:04
	 * is not wrong, it just answers a different question than the one the person
	 * with a 09:00 meeting asked - and after the second such alert they stop
	 * believing the third.
	 */
	departure: string | null
	/**
	 * Why this alert fired. A fare under the limit, a fare that merely got
	 * cheaper and a fare that climbed out of reach are three different pieces of
	 * news, and a notification that conflates them tells the traveller to buy
	 * when it only meant "keep watching".
	 */
	reason: 'threshold' | 'drop' | 'rise' | 'operator'
	/**
	 * The competing operator's fare and who runs it, on an operator alert only.
	 *
	 * The operator is carried rather than assumed: measured on one Berlin->Koeln
	 * day, half the bookable train itineraries Flix sells run under a partner
	 * brand, so a notification hardcoding "FlixTrain" would name the wrong
	 * company as often as the right one.
	 */
	operatorPrice: number | null
	operatorName: string | null
	operatorOriginalPrice?: { amount: number, currency: string }
	operatorApproximation?: { source: 'ECB', observedOn: string, unitsPerEuro: number }
	/**
	 * Expected occupancy of that same connection, 0-4, or null when DB has no
	 * forecast. Rides in the response the price came from, so it costs nothing.
	 */
	occupancy: number | null
	/**
	 * DB reports a MAJOR disruption for that connection.
	 *
	 * `HOCH` only. A NIEDRIG notice rides on every connection of a Bauarbeiten
	 * weekend and names lines the journey never touches, so honouring it would
	 * put a warning on every alert the app ever sends.
	 */
	disrupted: boolean
	/** Exact-day history context for the booking decision; never a forecast. */
	guidance?:
		| { kind: 'returned-low' }
		| { kind: 'above-prior-low', difference: number }
		| null
}

type StoredApproximation = { source: 'ECB', observedOn: string, unitsPerEuro: number }

/** The fields of a non-euro fare worth storing, and nothing else. */
export interface ForeignPrice {
	originalPrice?: { amount: number, currency: string }
	approximation?: StoredApproximation
}

const storedApproximation = (approximation: OperatorPriceApproximation): StoredApproximation => ({
	source: approximation.source,
	observedOn: approximation.observedOn,
	unitsPerEuro: approximation.unitsPerEuro,
})

/** A competing trip's original currency and conversion, when it has them. */
export const foreignPrice = (trip: OperatorTrip): ForeignPrice => ({
	...(trip.originalPrice ? { originalPrice: trip.originalPrice } : {}),
	...(trip.priceApproximation ? { approximation: storedApproximation(trip.priceApproximation) } : {}),
})

type OperatorAlertFields = Pick<FareAlert, 'operatorPrice' | 'operatorName' | 'operatorOriginalPrice' | 'operatorApproximation'>

/** The operator half of an alert: empty for a DB fare, filled for a competing trip. */
export const operatorAlertFields = (trip: OperatorTrip | null): OperatorAlertFields => {
	if (!trip) {
		return { operatorPrice: null, operatorName: null }
	}
	const { originalPrice, approximation } = foreignPrice(trip)
	return {
		operatorPrice: trip.price,
		operatorName: trip.operator,
		...(originalPrice ? { operatorOriginalPrice: originalPrice } : {}),
		...(approximation ? { operatorApproximation: approximation } : {}),
	}
}

/** The part of the booking guidance a notification may state. */
export const alertGuidance = (guidance: BookingGuidance | null): FareAlert['guidance'] => {
	if (guidance?.kind === 'returned-low') {
		return { kind: 'returned-low' }
	}
	if (guidance?.kind === 'above-prior-low') {
		return { kind: 'above-prior-low', difference: guidance.difference }
	}
	return null
}

/** True when `price` beats what was already announced, or nothing was. */
const isNewLow = (announced: number | undefined, price: number): boolean =>
	announced === undefined || price < announced

const isNewHigh = (announced: number | undefined, price: number): boolean =>
	announced === undefined || price > announced

export interface PriceAlertInput {
	isoDay: string
	price: number
	previousPrice: number | null
	threshold: number | null
	alertsOn: { everyLow: boolean, rises: boolean }
}

export interface AnnouncedPrices {
	notifiedPrices: Record<string, number>
	notifiedRises: Record<string, number>
}

const hasRisen = ({ price, previousPrice, alertsOn }: PriceAlertInput): boolean =>
	alertsOn.rises && previousPrice !== null && price >= previousPrice * RISE_ALERT_RATIO

/**
 * Which DB-fare alert one observed price earns, recording it as announced, or
 * null when it is not news.
 */
export const priceAlertReason = (input: PriceAlertInput, announced: AnnouncedPrices): FareAlert['reason'] | null => {
	const { isoDay, price, previousPrice, threshold, alertsOn } = input
	const announcedRise: number | undefined = announced.notifiedRises[isoDay]
	// One message per step up, not one per observation.
	if (hasRisen(input) && isNewHigh(announcedRise, price)) {
		announced.notifiedRises[isoDay] = price
		// Move the "already announced" mark up to the risen price, so the
		// fare coming back down is news again while the fare merely sitting
		// at its new height is not.
		announced.notifiedPrices[isoDay] = price
		// A price that just climbed is not also a new low, whatever the
		// limit happens to be.
		return 'rise'
	}

	const underThreshold = threshold !== null && euroCents(price) <= euroCents(threshold)
	// A limit is a statement about which prices are worth a message, so a
	// new low still above it is not one. Without a limit every new low is
	// exactly what the watch is for.
	//
	// A move is only news against a price we actually observed. On the first
	// run every day is "new", and alerting then would fire once per watched
	// day for nothing.
	const dropped = alertsOn.everyLow && previousPrice !== null && price < previousPrice
	// Only alert on a genuinely new low, so a fare that simply stays
	// below the threshold is not announced on every run.
	const announcedLow: number | undefined = announced.notifiedPrices[isoDay]
	if (!(underThreshold || dropped) || !isNewLow(announcedLow, price)) {
		return null
	}
	announced.notifiedPrices[isoDay] = price
	return underThreshold ? 'threshold' : 'drop'
}

/** What every alert of one watch shares. */
export type AlertBase = Pick<FareAlert, 'watchId' | 'route' | 'threshold'>

const operatorAlertFor = (
	base: AlertBase,
	isoDay: string,
	trip: OperatorTrip,
	dbPrice: number | undefined,
	notifiedFlix: Record<string, number>,
): FareAlert | null => {
	if (dbPrice === undefined || dbPrice - trip.price < OPERATOR_ALERT_MIN_SAVING) {
		return null
	}
	// One message per new best competing fare, not one per run.
	const already: number | undefined = notifiedFlix[isoDay]
	if (!isNewLow(already, trip.price)) {
		return null
	}
	notifiedFlix[isoDay] = trip.price
	return {
		...base,
		isoDay,
		price: dbPrice,
		previousPrice: null,
		departure: trip.departure,
		reason: 'operator',
		occupancy: null,
		disrupted: false,
		guidance: null,
		...operatorAlertFields(trip),
	}
}

/*
 * The competing-operator pass, separate from the DB alerts so a day can
 * report a DB drop AND a cheaper operator without one suppressing the
 * other - they are different pieces of news about the same day.
 *
 * Only days the DB half actually priced are considered: without a DB
 * fare there is no saving to state, and a provider price with
 * nothing to compare it to is not an alert, it is a fact.
 */
export const operatorAlerts = (
	base: AlertBase,
	altDays: Record<string, OperatorTrip>,
	knownPrices: Record<string, number>,
	notifiedFlix: Record<string, number>,
): FareAlert[] => Object.entries(altDays)
	.map(([isoDay, trip]) => {
		const dbPrice: number | undefined = knownPrices[isoDay]
		return operatorAlertFor(base, isoDay, trip, dbPrice, notifiedFlix)
	})
	.filter((alert): alert is FareAlert => alert !== null)
