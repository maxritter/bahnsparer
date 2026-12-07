import { useEffect, useMemo, useState } from 'react'
import {
	activeOperators, allTrips, blockedOperators, connectionMatchesHiddenOperator, type ActiveOperator,
	type OperatorQuery,
} from '../lib/operator-registry.js'
import type { OperatorProvider, OperatorTrip } from '../lib/operators.js'
import type { Connection, FareOptions, Station } from '../lib/types.js'
import { keepsOperatorTrip } from './ConnectionPickerMatching.js'
import { settleWhileCurrent } from './ConnectionPickerRequests.js'
import { operatorOmissionMessage } from './TripPanels.js'

const NO_TRIPS: OperatorTrip[] = []

/** Which competing operators this day can ask, which it cannot and why, and the DB rows they hide. */
export const useOperatorSources = (
	operators: OperatorProvider[],
	origin: Station,
	destination: Station,
	options: FareOptions,
	hiddenOperators: string[],
): {
	active: ActiveOperator[]
	omittedOperators: string[]
	passesOperatorFilter: (connection: Connection) => boolean
} => {
	const query = useMemo(
		(): OperatorQuery => ({
			providers: operators, origin, destination, options, hidden: hiddenOperators, surface: 'dayList',
		}),
		[operators, origin, destination, options, hiddenOperators],
	)
	const active = useMemo(() => activeOperators(query), [query])
	const omittedOperators = useMemo(
		() => blockedOperators(query)
			.map(entry => operatorOmissionMessage(entry.name, entry.blocker, entry.reason)),
		[query],
	)
	const passesOperatorFilter = useMemo(
		() => (connection: Connection): boolean =>
			!connectionMatchesHiddenOperator(connection, operators, hiddenOperators),
		[hiddenOperators, operators],
	)
	return { active, omittedOperators, passesOperatorFilter }
}

/*
 * The day's competing departures.
 *
 * One request, on the same terms as the DB day detail: only where the
 * corridor resolves from the shipped list, and only for a party this can
 * express. A route Flix does not serve costs nothing and shows nothing.
 */
export const useOperatorTrips = (
	active: ActiveOperator[],
	isoDay: string,
	options: FareOptions,
): { operatorTrips: OperatorTrip[], operatorsLoading: boolean } => {
	const query = useMemo(() => ({ active, isoDay, options }), [active, isoDay, options])
	const [result, setResult] = useState<{ query: typeof query, trips: OperatorTrip[] } | null>(null)

	useEffect(() => {
		if (query.active.length === 0) {
			return
		}
		return settleWhileCurrent(allTrips(query.active, query.isoDay, query.options), {
			answer: trips => setResult({ query, trips }),
			// Silence is right here: the DB list is the answer the traveller asked
			// for, and it must not carry an error about a second operator.
			failure: () => setResult({ query, trips: NO_TRIPS }),
			done: () => {},
		})
	}, [query])

	return {
		operatorTrips: result?.query === query ? result.trips : NO_TRIPS,
		operatorsLoading: active.length > 0 && result?.query !== query,
	}
}

/** The competing departures still worth a row: usable, and not the same train DB already lists. */
export const useListedOperatorTrips = (
	operatorTrips: OperatorTrip[],
	operators: OperatorProvider[],
	usable: (connection: { departure: string }) => boolean,
	all: Connection[],
	joined: ReadonlySet<OperatorTrip>,
): OperatorTrip[] => useMemo(() => operatorTrips.filter(trip =>
	!joined.has(trip) && usable(trip) &&
	keepsOperatorTrip(trip, operators.find(candidate => candidate.id === trip.providerId), all),
), [all, joined, operatorTrips, operators, usable])
