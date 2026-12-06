// Round trips, priced as two Sparpreise.
//
// DB sells a return as two independent one-way tickets, so the cheapest round
// trip is NOT "cheapest outbound day plus cheapest return day" - the return has
// to leave after the outbound, and those two dates rarely line up on their own.
// The pairing below is arithmetic over cells both directions already scanned,
// so it costs no requests.
//
// It used to carry a stay window ("2-3 Naechte") on top. That control asked the
// same question twice: a traveller who can say "two or three nights" can say it
// far more precisely as the days the return may leave, which is what the search
// form now asks for directly. The only rule left here is the one arithmetic
// cannot drop - you cannot come back before you left.

import { daysBetween } from './calendar.js'
import type { CalendarCell } from './types.js'

export interface TripPair {
	outboundDay: string
	inboundDay: string
	outboundPrice: number
	inboundPrice: number
	total: number
	/** Nights away. 0 means a same-day return. */
	nights: number
}

export interface PairOptions {
	/**
	 * How many alternatives to return, or all of them when absent.
	 *
	 * Uncapped by default because the list is a COMPARISON: a traveller who
	 * searched four flexible weeks in both directions spent 56 requests to ask
	 * exactly this, and the answer is already in memory. One row per outbound day
	 * keeps that honest without turning into a 28-by-28 grid of near-duplicates.
	 */
	limit?: number
	/**
	 * An exact departure day, for a traveller who already has one.
	 *
	 * A named date is an instruction rather than a preference: a fixed-date
	 * search scans three days either side for comparison, and without this pin
	 * the panel would answer with whichever of those fourteen combinations is
	 * cheapest - a trip nobody asked about, presented as theirs.
	 */
	outboundDay?: string
	/** An exact return day. */
	inboundDay?: string
}

interface PricedDay {
	isoDay: string
	price: number
}

const pricedDays = (cells: CalendarCell[]): PricedDay[] => {
	const days: PricedDay[] = []
	for (const cell of cells) {
		if (cell.past || typeof cell.price !== 'number') {
			continue
		}
		days.push({ isoDay: cell.isoDay, price: cell.price })
	}
	return days
}

/**
 * Cheapest round trips over the two scanned directions, at most one per outbound
 * day so the list offers genuinely different journeys rather than the same
 * departure paired with five adjacent returns.
 */
export const bestTripPairs = (
	outbound: CalendarCell[],
	inbound: CalendarCell[],
	{ limit, outboundDay, inboundDay }: PairOptions = {},
): TripPair[] => {
	const onDay = (day: string | undefined) =>
		(entry: { isoDay: string }) => day === undefined || entry.isoDay === day

	const departures = pricedDays(outbound).filter(onDay(outboundDay))
	const returns = pricedDays(inbound).filter(onDay(inboundDay))
	if (departures.length === 0 || returns.length === 0) {
		return []
	}

	const best: TripPair[] = []
	for (const out of departures) {
		const match = cheapestReturnFor(out, returns)
		if (match) {
			best.push(match)
		}
	}

	best.sort((a, b) => (a.total - b.total) || a.outboundDay.localeCompare(b.outboundDay))
	return limit === undefined ? best : best.slice(0, Math.max(1, limit))
}

const cheapestReturnFor = (out: PricedDay, returns: PricedDay[]): TripPair | null => {
	let match: TripPair | null = null
	for (const back of returns) {
		const nights = daysBetween(out.isoDay, back.isoDay)
		// Coming back before leaving is never a trip.
		if (nights < 0) {
			continue
		}
		const total = out.price + back.price
		if (match === null || total < match.total) {
			match = {
				outboundDay: out.isoDay,
				inboundDay: back.isoDay,
				outboundPrice: out.price,
				inboundPrice: back.price,
				total,
				nights,
			}
		}
	}
	return match
}

/**
 * What the two individually cheapest days would cost, ignoring the order they
 * fall in. Equal to the best pair on most searches; it differs exactly when the
 * cheapest return day lies before the cheapest outbound day, which is the one
 * case where "just book the two cheapest days" is not a trip anyone can take.
 */
export const naiveTotal = (outbound: CalendarCell[], inbound: CalendarCell[]): number | null => {
	const outs = pricedDays(outbound)
	const backs = pricedDays(inbound)
	if (outs.length === 0 || backs.length === 0) {
		return null
	}
	const cheapestOut = Math.min(...outs.map(day => day.price))
	const cheapestBack = Math.min(...backs.map(day => day.price))
	return cheapestOut + cheapestBack
}
