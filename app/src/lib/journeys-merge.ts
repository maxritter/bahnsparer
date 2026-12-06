// Reading stored journeys back and merging the WebView's and the runner's
// copies. Re-exported from `journeys.ts`, which owns the stored shapes.

import type { TrackedJourney, TrackedLeg } from './journeys.js'
import { arrivedBy } from './journeys-time.js'

/**
 * Whether a value read back from storage is a journey the rest of this module
 * can answer questions about.
 *
 * \u26d4 Every accessor below indexes `legs[0]` and `legs[legs.length - 1]`, so a
 * record with no legs throws - and the first thing a background run does is walk
 * this list, which would take the whole price check down with it. Both loaders
 * only checked `Array.isArray` on the outer list, so a record from an older
 * shape (or a connection that was all Fussweg) got that far. Filter here, once.
 */
export const isTrackedJourney = (value: unknown): value is TrackedJourney => {
	const journey = value as TrackedJourney | null
	return !!journey && typeof journey.id === 'string'
		&& Array.isArray(journey.legs) && journey.legs.length > 0
}

/** Discard invalid records and future arrivals persisted as final by older versions. */
export const readableJourneys = (value: unknown, nowMs = Date.now()): TrackedJourney[] =>
	(Array.isArray(value) ? value : []).filter(isTrackedJourney).map(journey => {
		// An unreadable arrival time counts as pending too, so it is cleared.
		const pending = (leg: TrackedLeg): boolean => leg.actualArrival !== null && !arrivedBy(leg, nowMs)
		return journey.legs.some(pending)
			? { ...journey, legs: journey.legs.map(leg => pending(leg) ? { ...leg, actualArrival: null } : leg) }
			: journey
	})

const samePlannedTimes = (left: TrackedLeg, right: TrackedLeg): boolean =>
	left.departure === right.departure && left.arrival === right.arrival

const sameLineAndStops = (left: TrackedLeg, right: TrackedLeg): boolean =>
	left.line === right.line && left.from === right.from && left.to === right.to

/** The same train between the same stops at the same planned times. */
const sameLeg = (left: TrackedLeg, right: TrackedLeg): boolean =>
	samePlannedTimes(left, right) && sameLineAndStops(left, right)

/** A leg with every arrival or cancellation either copy has observed for that same train. */
const observedLeg = (copies: TrackedJourney[], leg: TrackedLeg): TrackedLeg => {
	const candidates = copies
		.flatMap(candidate => candidate.legs)
		.filter(candidate => sameLeg(candidate, leg))
	return {
		...leg,
		actualArrival: candidates.find(candidate => candidate.actualArrival !== null)?.actualArrival ?? null,
		cancelled: candidates.some(candidate => candidate.cancelled),
	}
}

/** Route fields of whichever copy holds the later explicit route choice. */
const routeFields = (route: TrackedJourney): Partial<TrackedJourney> => ({
	...(route.bookedLegs ? { bookedLegs: route.bookedLegs.map(leg => ({ ...leg })) } : {}),
	...(route.routeUpdatedAt === undefined ? {} : { routeUpdatedAt: route.routeUpdatedAt }),
	routeChangeKind: route.routeChangeKind,
})

// The delay-alert bookkeeping is runner-owned like the captures; a
// route change resets it, because it describes different trains.
const delayBookkeeping = (captured: TrackedJourney): Partial<TrackedJourney> => ({
	...(captured.delayCheckedAt === undefined ? {} : { delayCheckedAt: captured.delayCheckedAt }),
	...(captured.notifiedDelays ? { notifiedDelays: captured.notifiedDelays } : {}),
	...(captured.planCheck ? { planCheck: captured.planCheck } : {}),
})

const mergeJourneyPair = (one: TrackedJourney, captured: TrackedJourney): TrackedJourney => {
	const oneRouteAt = one.routeUpdatedAt ?? 0
	const capturedRouteAt = captured.routeUpdatedAt ?? 0
	const route = capturedRouteAt > oneRouteAt ? captured : one
	const sameRoute = oneRouteAt === capturedRouteAt
	const copies = [one, captured]
	return {
		...one,
		legs: route.legs.map(leg => observedLeg(copies, leg)),
		...routeFields(route),
		lastCheckedAt: sameRoute
			? Math.max(one.lastCheckedAt ?? 0, captured.lastCheckedAt ?? 0) || null
			: route.lastCheckedAt,
		...(sameRoute ? delayBookkeeping(captured) : {}),
	}
}

/**
 * Merge observations from another copy without changing the incoming list.
 *
 * The WebView owns that list and the fare, while both the WebView and runner can
 * observe a journey. Once either side has seen an arrival or cancellation, a
 * stale copy from the other side must never turn it back into "nicht erfasst".
 */
export const mergeJourneyObservations = (
	incoming: TrackedJourney[], existing: TrackedJourney[],
): TrackedJourney[] => {
	const known = new Map(existing.map(one => [one.id, one]))
	return incoming.map(one => {
		const captured = known.get(one.id)
		return captured ? mergeJourneyPair(one, captured) : one
	})
}
