import type { TrackedJourney } from './lib/journeys.js'
import type { Connection, FareOptions } from './lib/types.js'

/**
 * The class this connection was PRICED in, not the class the search asked
 * for: a second-class search can end on the first-class comparison row, and
 * the record is what later labels the journey, picks the coaches its
 * Wagenreihung strip shows, and re-asks DB about the fare.
 */
export const travelledOptions = (connection: Connection, searchOptions: FareOptions): FareOptions => {
	const firstClass = connection.firstClass ?? searchOptions.firstClass
	if (firstClass === searchOptions.firstClass) {
		return searchOptions
	}
	return {
		...searchOptions,
		firstClass,
		deutschlandTicketOnly: firstClass ? false : searchOptions.deutschlandTicketOnly,
	}
}

/** Whether the journey still follows the route the refresh was asked about. */
export const sameRoute = (latest: TrackedJourney, current: TrackedJourney): boolean =>
	latest.routeUpdatedAt === current.routeUpdatedAt
	&& latest.legs.length === current.legs.length
	&& latest.legs.every((leg, index) =>
		leg.line === current.legs[index]?.line && leg.departure === current.legs[index]?.departure)

/** The latest record with the refreshed occupancy, platforms and transfer check. */
export const withRefreshedLegs = (latest: TrackedJourney, refreshed: TrackedJourney): TrackedJourney => ({
	...latest,
	legs: latest.legs.map((leg, index) => {
		const refreshedLeg = refreshed.legs[index]
		return refreshedLeg ? {
			...leg,
			occupancy: refreshedLeg.occupancy ?? null,
			fromPlatformActual: refreshedLeg.fromPlatformActual ?? null,
			toPlatformActual: refreshedLeg.toPlatformActual ?? null,
		} : leg
	}),
	connectionCheck: refreshed.connectionCheck,
})
