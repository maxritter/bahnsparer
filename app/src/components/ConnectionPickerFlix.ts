import { filterConnections } from '../lib/filters.js'
import { hasFlixLeg } from '../lib/flix-db-fares.js'
import { directFlixTripMatchesLeg, flixMatchInstant, uniqueDirectFlixTrip } from '../lib/flix-train-match.js'
import type { OperatorTrip } from '../lib/operators.js'
import type { Connection, FareFilters, FareInterval, Leg } from '../lib/types.js'
import { connectionKey } from './ConnectionPickerChoice.js'

export const isInspectableFlix = (connection: Connection): boolean =>
	!connection.cancelled && connection.price === null && hasFlixLeg(connection) &&
	(typeof connection.fareQuotedPrice === 'number' || (connection.changes > 0 && !!connection.refreshToken))

const directLeg = (connection: Connection): Leg | undefined => {
	const leg = connection.legs[0]
	return leg && !connection.cancelled && connection.changes === 0 && connection.legs.length === 1 &&
		connection.firstClass !== true && connection.deutschlandTicketCovered !== true &&
		flixMatchInstant(connection.departure) === flixMatchInstant(leg.departure) &&
		flixMatchInstant(connection.arrival) === flixMatchInstant(leg.arrival) ? leg : undefined
}

const physicalKey = (leg: Leg): string => JSON.stringify([
	leg.fromExtId, leg.toExtId, flixMatchInstant(leg.departure), flixMatchInstant(leg.arrival), leg.number ?? leg.line,
])

type Group = { trip: OperatorTrip, dbKey: string, rows: Connection[], chosen: Connection, display: Connection }

const dbPrice = (connection: Connection): number =>
	connection.hasPartialPrice ? Infinity : connection.price ?? Infinity

const groupsFor = (intervals: FareInterval[], trips: OperatorTrip[]): Group[] => {
	const byTrip = new Map<OperatorTrip, Array<{ connection: Connection, dbKey: string }>>()
	for (const { connections } of intervals) {
		for (const connection of connections) {
			const leg = directLeg(connection)
			const trip = leg ? uniqueDirectFlixTrip(leg, trips) : null
			if (leg && trip) {
				const value = { connection, dbKey: physicalKey(leg) }
				const matches = byTrip.get(trip)
				if (matches) matches.push(value)
				else byTrip.set(trip, [value])
			}
		}
	}
	return [...byTrip].flatMap(([trip, matches]) => {
		// If another physical DB train could be this Flix result, neither is a
		// match, even if the other train's own Flix matching is also ambiguous.
		const matched = matches[0]
		if (!matched) return []
		const dbKeys = new Set(intervals.flatMap(interval => interval.connections).flatMap(connection => {
			const leg = directLeg(connection)
			return leg && directFlixTripMatchesLeg(leg, trip) ? [physicalKey(leg)] : []
		}))
		if (dbKeys.size !== 1) return []
		const rows = matches.map(match => match.connection)
		const db = rows.reduce((best, row) => dbPrice(row) < dbPrice(best) ||
			(dbPrice(row) === dbPrice(best) && row.fareQuotedPrice !== undefined && best.fareQuotedPrice === undefined)
			? row : best, matched.connection)
		const chosen = { ...db, matchedFlix: trip }
		return [{
			trip, dbKey: matched.dbKey, rows, chosen,
			display: { ...chosen, price: Math.min(dbPrice(db), trip.price), hasPartialPrice: false, pricePending: false },
		}]
	})
}

/**
 * The day list may rank a confirmed Flix price. Only the picker reads that
 * price as the row's anchor. Selection always returns the original DB fare
 * and its own separate Flix quote, never a Flix price as a DB ticket.
 */
export const joinedFlixRows = (intervals: FareInterval[], trips: OperatorTrip[]) => {
	const groups = groupsFor(intervals, trips)
	const groupByRow = new Map(groups.flatMap(group => group.rows.map(row => [row, group] as const)))
	const hiddenTrips = new Set(groups.map(group => group.trip))
	const projectedRows = new Set<Group>()
	const projectedIntervals = intervals.map(interval => ({
		...interval,
		connections: interval.connections.flatMap(connection => {
			const group = groupByRow.get(connection)
			if (!group) return [connection]
			if (projectedRows.has(group)) return []
			projectedRows.add(group)
			return [group.display]
		}),
	}))
	const selectedDisplay = (selected: Connection | null): Connection | null => {
		const leg = selected && directLeg(selected)
		if (!leg) return selected
		return groups.find(group => group.dbKey === physicalKey(leg) &&
			directFlixTripMatchesLeg(leg, group.trip))?.display ?? selected
	}
	const selectedOriginal = (row: Connection | null): Connection | null =>
		groups.find(group => group.display === row)?.chosen ?? row
	return { projectedIntervals, hiddenTrips, selectedDisplay, selectedOriginal }
}

/** Unconfirmed DB Flix fares can be inspected but never become a paid total. */
export const pickerConnectionPass = (
	intervals: FareInterval[],
	filters: FareFilters,
	firstClass?: boolean,
	punctualOf?: Parameters<typeof filterConnections>[3],
	scoreOf?: Parameters<typeof filterConnections>[4],
): Connection[] => {
	const inspectable = new Map<Connection, Connection>()
	const source = intervals.map(interval => ({
		...interval,
		connections: interval.connections.map(row => {
			if (!isInspectableFlix(row) && !(row.price === null && row.matchedFlix)) return row
			const inspect = { ...row, pricePending: true }
			inspectable.set(inspect, row)
			return inspect
		}),
	}))
	return filterConnections(source, filters, firstClass, punctualOf, scoreOf)
		.map(row => inspectable.get(row) ?? row)
}

export const flixSelectionChanged = (left: Connection, right: Connection): boolean =>
	left.matchedFlix !== right.matchedFlix || connectionKey(left) !== connectionKey(right)
