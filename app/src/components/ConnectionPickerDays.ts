import { hasFlixLeg } from '../lib/flix-db-fares.js'
import type { Connection, FareInterval, Leg } from '../lib/types.js'
import type { Async } from './TripPanels.js'

/** Whether a departure falls inside the picked time-of-day window. */
export const inWindow = (connection: Connection, window: FareInterval | null): boolean =>
	window === null ||
	(connection.departure >= window.from && connection.departure < window.to)

const fareClassDigit = (connection: Connection): string => (connection.firstClass === true ? '1' : '2')

/**
 * The key under which a journey DB listed without a fare waits for its price.
 *
 * DB answers some journeys - night trains above all - with no `abPreis` in the
 * day response and prices them only through `angebote/recon` (measured
 * 2026-09-07, Stuttgart Hbf -> Zagreb, EN 40237: no fare in the 19-24
 * interval, 49,90 from recon). The recon token is the identity, the class the
 * fare is asked in. A Deutschlandticket row has its own pricing path.
 */
export const deferredFareKey = (connection: Connection): string | null => {
	if (connection.price !== null || connection.deutschlandTicketCovered === true || !connection.refreshToken ||
		hasFlixLeg(connection)) {
		return null
	}
	return `${connection.refreshToken}|${fareClassDigit(connection)}`
}

const withDeferredFare = (connection: Connection, state: Async<number> | undefined): Connection => {
	if (state?.kind === 'ready') {
		return { ...connection, price: state.value }
	}
	if (state?.kind === 'none' || state?.kind === 'error') {
		return connection
	}
	return { ...connection, pricePending: true }
}

/**
 * The day's intervals with every deferred fare in the state it is in: priced
 * once recon answered, pending while it is asked, and left unpriced - which the
 * filters then hide - once DB had no whole ticket for it.
 */
export const withDeferredFares = (
	intervals: FareInterval[],
	fares: Record<string, Async<number>>,
): FareInterval[] => intervals.map(interval => {
	let changed = false
	const connections = interval.connections.map(connection => {
		const key = deferredFareKey(connection)
		if (key === null) {
			return connection
		}
		changed = true
		return withDeferredFare(connection, fares[key])
	})
	return changed ? { ...interval, connections } : interval
})

/** A first-class row whose total the calendar could not confirm keeps its quoted amount. */
export const hasCheckedQuote = (connection: Connection): boolean =>
	connection.firstClassFareChecked === true && connection.fareQuotedPrice !== undefined

/** The lowest transfer probability across the changes, 1 for a direct train. */
export const weakestTransfer = (probabilities: Array<number | null>): number | null => {
	let value: number | null = probabilities.length > 0 ? 1 : null
	for (const probability of probabilities) {
		if (probability === null) {
			return null
		}
		value = Math.min(value ?? probability, probability)
	}
	return value
}

/**
 * The list's own answer to a missed change (2026-09-05 audit, 6b): the
 * earliest train in this day's list leaving the change station after the
 * booked one, and when that connection arrives. No request - every row here
 * is already loaded.
 */
export const earliestOnward = (
	connections: Connection[],
	station: string,
	afterDeparture: string,
): { departure: string, arrival: string } | null => {
	let best: { departure: string, arrival: string } | null = null
	for (const candidate of connections) {
		for (const leg of candidate.legs) {
			if (leavesAfter(leg, station, afterDeparture) && (!best || leg.departure < best.departure)) {
				best = { departure: leg.departure, arrival: candidate.arrival }
			}
		}
	}
	return best
}

const leavesAfter = (leg: Leg, station: string, afterDeparture: string): boolean =>
	leg.product !== 'WALK' && leg.from === station && leg.departure > afterDeparture
