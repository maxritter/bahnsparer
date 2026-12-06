import { mergeJourneyObservations, type TrackedJourney } from './journeys.js'
import { decodePayload, stableStringify } from './cloud-sync-records.js'
import type { CloudRecord } from './cloud-sync-types.js'

const fareClock = (journey: TrackedJourney, record: CloudRecord): number =>
	journey.fareUpdatedAt ?? record.modifiedAt

/** A journey without any received compensation never owns that field by default. */
const compensationClock = (journey: TrackedJourney, record: CloudRecord): number =>
	journey.compensationUpdatedAt ?? untimedCompensationClock(journey, record)

const untimedCompensationClock = (journey: TrackedJourney, record: CloudRecord): number =>
	journey.compensationReceivedEur === undefined ? Number.NEGATIVE_INFINITY : record.modifiedAt

/** Booking facts either device knows survive the merge, preferring the winner's value. */
const carriedBookingFacts = (primary: TrackedJourney, secondary: TrackedJourney): Partial<TrackedJourney> => {
	const facts: Partial<TrackedJourney> = {}
	const existingTicket = primary.existingTicket ?? secondary.existingTicket
	if (existingTicket) {
		facts.existingTicket = existingTicket
	}
	const options = primary.options ?? secondary.options
	if (options) {
		facts.options = options
	}
	const booking = primary.booking ?? secondary.booking
	if (booking) {
		facts.booking = booking
	}
	const bookedAt = primary.bookedAt ?? secondary.bookedAt
	if (bookedAt) {
		facts.bookedAt = bookedAt
	}
	return facts
}

const mergedJourney = (
	winner: CloudRecord, primary: TrackedJourney, other: CloudRecord, secondary: TrackedJourney,
): TrackedJourney => {
	const observed = mergeJourneyObservations([primary], [secondary])[0]
	const fareOwner = fareClock(primary, winner) >= fareClock(secondary, other) ? primary : secondary
	const compensationOwner = compensationClock(primary, winner) >= compensationClock(secondary, other)
		? primary
		: secondary
	return {
		...secondary,
		...primary,
		...observed,
		farePaidEur: fareOwner.farePaidEur,
		fareSource: fareOwner.fareSource,
		fareUpdatedAt: fareOwner.fareUpdatedAt,
		compensationReceivedEur: compensationOwner.compensationReceivedEur,
		compensationUpdatedAt: compensationOwner.compensationUpdatedAt,
		...carriedBookingFacts(primary, secondary),
	}
}

export const mergeJourneyRecord = (
	winner: CloudRecord, other: CloudRecord, deviceId: string, now: number,
): CloudRecord => {
	if (winner.deleted || other.deleted) {
		return winner
	}
	const primary = decodePayload(winner) as TrackedJourney | null
	const secondary = decodePayload(other) as TrackedJourney | null
	if (!primary || !secondary) {
		return winner
	}
	const payload = stableStringify(mergedJourney(winner, primary, other, secondary))
	if (payload === winner.payload) {
		return winner
	}
	return {
		...winner,
		payload,
		modifiedAt: Math.max(now, winner.modifiedAt + 1, other.modifiedAt + 1),
		deviceId,
	}
}
