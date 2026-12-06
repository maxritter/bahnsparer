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
	const [operatorTrips, setOperatorTrips] = useState<OperatorTrip[]>([])
	const [operatorsLoading, setOperatorsLoading] = useState(false)

	useEffect(() => {
		setOperatorTrips([])
		if (active.length === 0) {
			setOperatorsLoading(false)
			return
		}
		setOperatorsLoading(true)
		return settleWhileCurrent(allTrips(active, isoDay, options), {
			answer: setOperatorTrips,
			// Silence is right here: the DB list is the answer the traveller asked
			// for, and it must not carry an error about a second operator.
			failure: () => setOperatorTrips([]),
			done: () => setOperatorsLoading(false),
		})
	}, [active, isoDay, options])

	return { operatorTrips, operatorsLoading }
}

/** The competing departures still worth a row: usable, and not the same train DB already lists. */
export const useListedOperatorTrips = (
	operatorTrips: OperatorTrip[],
	operators: OperatorProvider[],
	usable: (connection: { departure: string }) => boolean,
	all: Connection[],
): OperatorTrip[] => useMemo(() => operatorTrips.filter(trip =>
	usable(trip) && keepsOperatorTrip(trip, operators.find(candidate => candidate.id === trip.providerId), all),
), [all, operatorTrips, operators, usable])
