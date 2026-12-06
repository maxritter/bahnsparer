import { canConfirmDeutschlandTicketCoverage, canRetainDeutschlandTicketCoverage, samePhysicalConnection } from '../lib/dticket.js'
import type { Connection, FareInterval } from '../lib/types.js'

/**
 * A D-Ticket-only day still carries DB's regular ticket prices.
 *
 * Keep only rows whose train products independently confirm the restricted
 * response, then replace that inapplicable fare only when every traveller
 * explicitly owns a Deutschlandticket. An ignored endpoint flag must never
 * turn an ICE or an unknown train into a free journey.
 */
export const confirmedDeutschlandTicketIntervals = (
	intervals: FareInterval[],
	freeForParty: boolean,
	firstClass: boolean,
): FareInterval[] => {
	if (firstClass) {
		return []
	}
	return intervals.flatMap(interval => {
		const connections = interval.connections
			.filter(connection => canConfirmDeutschlandTicketCoverage(connection, null))
			.map(connection => ({
				...connection,
				price: freeForParty ? 0 : null,
				hasPartialPrice: false,
				deutschlandTicketCovered: true,
				deutschlandTicketReferencePrice: connection.price,
			}))
		if (connections.length === 0) {
			return []
		}
		return [{
			...interval,
			price: freeForParty ? 0 : null,
			isBest: freeForParty,
			partial: false,
			connections,
		}]
	})
}

/** Whether the D-Ticket probe confirmed this physical train anywhere on the day. */
export const coveredOnDay = (intervals: FareInterval[], connection: Connection): boolean =>
	intervals.some(interval => interval.connections.some(found =>
		found.deutschlandTicketCovered === true && samePhysicalConnection(found, connection)))

/**
 * The covered connections the D-Ticket probe confirmed, each priced for the
 * party and carrying the ordinary fare it replaces.
 */
const confirmedCoveredConnections = (
	ordinary: Connection[],
	probed: Connection[],
	allDeutschlandTicket: boolean,
): Connection[] => {
	const covered: Connection[] = []
	for (const found of probed) {
		if (covered.some(existing => samePhysicalConnection(existing, found))) {
			continue
		}
		const ordinaryMatch = ordinary.find(existing => samePhysicalConnection(existing, found))
		// The endpoint flag is necessary but not sufficient evidence. A stale,
		// mirrored or malformed response must never relabel an unreleased ICE
		// or unknown product as a zero-euro Deutschlandticket connection.
		if (!canConfirmDeutschlandTicketCoverage(found, ordinaryMatch ?? null)) {
			continue
		}
		covered.push({
			...(ordinaryMatch ?? found),
			price: allDeutschlandTicket ? 0 : null,
			hasPartialPrice: false,
			deutschlandTicketCovered: true,
			deutschlandTicketReferencePrice: ordinaryMatch?.price ?? null,
		})
	}
	return covered
}

const withoutConnections = (intervals: FareInterval[], drop: (connection: Connection) => boolean): FareInterval[] =>
	intervals.map(interval => ({
		...interval,
		connections: interval.connections.filter(connection => !drop(connection)),
	}))

/** The day with the probe's covered rows replacing their ordinary duplicates. */
export const mergeDeutschlandTicketIntervals = (
	intervals: FareInterval[],
	probedIntervals: FareInterval[],
	isoDay: string,
	allDeutschlandTicket: boolean,
): FareInterval[] => {
	const covered = confirmedCoveredConnections(
		intervals.flatMap(interval => interval.connections),
		probedIntervals.flatMap(interval => interval.connections),
		allDeutschlandTicket,
	)
	if (covered.length === 0) {
		return intervals
	}
	const isCovered = (connection: Connection): boolean =>
		covered.some(found => samePhysicalConnection(found, connection))
	return [...withoutConnections(intervals, isCovered), {
		from: `${isoDay}T00:00:00`,
		to: `${isoDay}T24:00:00`,
		price: allDeutschlandTicket ? 0 : null,
		isBest: allDeutschlandTicket,
		partial: false,
		connections: covered,
	}]
}

/**
 * Returning from the overview remounts this picker and starts the
 * D-Ticket request again. Keep the explicit covered choice in the
 * candidate set while that request is pending; the normal day response
 * cannot contain its null-price row and would otherwise replace it.
 */
export const retainCoveredSelection = (intervals: FareInterval[], selected: Connection): FareInterval[] => [
	...withoutConnections(intervals, connection => samePhysicalConnection(connection, selected)),
	{
		from: selected.departure,
		to: selected.arrival,
		price: selected.price,
		isBest: selected.price === 0,
		partial: selected.hasPartialPrice,
		connections: [selected],
	},
]

/** A covered choice the D-Ticket rules still allow to stand while the probe runs. */
export const retainsCoveredSelection = (selected: Connection): boolean =>
	selected.deutschlandTicketCovered === true && canRetainDeutschlandTicketCoverage(selected)
