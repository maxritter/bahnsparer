import { useMemo } from 'react'
import { activeOperators } from '../lib/operator-registry.js'
import { operatorTripEndpointMatch, type OperatorProvider, type OperatorTrip } from '../lib/operators.js'
import type { FareOptions } from '../lib/types.js'
import {
	SELLER_CHECKOUT_SCHEME, connectionFareOptions, safeDeutschlandTicketConnection, type SummaryLeg,
} from './TripSummaryShared.js'

type ActiveOperator = ReturnType<typeof activeOperators>[number]

const DEPARTURE_FIELDS = ['providerId', 'departure', 'arrival', 'departureStation', 'arrivalStation'] as const

/** The same departure in a fresh answer: by provider, times and stations. */
const sameDeparture = (candidate: OperatorTrip, trip: OperatorTrip): boolean =>
	DEPARTURE_FIELDS.every(field => candidate[field] === trip[field])

/** Re-ask the operator for the day and return the in-app checkout for the same trip, if any. */
export const refreshOperatorTripBooking = async ({ active, trip, isoDay, options }: {
	active: ActiveOperator[]
	trip: OperatorTrip
	isoDay: string
	options: FareOptions
}): Promise<string | null> => {
	const owner = active.find(entry => entry.provider.id === trip.providerId)
	if (!owner) {
		return null
	}
	const refreshed = await owner.provider.day(owner.route, isoDay, options)
	const match = refreshed.find(candidate => candidate.id === trip.id) ??
		refreshed.find(candidate => sameDeparture(candidate, trip))
	if (!match) {
		return null
	}
	const link = owner.provider.bookingLink(owner.route, isoDay, options, match)
	return link.precision === 'fare' && link.href.startsWith(SELLER_CHECKOUT_SCHEME)
		? link.href
		: null
}

/**
 * What both halves of a leg - its card and its checks - read off it: the
 * connection as it may be shown, the options in the class it was priced in,
 * and the operator that sells it when it is not DB's.
 */
export const useLegContext = (
	leg: SummaryLeg,
	options: FareOptions,
	operators: OperatorProvider[],
	hiddenOperators: string[],
) => {
	const connection = safeDeutschlandTicketConnection(leg.connection)
	const effectiveOptions = useMemo(
		() => connectionFareOptions(options, connection),
		[connection?.firstClass, options],
	)
	/*
	 * Free, and the reason the whole check can exist without a request budget:
	 * `serves()` reads shipped data, so an operator that does not run this route
	 * costs nothing to rule out and renders no heading at all.
	 */
	const active = useMemo(
		() => activeOperators({
			providers: operators,
			origin: leg.origin,
			destination: leg.destination,
			options: effectiveOptions,
			hidden: hiddenOperators,
			surface: 'dayList',
		}),
		[operators, leg.origin, leg.destination, effectiveOptions, hiddenOperators],
	)
	/** That operator's own checkout, for a leg chosen away from DB. */
	const bookOperatorLink = useMemo(() => {
		const trip = leg.operatorTrip
		if (!trip) {
			return null
		}
		const owner = active.find(entry => entry.provider.id === trip.providerId)
		return owner ? owner.provider.bookingLink(owner.route, leg.isoDay, effectiveOptions, trip) : null
	}, [active, leg.operatorTrip, leg.isoDay, effectiveOptions])
	const bookOperatorHref = bookOperatorLink?.href || leg.operatorTrip?.booking?.href || null
	const refreshOperatorBooking = (trip: OperatorTrip): Promise<string | null> =>
		refreshOperatorTripBooking({ active, trip, isoDay: leg.isoDay, options: effectiveOptions })
	const operatorEndpoints = useMemo(
		() => leg.operatorTrip
			? operatorTripEndpointMatch(leg.operatorTrip, leg.origin, leg.destination)
			: null,
		[leg.operatorTrip, leg.origin, leg.destination],
	)
	const needsOperatorCompletion = operatorEndpoints !== null && !operatorEndpoints.comparable
	return {
		connection, effectiveOptions, active, bookOperatorLink, bookOperatorHref, refreshOperatorBooking,
		needsOperatorCompletion,
	}
}
