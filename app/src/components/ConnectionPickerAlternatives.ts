import { useMemo } from 'react'
import { filterConnections } from '../lib/filters.js'
import { recommendConnection } from '../lib/recommend.js'
import type { Connection, FareInterval, FareOptions, Station } from '../lib/types.js'
import { connectionKey } from './ConnectionPickerChoice.js'
import { confirmedDeutschlandTicketIntervals, coveredOnDay } from './ConnectionPickerDticket.js'
import type { ComparisonFilter } from './ConnectionPickerFirstClassComparison.js'
import { secondStation } from './ConnectionPickerMatching.js'

type Recommender = (candidates: Connection[] | null) => Connection | null

/** The cheapest pick of the candidates, or null without them. */
const cheapestOf = (scoreValueOf: (connection: Connection) => number | null): Recommender => candidates =>
	(candidates === null ? null : recommendConnection(candidates, scoreValueOf)?.cheapest ?? null)

/** The fare the traveller would pay without the Deutschlandticket on a D-Ticket-only day. */
export const usePaidAlternative = (
	intervals: FareInterval[] | null,
	listIntervals: FareInterval[],
	list: ComparisonFilter,
): { candidates: Connection[] | null, best: Connection | null, key: string } => {
	const { filters, punctualOf, scoreValueOf, earliest, pickedWindow, passesOperatorFilter, comparable } = list
	const candidates = useMemo(() => {
		if (intervals === null) {
			return null
		}
		return filterConnections(intervals, filters, false, punctualOf, scoreValueOf)
			.filter(connection =>
				connection.hasPartialPrice === false && !coveredOnDay(listIntervals, connection) && comparable(connection))
	}, [
		earliest, filters, pickedWindow, listIntervals, intervals, passesOperatorFilter,
		punctualOf, scoreValueOf,
	])
	const best = useMemo(() => {
		const cheapest = cheapestOf(scoreValueOf)(candidates)
		return cheapest ? { ...cheapest, firstClass: false } : null
	}, [candidates, scoreValueOf])
	return { candidates, best, key: best ? `paid:${connectionKey(best)}` : '' }
}

/** The second station's connections under the list's own filters, cutoff and window. */
const stationCandidates = (
	intervals: FareInterval[] | null,
	alternative: { origin: Station, destination: Station } | undefined,
	options: FareOptions,
	allDeutschlandTicket: boolean,
	list: ComparisonFilter,
): Connection[] | null => {
	if (intervals === null || !alternative) {
		return null
	}
	const comparableIntervals = options.deutschlandTicketOnly
		? confirmedDeutschlandTicketIntervals(intervals, allDeutschlandTicket, options.firstClass)
		: intervals
	return filterConnections(
		comparableIntervals, list.filters, options.firstClass === true, list.punctualOf, list.scoreValueOf,
	)
		.filter(list.comparable)
}

/**
 * Fail-closed, exactly as the first-class row is: a partial fare covers
 * only part of the route, so setting it beside a complete one is wrong by
 * whatever DB is not selling. The endpoints are tagged HERE because this
 * request is what makes them true, and they have to survive into the
 * summary and the booking link.
 */
const stationBest = (
	alternative: { origin: Station, destination: Station },
	cheapest: Connection | null,
): Connection | null => (cheapest?.hasPartialPrice === false
	? { ...cheapest, endpoints: { origin: alternative.origin, destination: alternative.destination } }
	: null)

export interface StationAlternative {
	candidates: Connection[] | null
	best: Connection | null
	key: string
	/** The second station, when the traveller named one. */
	stop: Station | null
	/** Whether the second station is where the journey ends rather than starts. */
	isArrival: boolean
	/** The station the comparison is made against - the one the search named. */
	namedStop: Station
}

/** The comparison with the second station the traveller named. */
export const useStationAlternative = ({
	alternative, intervals, origin, destination, options, allDeutschlandTicket, list,
}: {
	alternative: { origin: Station, destination: Station } | undefined
	intervals: FareInterval[] | null
	origin: Station
	destination: Station
	options: FareOptions
	allDeutschlandTicket: boolean
	list: ComparisonFilter
}): StationAlternative => {
	const { filters, punctualOf, scoreValueOf, earliest, pickedWindow, passesOperatorFilter } = list
	/**
	 * The second station, and which end of the journey it is.
	 *
	 * An outbound varies its DESTINATION and a return varies its ORIGIN, because
	 * a round trip's two legs are the same pair reversed. Reading it off the pair
	 * rather than off a flag keeps the row honest whichever direction it renders
	 * in, and is why `Connection.endpoints` carries both ends.
	 */
	const stop = alternative ? secondStation(alternative, destination) : null
	const isArrival = alternative !== undefined && alternative.destination.id !== destination.id

	const candidates = useMemo(
		() => stationCandidates(intervals, alternative, options, allDeutschlandTicket, list),
		[
			allDeutschlandTicket, alternative, intervals, earliest, filters, pickedWindow,
			options.deutschlandTicketOnly, options.firstClass, passesOperatorFilter, punctualOf, scoreValueOf,
		],
	)
	const best = useMemo(
		() => (alternative ? stationBest(alternative, cheapestOf(scoreValueOf)(candidates)) : null),
		[alternative, candidates, scoreValueOf],
	)

	return {
		candidates,
		best,
		key: best ? `alternative:${connectionKey(best)}` : '',
		stop,
		isArrival,
		namedStop: isArrival ? destination : origin,
	}
}
