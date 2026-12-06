import { DbAccountError, type DbAccountClient } from './db-account.js'
import { scheduledArrival, type TrackedJourney } from './journeys.js'
import { journeyFingerprint } from './db-account-import-fingerprint.js'
import {
	emptySummary, mergeImported, sourceReferences, type DbAccountImportSummary,
} from './db-account-import-merge.js'
import { bookingCancellation, trackedJourneyFromVendo } from './db-account-import-vendo.js'

export { journeyFingerprint } from './db-account-import-fingerprint.js'
export { trackedJourneyFromVendo } from './db-account-import-vendo.js'
export type { DbAccountImportSummary } from './db-account-import-merge.js'

/** Merged journeys and their import counts. */
export interface DbAccountImportResult {
	journeys: TrackedJourney[]
	/** Raw account candidates, reusable for a merge against the latest local state. */
	imported: TrackedJourney[]
	summary: DbAccountImportSummary
}

/** Network result before it is committed to a particular local snapshot. */
export interface PreparedDbAccountJourneyImport {
	imported: TrackedJourney[]
	/** Only provider-confirmed complete booking cancellations, never missing orders. */
	cancelledRefs?: string[]
	summary: DbAccountImportSummary
}

/**
 * Merge account candidates into the current local state without removing rows.
 *
 * Pass `baseSummary` only when committing a prepared fetch for the first time.
 * A later rebase against newer local state should omit it and keep the original
 * result summary, so merge counters are not counted twice.
 */
export const mergeDbAccountJourneys = (
	existing: TrackedJourney[],
	imported: TrackedJourney[],
	baseSummary: DbAccountImportSummary = emptySummary(),
): DbAccountImportResult => {
	const summary = { ...baseSummary }
	return {
		journeys: mergeImported(existing, imported, summary),
		imported: [...imported],
		summary,
	}
}

const orderExternalRef = (orderNumber: string, customerRequestId: string): string =>
	`db-account:order:${encodeURIComponent(orderNumber)}:${encodeURIComponent(customerRequestId)}`

const savedExternalRef = (rkUuid: string): string =>
	`db-account:saved:${encodeURIComponent(rkUuid)}`

interface ImportSink {
	imported: TrackedJourney[]
	cancelledRefs: string[]
	summary: DbAccountImportSummary
}

const isExpiredLogin = (error: unknown): boolean => error instanceof DbAccountError && error.status === 401

/**
 * Load one account document; an expired login aborts the import, any other failure is counted.
 * The reference is built inside the try, after the load: an id that cannot be
 * URI-encoded (a lone surrogate) counts as one failed document.
 */
const importDocument = async (
	sink: ImportSink, buildExternalRef: () => string, nowMs: number, load: () => Promise<unknown>,
): Promise<void> => {
	try {
		const document = await load()
		const externalRef = buildExternalRef()
		if (bookingCancellation(document) === true) {
			sink.cancelledRefs.push(externalRef)
		}
		const journey = trackedJourneyFromVendo(document, externalRef, nowMs)
		if (journey) {
			sink.imported.push(journey)
		} else {
			sink.summary.skipped++
		}
	} catch (error) {
		if (isExpiredLogin(error)) {
			throw error
		}
		sink.summary.failed++
	}
}

/** Fetch every current and historical DB-account candidate without committing it. */
export const prepareDbAccountJourneyImport = async (
	client: DbAccountClient,
	nowMs = Date.now(),
): Promise<PreparedDbAccountJourneyImport> => {
	const overview = await client.loadJourneyOverview()
	const sink: ImportSink = { imported: [], cancelledRefs: [], summary: emptySummary() }
	sink.summary.orders = overview.orders.reduce((count, order) => count + order.customerRequestIds.length, 0)
	sink.summary.saved = overview.saved.length

	for (const order of overview.orders) {
		for (const customerRequestId of order.customerRequestIds) {
			await importDocument(sink, () => orderExternalRef(order.orderNumber, customerRequestId), nowMs,
				() => client.loadOrderJourney(order.orderNumber, customerRequestId))
		}
	}
	for (const saved of overview.saved) {
		await importDocument(sink, () => savedExternalRef(saved.rkUuid), nowMs,
			() => client.loadSavedJourney(saved.rkUuid))
	}

	const { imported, summary, cancelledRefs } = sink
	return { imported, summary, ...(cancelledRefs.length > 0 ? { cancelledRefs } : {}) }
}

/**
 * Whether a fetched booking is already in the local list - by any DB identity
 * it carries, else by the schedule fingerprint. The same test `mergeImported`
 * applies, asked before the merge so a selection sheet can say so per row.
 */
export const isDbAccountDuplicate = (existing: TrackedJourney[], candidate: TrackedJourney): boolean => {
	const source = candidate.source
	if (!source) {
		return false
	}
	const references = new Set(sourceReferences(source))
	return existing.some(journey =>
		sourceReferences(journey.source).some(reference => references.has(reference))
		|| journeyFingerprint(journey) === source.fingerprint)
}

/** One fetched booking as the selection sheet (F9) lists it. */
export interface DbImportCandidate {
	journey: TrackedJourney
	/** Already in the list: unchecked by default, the row says so. */
	duplicate: boolean
	/** Its booked arrival lies behind `nowMs`. */
	past: boolean
}

/** The fetched bookings with the two facts the traveller decides by. */
export const dbImportCandidates = (
	prepared: PreparedDbAccountJourneyImport,
	existing: TrackedJourney[],
	nowMs: number,
): DbImportCandidate[] => prepared.imported.map(journey => ({
	journey,
	duplicate: isDbAccountDuplicate(existing, journey),
	past: scheduledArrival(journey) < nowMs,
}))

/**
 * Commit a prepared account import against the latest local journey state.
 *
 * `selection` names the bookings to take by their `externalRef`; without it
 * every fetched booking is merged (the Profil refresh). The counts describe
 * what was merged, so an unchosen duplicate is not reported as one.
 */
export const commitDbAccountJourneyImport = (
	existing: TrackedJourney[],
	prepared: PreparedDbAccountJourneyImport,
	selection?: readonly string[],
): DbAccountImportResult => {
	const chosen = selection ? new Set(selection) : null
	const imported = chosen ? prepared.imported.filter(journey =>
		journey.source !== undefined && chosen.has(journey.source.externalRef)) : prepared.imported
	const result = mergeDbAccountJourneys(existing, imported, prepared.summary)
	const cancelled = new Set(prepared.cancelledRefs ?? [])
	result.journeys = result.journeys.map(journey => {
		const references = sourceReferences(journey.source)
		if (!journey.source || references.length === 0 || !references.every(ref => cancelled.has(ref))) {
			return journey
		}
		if (journey.source.bookingCancelled === true) {
			return journey
		}
		result.summary.updated++
		return { ...journey, source: { ...journey.source, bookingCancelled: true } }
	})
	return result
}

/** Load and idempotently merge every current and historical DB-account ride. */
export const importDbAccountJourneys = async (
	client: DbAccountClient,
	existing: TrackedJourney[],
	nowMs = Date.now(),
): Promise<DbAccountImportResult> => {
	const prepared = await prepareDbAccountJourneyImport(client, nowMs)
	return commitDbAccountJourneyImport(existing, prepared)
}
