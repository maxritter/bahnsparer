import type { DbImportCandidate } from '../lib/db-account-import.js'
import type { TrackedJourney } from '../lib/journeys.js'
import { shortDate } from '../lib/labels.js'

type Booking = TrackedJourney['booking']

const travelClassLabel = (booking: Booking): string | null => {
	if (!booking?.travelClass) {
		return null
	}
	return booking.travelClass === 'first' ? '1. Klasse' : '2. Klasse'
}

const travellerLabel = (booking: Booking): string | null => {
	if (!booking?.travellerCount) {
		return null
	}
	return booking.travellerCount === 1 ? '1 Reisender' : `${booking.travellerCount} Reisende`
}

/** The one line under a booking: day, trains, and the facts the order carries. */
export const candidateFacts = (candidate: DbImportCandidate): string => {
	const { journey } = candidate
	const trains = journey.legs.map(leg => leg.line).slice(0, 3).join(' \u2192 ')
	const booking = journey.booking
	return [
		candidate.past ? 'vergangen' : null,
		shortDate(journey.legs[0].departure.slice(0, 10)),
		trains,
		booking?.offerName ?? null,
		travelClassLabel(booking),
		travellerLabel(booking),
		booking?.seatReservation ? 'Sitzplatz' : null,
		candidate.duplicate ? 'bereits in deiner Liste' : null,
	].filter((part): part is string => part !== null).join(' \u00b7 ')
}

export const route = (journey: TrackedJourney): string => {
	const destination = journey.legs.at(-1)?.to ?? ''
	return `${journey.legs[0].from} \u2192 ${destination}`
}

/** Booking references preselected on open: every candidate that is not a duplicate. */
export const preselectedRefs = (candidates: DbImportCandidate[]): Set<string> => new Set(candidates
	.filter(candidate => !candidate.duplicate)
	.map(candidate => candidate.journey.source?.externalRef)
	.filter((ref): ref is string => ref !== undefined))

export const chosenCount = (candidates: DbImportCandidate[], chosen: Set<string>): number =>
	candidates.filter(one => one.journey.source && chosen.has(one.journey.source.externalRef)).length
