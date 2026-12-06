import type { TrackedJourney, TrackedLeg } from '../lib/journeys.js'
import { lastEntry } from '../lib/last-entry.js'

export { lastEntry } from '../lib/last-entry.js'

/** Source and ticket marker for facts read from the traveller's DB account. */
export const DB_ACCOUNT = 'db-account'

/** Status of an ended journey whose real arrival was never recorded. */
export const NOT_CAPTURED = 'nicht-erfasst'

/** Separator between facts on one caption line. */
export const FACT_SEPARATOR = ' \u00b7 '

/** A stored journey always has at least one leg. */
export const finalLeg = (legs: readonly TrackedLeg[]): TrackedLeg => lastEntry(legs)

export const route = (journey: TrackedJourney): string =>
	`${journey.legs[0].from} \u2192 ${finalLeg(journey.legs).to}`

/** "ICE 599 -> ICE 1601": the trains as ridden, at most three named. */
export const trainChain = (journey: TrackedJourney): string => {
	const lines = journey.legs.map(leg => leg.line)
	return lines.slice(0, 3).join(' \u2192 ') + (lines.length > 3 ? ' \u2026' : '')
}

export const changesLabel = (journey: TrackedJourney): string => {
	const changes = journey.legs.length - 1
	if (changes === 0) {
		return 'Direkt'
	}
	return changes === 1 ? '1 Umstieg' : `${changes} Umstiege`
}

const FARE_SOURCE_LABELS: Record<string, string> = {
	'search': 'aus der Suche \u00fcbernommen',
	[DB_ACCOUNT]: 'aus der DB-Buchung \u00fcbernommen',
	'manual': 'manuell eingetragen',
}

export const sourceLabel = (journey: TrackedJourney): string | null => {
	if (journey.farePaidEur === null || !journey.fareSource) {
		return null
	}
	return FARE_SOURCE_LABELS[journey.fareSource] ?? null
}

export const countLabel = (count: number): string => `${count} ${count === 1 ? 'Fahrt' : 'Fahrten'}`

/** The departure day of a journey, as the YYYY-MM-DD its first leg starts on. */
export const departureDay = (journey: TrackedJourney): string => journey.legs[0].departure.slice(0, 10)
