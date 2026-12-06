import { delayLabel, formatClock } from '../lib/filters.js'
import { arrivalDelayMinutes, journeyStatus, type TrackedJourney } from '../lib/journeys.js'
import { FACT_SEPARATOR, finalLeg, NOT_CAPTURED, route } from './JourneyListFormat.js'

const isQuietlyPunctual = (journey: TrackedJourney, now: number, liveJourneyId?: string | null): boolean => {
	if (journey.id === liveJourneyId) {
		return false
	}
	if (journeyStatus(journey, now) === NOT_CAPTURED) {
		return false
	}
	if (finalLeg(journey.legs).cancelled) {
		return false
	}
	const delay = arrivalDelayMinutes(journey)
	return delay !== null && delay < 1
}

/**
 * Consecutive punctual journeys on one route, as one entry (13a, 2026-09-18).
 *
 * A commuter's history was ten equal rows of which the one that mattered - a
 * long delay with a possible claim - stood last. A run of two or more that all
 * arrived on time folds into one row; order stays chronological and every
 * other journey keeps its own row. "Punctual" is `Outcome`'s test, so a missed
 * capture or a cancelled arrival never hides inside a punctual run.
 */
export const punctualRuns = (
	journeys: TrackedJourney[],
	now: number,
	liveJourneyId?: string | null,
): Array<TrackedJourney | TrackedJourney[]> => {
	const entries: Array<TrackedJourney | TrackedJourney[]> = []
	let run: TrackedJourney[] = []
	const flush = (): void => {
		if (run.length >= 2) {
			entries.push(run)
		} else {
			entries.push(...run)
		}
		run = []
	}
	for (const journey of journeys) {
		if (!isQuietlyPunctual(journey, now, liveJourneyId)) {
			flush()
			entries.push(journey)
			continue
		}
		if (run.length > 0 && route(run[0]) !== route(journey)) {
			flush()
		}
		run.push(journey)
	}
	flush()
	return entries
}

export interface JourneyEnding {
	title: string
	detail: string
}

const earlinessLabel = (earlyMinutes: number): string =>
	(earlyMinutes > 0 ? `${earlyMinutes} min vor Plan` : 'wie geplant')

/*
 * How the journey ended, as one sentence above the two times (2a,
 * 2026-09-18). Same rule as `Outcome`: under a minute is punctual. A missed
 * capture and a cancelled arrival get no sentence - the row's chip and the
 * time below already say "nicht erfasst" / "Ausgefallen", and a third
 * telling is the redundancy this release removes. Earliness is read from the
 * two shown times; `arrivalDelayMinutes` reports an early arrival as 0 on
 * purpose.
 */
export const journeyEnding = (
	plannedArrival: string,
	arrived: string | null | undefined,
	delay: number | null,
): JourneyEnding | null => {
	if (!arrived || delay === null) {
		return null
	}
	if (delay >= 1) {
		return { title: `${delayLabel(delay)} sp\u00e4ter angekommen`, detail: formatClock(arrived) }
	}
	const earlyMinutes = Math.max(0, Math.round((Date.parse(plannedArrival) - Date.parse(arrived)) / 60_000))
	return {
		title: 'P\u00fcnktlich angekommen',
		detail: `${formatClock(arrived)}${FACT_SEPARATOR}${earlinessLabel(earlyMinutes)}`,
	}
}
