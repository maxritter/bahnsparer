import type { TrackedJourney, TrackedLeg } from './journeys.js'
import { bookingDetails } from './db-account-import-booking.js'
import { reservationsByLeg } from './db-account-import-reservations.js'
import { journeyFingerprint } from './db-account-import-fingerprint.js'
import { DB_ACCOUNT_SOURCE } from './db-account-import-merge.js'
import { findConnection, parseSection } from './db-account-import-sections.js'
import { isObject, nestedObject, objectValue } from './db-account-import-values.js'

/** Ticket cancellation is distinct from a train cancellation or a cancelled reservation. */
export const bookingCancellation = (document: unknown): boolean | undefined => {
	const root = objectValue(document)
	const reise = nestedObject(root, 'reise')
	const nodes = [root, reise, nestedObject(reise, 'standardInfos'),
		nestedObject(reise, 'reiseInfos'), nestedObject(root, 'reiseDetails'), nestedObject(root, 'auftrag')]
	const states = new Set(nodes.flatMap(node => [node?.storniertStatus, node?.auftragStatus, node?.status]))
	if (states.has('TEILWEISE_STORNIERT') || states.has('NICHT_STORNIERT')) {
		return false
	}
	if (states.has('STORNIERT')) {
		return true
	}
	return undefined
}

/** Rail legs of a Vendo connection; null when any non-walking section is unreadable. */
const connectionLegs = (document: unknown, nowMs: number): TrackedLeg[] | null => {
	const rawSections = findConnection(document)?.verbindungsAbschnitte
	if (!Array.isArray(rawSections) || rawSections.length === 0) {
		return null
	}
	const legs: TrackedLeg[] = []
	for (const raw of rawSections) {
		const parsed = isObject(raw) ? parseSection(raw, nowMs) : null
		if (!parsed || (!parsed.walking && !parsed.leg)) {
			return null
		}
		if (parsed.leg) {
			legs.push(parsed.leg)
		}
	}
	return legs.length > 0 ? legs : null
}

const withReservations = (document: unknown, legs: TrackedLeg[]): TrackedLeg[] => {
	const seats = reservationsByLeg(document, legs)
	return legs.map((leg, index) => {
		const reservation = seats[index]
		return reservation ? { ...leg, reservation } : leg
	})
}

/** A Flexpreis DB order already is a flexible ticket for any train on its route. */
const existingFlexTicket = (
	externalRef: string, offerName: string | undefined,
): Pick<TrackedJourney, 'existingTicket'> => {
	if (!externalRef.startsWith('db-account:order:') || !/\bFlexpreis\b/i.test(offerName ?? '')) {
		return {}
	}
	return {
		existingTicket: {
			kind: 'flex',
			source: DB_ACCOUNT_SOURCE,
			validity: 'db-booking',
			boughtWithDb: true,
		},
	}
}

/** Convert a paid-ticket or saved-trip Vendo document into one tracked journey. */
export const trackedJourneyFromVendo = (
	document: unknown,
	externalRef: string,
	nowMs: number,
): TrackedJourney | null => {
	const cancellation = bookingCancellation(document)
	if (cancellation === true) {
		return null
	}
	const legs = connectionLegs(document, nowMs)
	if (!legs) {
		return null
	}
	const details = bookingDetails(document)
	const base: TrackedJourney = {
		id: externalRef,
		createdAt: nowMs,
		...details,
		legs: withReservations(document, legs),
		farePaidEur: null,
		lastCheckedAt: null,
		...existingFlexTicket(externalRef, details.booking?.offerName),
	}
	return {
		...base,
		source: {
			kind: DB_ACCOUNT_SOURCE,
			externalRef,
			fingerprint: journeyFingerprint(base),
			externalRefs: [externalRef],
			...(cancellation === false ? { bookingCancelled: false } : {}),
		},
	}
}
