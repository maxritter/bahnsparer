// Building and re-routing a tracked journey from the connections the traveller
// chose. Re-exported from `journeys.ts`, which owns the stored shapes.

import type { TrackedJourney, TrackedLeg, TrackJourneyDetails } from './journeys.js'
import { ms } from './journeys-time.js'
import type { Connection, FareOptions, Leg } from './types.js'

/** The train legs of a connection - the ones a journey is actually made of. */
const riddenLegs = (connection: Connection): Connection['legs'] =>
	connection.legs.filter(one => one.product !== 'WALK')

const trackedLeg = (one: Leg): TrackedLeg => ({
	line: one.line,
	category: one.category,
	number: one.number,
	from: one.from,
	to: one.to,
	fromExtId: one.fromExtId,
	toExtId: one.toExtId,
	departure: one.departure,
	arrival: one.arrival,
	fromPlatform: one.fromPlatform,
	toPlatform: one.toPlatform,
	fromPlatformActual: one.fromPlatformActual,
	toPlatformActual: one.toPlatformActual,
	samePlatformAfter: one.samePlatformAfter,
	direction: one.direction,
	occupancy: one.occupancy,
	actualArrival: null,
	cancelled: false,
})

/**
 * The identity of the journey a connection would be recorded as.
 *
 * ⛔ Read it from HERE on both sides. A recorded journey drops the walking
 * sections, so its first leg's departure is not `connection.departure` whenever
 * the connection opens with a Fussweg - and comparing the two made the "already
 * recording" check miss, which let one trip be recorded twice and offer two
 * claims for the same delay.
 *
 * Null when there is no train to record.
 */
export const trackingKey = (connection: Connection): string | null =>
	riddenLegs(connection)[0]?.departure ?? null

/**
 * The fare a tracked journey starts with: the search price, when it is real.
 *
 * Null - a covered, unpriced or partial fare - is what makes the summary ask
 * the traveller instead: the claim estimate needs a stated amount, and a
 * partial price is wrong by the unsold rest of the route.
 */
export const searchFareOf = (connection: Connection): number | null =>
	connection.price !== null && connection.price > 0 && !connection.hasPartialPrice
		? connection.price
		: null

/**
 * Reads a typed fare ("89,90"): the number, null for an empty field, NaN for
 * anything unreadable. One parser for every surface that asks, so the comma
 * rule and the two-decimal cap cannot drift between them.
 */
export const parseFareDraft = (draft: string): number | null => {
	const normalized = draft.trim().replace(',', '.')
	if (normalized === '') {
		return null
	}
	return /^\d+(?:\.\d{1,2})?$/.test(normalized) ? Number.parseFloat(normalized) : Number.NaN
}

/**
 * Turn the connection the traveller just booked into a journey to record.
 *
 * Walking sections are dropped: they have no train to observe and no arrival to
 * be late. Everything else is kept as SCHEDULED, with the observed fields empty
 * - filling them is the capture's job, and pre-filling them from the plan is
 * precisely the "0 min late" lie this module exists to prevent.
 */
export const trackJourney = (
	connection: Connection,
	nowMs: number,
	options?: FareOptions,
	details?: TrackJourneyDetails,
): TrackedJourney => {
	const farePaidEur = details ? details.farePaidEur : searchFareOf(connection)
	return {
		id: globalThis.crypto?.randomUUID?.() ?? `j${nowMs}`,
		createdAt: nowMs,
		legs: riddenLegs(connection).map(trackedLeg),
		farePaidEur,
		...(farePaidEur === null
			? {}
			: { fareSource: details ? 'manual' as const : 'search' as const, fareUpdatedAt: nowMs }),
		...(details ? { existingTicket: details.existingTicket } : {}),
		lastCheckedAt: null,
		...(options ? { options } : {}),
	}
}

/** The route that was booked, before any missed-connection replacement. */
export const bookedJourneyLegs = (journey: TrackedJourney): TrackedLeg[] =>
	journey.bookedLegs ?? journey.legs

/**
 * Continue a tracked journey on the connection the traveller actually took.
 *
 * `transferIndex` is the last leg that is still ridden; everything after it is
 * replaced. -1 replaces the whole route - a single cancelled train has no
 * travelled prefix to keep.
 */
export const takeRescueConnection = (
	journey: TrackedJourney,
	transferIndex: number,
	connection: Connection,
	nowMs: number,
): TrackedJourney | null => {
	const replacement = riddenLegs(connection).map(trackedLeg)
	if (transferIndex < -1 || transferIndex >= journey.legs.length || replacement.length === 0) {
		return null
	}
	return {
		...journey,
		bookedLegs: (journey.bookedLegs ?? journey.legs).map(one => ({ ...one })),
		legs: [
			...journey.legs.slice(0, transferIndex + 1).map(one => ({ ...one })),
			...replacement,
		],
		routeUpdatedAt: nowMs,
		routeChangeKind: 'disruption-rescue',
		lastCheckedAt: null,
	}
}

/**
 * Pick a different train for a ticket that is flexible by design.
 *
 * Unlike disruption rescue, this is not a deviation from a booked timetable:
 * the new selection becomes the only compensation baseline. Ticket provenance,
 * paid fare and account identity stay attached to the journey.
 */
export const replaceExistingTicketConnection = (
	journey: TrackedJourney,
	connection: Connection,
	nowMs: number,
): TrackedJourney | null => {
	if (!journey.existingTicket) {
		return null
	}
	const replacement = riddenLegs(connection).map(trackedLeg)
	if (replacement.length === 0) {
		return null
	}
	// The booked baseline, its connection check and the delay bookkeeping all
	// describe the previous train, so they go with it.
	const stable: TrackedJourney = { ...journey }
	delete stable.bookedLegs
	delete stable.connectionCheck
	delete stable.delayCheckedAt
	delete stable.notifiedDelays
	delete stable.planCheck
	return {
		...stable,
		legs: replacement,
		routeUpdatedAt: nowMs,
		routeChangeKind: 'ticket-choice',
		lastCheckedAt: null,
	}
}

/** Rebuilds the train legs the live companion needs from a stored journey. */
export const trackedJourneyLegs = (journey: TrackedJourney): Leg[] => journey.legs.map(one => ({
	line: one.line,
	product: one.category ?? 'TRAIN',
	category: one.category,
	number: one.number,
	from: one.from,
	to: one.to,
	fromExtId: one.fromExtId,
	toExtId: one.toExtId,
	fromUic: null,
	toUic: null,
	departure: one.departure,
	arrival: one.arrival,
	fromPlatform: one.fromPlatform ?? null,
	toPlatform: one.toPlatform ?? null,
	fromPlatformActual: one.fromPlatformActual ?? null,
	toPlatformActual: one.toPlatformActual ?? null,
	departureRealtime: null,
	arrivalRealtime: one.actualArrival
		? { actual: one.actualArrival, delayMinutes: Math.round((ms(one.actualArrival) - ms(one.arrival)) / 60_000) }
		: null,
	samePlatformAfter: one.samePlatformAfter ?? false,
	direction: one.direction ?? null,
	amenities: [],
	occupancy: one.occupancy ?? null,
	cancelled: one.cancelled,
}))
