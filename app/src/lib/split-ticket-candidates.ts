// Which stops of a connection a split-ticket scan may price, and in what order
// the fixed request budget is spent on them. Free: no request is made here.

import { markBorders, markProductTransitions } from './split-ticket-priority.js'
import type { Connection, Stopover } from './types.js'

// Four split candidates -> six nodes -> C(6,2) - 1 = 14 priced pairs, comparable
// to the old single-split scan's 12 requests, but now feeding the full DP.
export const DEFAULT_MAX_CANDIDATES = 4

/** A stopover the journey could be split at. */
export interface SplitStop extends Stopover {
	/**
	 * The original journey already changes trains here. Such a split needs no
	 * same-train argument at all, which is why the budget goes to these first.
	 */
	transfer: boolean
	/** Country boundary or regional/long-distance transition. */
	deutschlandTicketPriority: boolean
	internationalBoundary?: boolean
}

/** A split stop with both of its through times known. */
export type TimedSplitStop = SplitStop & { arrival: string, departure: string }

/**
 * Stops the journey passes, with a change's two records folded into one.
 *
 * DB lists a change twice: the arriving leg's last stop carries only an arrival,
 * the departing leg's first stop only the onward departure. Read separately,
 * neither half has both times - so the change, the one split point that needs no
 * same-train proof, would be dropped. Only ADJACENT records are folded: a train
 * that returns to a station later in the journey is not a change, and pairing
 * the first arrival with the second departure would leave the stretch between
 * them covered by neither ticket.
 */
const mergeStops = (stopovers: Stopover[]): SplitStop[] => {
	const stops: SplitStop[] = []
	for (const stop of stopovers) {
		if (!stop.id) {
			continue
		}
		const previous = stops.at(-1)
		if (previous?.id === stop.id) {
			previous.arrival = previous.arrival ?? stop.arrival
			previous.departure = stop.departure ?? previous.departure
			previous.transfer = true
			continue
		}
		stops.push({ ...stop, transfer: false, deutschlandTicketPriority: false })
	}
	return stops
}

/** `count` entries spread evenly across `list`, both ends kept. */
const spread = <T>(list: T[], count: number): T[] => {
	if (count <= 0) {
		return []
	}
	if (list.length <= count) {
		return list
	}
	if (count === 1) {
		return [list[0]]
	}
	const step = (list.length - 1) / (count - 1)
	return Array.from({ length: count }, (_, index) => list[Math.round(index * step)])
}

const isPriorityThroughStop = (stop: SplitStop): boolean =>
	!stop.transfer && (stop.internationalBoundary === true || stop.deutschlandTicketPriority)

/**
 * Which stops get the request budget. Changes come first - a split there is
 * always usable, and DB prices the two halves independently anyway - then the
 * remaining through-stops evenly spread, so a long route is sampled across its
 * length rather than only near the origin.
 */
export const pickStops = <T extends SplitStop>(stops: T[], max: number): T[] => {
	if (stops.length <= max) {
		return stops
	}
	const chosen = new Set([
		...stops.filter(stop => stop.transfer),
		...stops.filter(isPriorityThroughStop),
	].slice(0, max))
	const rest = stops.filter(stop => !chosen.has(stop))
	for (const stop of spread(rest, max - chosen.size)) {
		chosen.add(stop)
	}
	// Journey order, not selection order, so the UI can list them front to back.
	return stops.filter(stop => chosen.has(stop))
}

const hasBothTimes = (stop: SplitStop): stop is TimedSplitStop =>
	Boolean(stop.arrival) && Boolean(stop.departure)

/** Endpoints of the whole journey are not split points. */
const insideJourney = (stop: TimedSplitStop, connection: Connection): boolean =>
	stop.arrival > connection.departure && stop.departure < connection.arrival

/**
 * Intermediate stops that could serve as a split point. The first and last stop
 * are excluded - splitting there is the original journey.
 */
export const splitCandidates = (connection: Connection, max = DEFAULT_MAX_CANDIDATES): TimedSplitStop[] => {
	const stops = mergeStops(connection.stopovers)
	markProductTransitions(stops, connection)
	markBorders(stops)
	const seen = new Set<string>()
	const candidates: TimedSplitStop[] = []
	for (const stop of stops) {
		if (!hasBothTimes(stop) || !insideJourney(stop, connection) || seen.has(stop.id)) {
			continue
		}
		seen.add(stop.id)
		candidates.push(stop)
	}
	return pickStops(candidates, max)
}

/** Every stop the journey could in principle be split at, before the budget. */
export const usableStopCount = (connection: Connection): number =>
	splitCandidates(connection, Number.MAX_SAFE_INTEGER).length
