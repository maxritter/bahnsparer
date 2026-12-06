import type { DbAccountJourneySource, TrackedJourney, TrackedLeg } from './journeys.js'
import { journeyFingerprint } from './db-account-import-fingerprint.js'
import { normalizedStation, normalizedTime } from './db-account-import-values.js'

/** Counts from one non-destructive account import. */
export interface DbAccountImportSummary {
	orders: number
	saved: number
	added: number
	updated: number
	unchanged: number
	duplicates: number
	skipped: number
	failed: number
}

export const DB_ACCOUNT_SOURCE = 'db-account'

export const emptySummary = (): DbAccountImportSummary => ({
	orders: 0,
	saved: 0,
	added: 0,
	updated: 0,
	unchanged: 0,
	duplicates: 0,
	skipped: 0,
	failed: 0,
})

export const sourceReferences = (source: DbAccountJourneySource | undefined): string[] => {
	if (!source) {
		return []
	}
	return Array.from(new Set([source.externalRef, ...(source.externalRefs ?? [])]))
}

const sameLegTimes = (left: TrackedLeg, right: TrackedLeg): boolean =>
	normalizedTime(left.departure) === normalizedTime(right.departure)
	&& normalizedTime(left.arrival) === normalizedTime(right.arrival)

const sameLegStations = (left: TrackedLeg, right: TrackedLeg): boolean =>
	normalizedStation(left.from) === normalizedStation(right.from)
	&& normalizedStation(left.to) === normalizedStation(right.to)

const sameLegSchedule = (left: TrackedLeg, right: TrackedLeg): boolean =>
	sameLegTimes(left, right) && sameLegStations(left, right)

/** Imported legs keep live facts the device already observed for the same booked leg. */
const mergedLegs = (importedLegs: TrackedLeg[], localBooked: TrackedLeg[]): TrackedLeg[] =>
	importedLegs.map((leg, index) => {
		const local = localBooked.find(candidate => sameLegSchedule(candidate, leg))
			?? localBooked[index]
		if (!local) {
			return leg
		}
		return {
			...leg,
			actualArrival: local.actualArrival ?? leg.actualArrival,
			cancelled: local.cancelled || leg.cancelled,
		}
	})

const withoutBookedLegs = ({ bookedLegs: _bookedLegs, ...rest }: TrackedJourney): Omit<TrackedJourney, 'bookedLegs'> =>
	rest

/**
 * A locally changed route keeps its current legs. The imported booking then
 * becomes the booked baseline, unless the change was a ticket choice.
 */
const routeFields = (
	existing: TrackedJourney, ticketChoice: boolean, legs: TrackedLeg[],
): Pick<TrackedJourney, 'legs' | 'bookedLegs' | 'routeUpdatedAt'> => {
	if (existing.routeUpdatedAt === undefined) {
		return { legs }
	}
	if (ticketChoice) {
		return { legs: existing.legs, routeUpdatedAt: existing.routeUpdatedAt }
	}
	return { legs: existing.legs, bookedLegs: legs, routeUpdatedAt: existing.routeUpdatedAt }
}

/** A provider answer wins; without one, only a cancellation proven for this identity is kept. */
const cancellationFlag = (
	existingSource: DbAccountJourneySource | undefined,
	importedSource: DbAccountJourneySource,
): Pick<DbAccountJourneySource, 'bookingCancelled'> => {
	if (importedSource.bookingCancelled !== undefined) {
		return { bookingCancelled: importedSource.bookingCancelled }
	}
	const provenCancelled = existingSource?.bookingCancelled === true &&
		sourceReferences(existingSource).includes(importedSource.externalRef)
	return provenCancelled ? { bookingCancelled: true } : {}
}

const mergedSource = (
	existingSource: DbAccountJourneySource | undefined,
	importedSource: DbAccountJourneySource,
): DbAccountJourneySource => ({
	kind: DB_ACCOUNT_SOURCE,
	externalRef: existingSource?.externalRef ?? importedSource.externalRef,
	fingerprint: importedSource.fingerprint,
	externalRefs: Array.from(new Set([
		...sourceReferences(existingSource),
		...sourceReferences(importedSource),
	])),
	...cancellationFlag(existingSource, importedSource),
})

const isTicketChoice = (journey: TrackedJourney): boolean =>
	journey.routeUpdatedAt !== undefined && journey.routeChangeKind === 'ticket-choice'

const mergedJourney = (existing: TrackedJourney, imported: TrackedJourney): TrackedJourney => {
	const importedSource = imported.source
	if (!importedSource) {
		return existing
	}
	const existingSource = existing.source?.kind === DB_ACCOUNT_SOURCE ? existing.source : undefined
	const ticketChoice = isTicketChoice(existing)
	const legs = mergedLegs(imported.legs, existing.bookedLegs ?? existing.legs)
	return {
		...(ticketChoice ? withoutBookedLegs(existing) : existing),
		...imported,
		id: existing.id,
		createdAt: existing.createdAt,
		...routeFields(existing, ticketChoice, legs),
		farePaidEur: existing.farePaidEur,
		lastCheckedAt: existing.lastCheckedAt,
		...(existing.options ? { options: existing.options } : {}),
		source: mergedSource(existingSource, importedSource),
	}
}

/** Positions of local journeys by every DB identity and by schedule fingerprint. */
const createJourneyIndex = (journeys: TrackedJourney[]): {
	add: (journey: TrackedJourney, index: number) => void
	externalMatch: (source: DbAccountJourneySource) => number | undefined
	fingerprintMatch: (source: DbAccountJourneySource) => number | undefined
} => {
	const byExternalRef = new Map<string, number>()
	const byFingerprint = new Map<string, number>()
	const add = (journey: TrackedJourney, index: number): void => {
		for (const reference of sourceReferences(journey.source)) {
			byExternalRef.set(reference, index)
		}
		byFingerprint.set(journeyFingerprint(journey), index)
	}
	for (const [index, journey] of journeys.entries()) {
		add(journey, index)
	}
	return {
		add,
		externalMatch: source => sourceReferences(source)
			.map(reference => byExternalRef.get(reference))
			.find((index): index is number => index !== undefined),
		fingerprintMatch: source => byFingerprint.get(source.fingerprint),
	}
}

export const mergeImported = (
	existing: TrackedJourney[],
	imported: TrackedJourney[],
	summary: DbAccountImportSummary,
): TrackedJourney[] => {
	const journeys = [...existing]
	const index = createJourneyIndex(journeys)
	for (const candidate of imported) {
		const source = candidate.source
		if (!source) {
			continue
		}
		const externalMatch = index.externalMatch(source)
		const match = externalMatch ?? index.fingerprintMatch(source)
		if (match === undefined) {
			journeys.push(candidate)
			index.add(candidate, journeys.length - 1)
			summary.added++
			continue
		}
		if (externalMatch === undefined) {
			summary.duplicates++
		}
		const merged = mergedJourney(journeys[match], candidate)
		if (JSON.stringify(merged) === JSON.stringify(journeys[match])) {
			summary.unchanged++
		} else {
			summary.updated++
		}
		journeys[match] = merged
		index.add(merged, match)
	}
	return journeys
}
