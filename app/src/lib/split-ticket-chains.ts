// The nodes of a split-ticket search and the tickets between them: which
// sub-journey a ticket from one node to another must be, and which DB answer
// is that same movement.

import { uicFromLid } from './provider-network.js'
import type { TimedSplitStop } from './split-ticket-candidates.js'
import type { Connection, Station } from './types.js'

/** One node of the DP: an endpoint or a split point, with its through times. */
export interface SplitNode {
	id: string
	extId: string
	name: string
	uic?: string
	/** When a ticket STARTING here leaves, on the original journey. */
	departure: string
	/** When a ticket ENDING here arrives, on the original journey. */
	arrival: string
	/** The original journey changes trains here (so a split here is always usable). */
	transfer: boolean
	deutschlandTicketPriority: boolean
}

/** One ticket of a chain, as indices of its start and end node. */
export type NodePair = [number, number]
export type Chain = NodePair[]
export type Matrix<T> = Array<Array<T | null>>

/** An n-by-n table of nulls. */
export const emptyMatrix = <T>(size: number): Matrix<T> =>
	Array.from({ length: size }, () => new Array<T | null>(size).fill(null))

const endpointNode = (station: Station, time: string): SplitNode => ({
	id: station.id, extId: station.extId, name: station.name,
	...(station.uic ? { uic: station.uic } : {}),
	departure: time, arrival: time,
	transfer: false, deutschlandTicketPriority: false,
})

const stopNode = (stop: TimedSplitStop): SplitNode => ({
	id: stop.id, extId: stop.extId, name: stop.name,
	departure: stop.departure, arrival: stop.arrival,
	transfer: stop.transfer,
	deutschlandTicketPriority: stop.deutschlandTicketPriority,
})

/** Origin, every split candidate in journey order, destination. */
export const splitNodes = (
	connection: Connection,
	origin: Station,
	destination: Station,
	candidates: TimedSplitStop[],
): SplitNode[] => [
	endpointNode(origin, connection.departure),
	...candidates.map(stopNode),
	endpointNode(destination, connection.arrival),
]

export const nodeStation = (node: SplitNode): Station => {
	const uic = node.uic ?? uicFromLid(node.id)
	return {
		id: node.id, extId: node.extId, name: node.name,
		...(uic ? { uic } : {}),
	}
}

type Leg = Connection['legs'][number]

/** The selected legs, with the first and last re-anchored on the ticket's own nodes. */
const retimedLegs = (legs: Leg[], from: SplitNode, to: SplitNode, origin: Station, destination: Station): Leg[] =>
	legs.map((leg, index) => ({
		...leg,
		...(index === 0 ? { from: from.name, fromExtId: from.extId, fromUic: origin.uic ?? null, departure: from.departure } : {}),
		...(index === legs.length - 1 ? { to: to.name, toExtId: to.extId, toUic: destination.uic ?? null, arrival: to.arrival } : {}),
	}))

const isWalk = (leg: Leg): boolean => leg.product === 'WALK'

/** Slice the selected movement, never a different cheaper departure from a day search. */
export const exactPart = (connection: Connection, from: SplitNode, to: SplitNode): Connection | null => {
	const start = Date.parse(from.departure)
	const end = Date.parse(to.arrival)
	if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
		return null
	}
	const legs = connection.legs.filter(leg =>
		Date.parse(leg.departure) < end && Date.parse(leg.arrival) > start)
	const first = legs[0]
	const last = legs.at(-1)
	if (!first || !last || isWalk(first) || isWalk(last)) {
		return null
	}
	const startsLate = Date.parse(first.departure) > start
	const endsEarly = Date.parse(last.arrival) < end
	if (startsLate || endsEarly) {
		return null
	}
	const origin = nodeStation(from)
	const destination = nodeStation(to)
	return {
		...connection, departure: from.departure, arrival: to.arrival, durationMs: end - start,
		price: null, hasPartialPrice: false, refreshToken: undefined,
		endpoints: { origin, destination },
		legs: retimedLegs(legs, from, to, origin, destination),
		changes: Math.max(0, legs.filter(leg => !isWalk(leg)).length - 1),
		stopovers: connection.stopovers.filter(stop => {
			const time = Date.parse(stop.arrival ?? stop.departure ?? '')
			return time >= start && time <= end
		}),
	}
}

/** Two ISO timestamps referring to the same minute. */
const sameMinute = (a: string, b: string): boolean =>
	Math.abs(new Date(a).getTime() - new Date(b).getTime()) < 60_000

/**
 * Finds the journey in `candidates` that is the same train movement as the
 * original: identical departure and arrival instants.
 */
export const matchSegment = (candidates: Connection[], departure: string, arrival: string): Connection | null =>
	candidates.find(candidate =>
		sameMinute(candidate.departure, departure) &&
		sameMinute(candidate.arrival, arrival) &&
		candidate.price !== null &&
		// A partial fare covers only the stretch DB can sell. Adding two of them
		// up and calling the result a saving is exactly how a split-ticket
		// feature sends someone to a checkout that charges more.
		!candidate.hasPartialPrice) ?? null
