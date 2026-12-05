import { DbAccountError, type DbAccountClient } from './db-account.js'
import { bookedJourneyLegs, scheduledArrival } from './journeys.js'
import type {
	DbAccountJourneySource,
	TrackedJourney,
	TrackedLeg,
} from './journeys.js'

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

interface ParsedSection {
	walking: boolean
	leg: TrackedLeg | null
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

const objectValue = (value: unknown): Record<string, unknown> | null =>
	isObject(value) ? value : null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const booleanValue = (value: unknown): boolean => value === true

const nestedObject = (
	value: Record<string, unknown> | null,
	key: string,
): Record<string, unknown> | null => objectValue(value?.[key])

const firstString = (...values: unknown[]): string | null => {
	for (const value of values) {
		const found = stringValue(value)
		if (found) return found
	}
	return null
}

const lastObject = (value: unknown): Record<string, unknown> | null => {
	if (!Array.isArray(value) || value.length === 0) return null
	return objectValue(value[value.length - 1])
}

const firstObject = (value: unknown): Record<string, unknown> | null => {
	if (!Array.isArray(value) || value.length === 0) return null
	return objectValue(value[0])
}

const validIso = (value: unknown): string | null => {
	const iso = stringValue(value)
	return iso && !Number.isNaN(Date.parse(iso)) ? iso : null
}

const findConnection = (document: unknown): Record<string, unknown> | null => {
	const root = objectValue(document)
	if (!root) return null
	const reise = nestedObject(root, 'reise')
	const reiseInfos = nestedObject(reise, 'reiseInfos')
	const reiseDetails = nestedObject(root, 'reiseDetails')
	let connection = nestedObject(reiseInfos, 'verbindung')
		?? nestedObject(reiseDetails, 'verbindung')
		?? nestedObject(root, 'verbindung')
		?? root
	for (let depth = 0; depth < 2; depth++) {
		if (Array.isArray(connection.verbindungsAbschnitte)) return connection
		const wrapped = nestedObject(connection, 'verbindung')
		if (!wrapped) break
		connection = wrapped
	}
	return Array.isArray(connection.verbindungsAbschnitte) ? connection : null
}

const bookingDetails = (document: unknown): Pick<TrackedJourney, 'bookedAt' | 'booking'> => {
	const root = objectValue(document)
	const reise = nestedObject(root, 'reise')
	const standardInfos = nestedObject(reise, 'standardInfos')
	const reiseInfos = nestedObject(reise, 'reiseInfos') ?? {}

	const bookedIso = validIso(standardInfos?.buchungsdatum)
	const offerName = stringValue(reiseInfos.angebotsname)
	const rawClass = stringValue(reiseInfos.klasse)
	const travelClass = rawClass === 'KLASSE_1'
		? 'first' as const
		: rawClass === 'KLASSE_2' ? 'second' as const : undefined
	const travellers = Array.isArray(reiseInfos.reisendenInformation)
		? reiseInfos.reisendenInformation.length
		: 0
	const rawReservations = reiseInfos.reservierungen
	const hasReservationInfo = Array.isArray(rawReservations)
	const reservations = hasReservationInfo ? rawReservations.length : 0

	const orderNumber = stringValue(standardInfos?.auftragsnummer)
	const validity = nestedObject(standardInfos, 'zeitlicheGueltigkeit')
	const validFrom = validIso(validity?.ersterGeltungszeitpunkt)
	const validUntil = validIso(validity?.letzterGeltungszeitpunkt)

	/*
	 * DB's own wording for the direction is not documented, so it is mapped only
	 * when it unambiguously says outbound or return - anything else stays
	 * unknown rather than becoming a guessed label.
	 */
	const rawDirection = stringValue(reiseInfos.fahrtrichtung)
	const direction = rawDirection === null
		? undefined
		: /r(\u00fc|ue)ck/i.test(rawDirection)
			? 'return' as const
			: /hin/i.test(rawDirection) ? 'outbound' as const : undefined

	const wheelchairs = nestedObject(reiseInfos, 'mobilitaetseingeschraenktereisendeInfo')?.anzahlRollstuehle
	const wheelchairSpaces = typeof wheelchairs === 'number' && Number.isFinite(wheelchairs)
		? wheelchairs
		: undefined

	/*
	 * `fgrInfo` is DB's own passenger-rights answer for this order. It is far
	 * stronger evidence than the app's delay-based estimate, and `antragIds`
	 * is the only way to know a claim already exists - without it the app would
	 * keep pushing a traveller toward a second submission.
	 */
	const fgr = nestedObject(reiseInfos, 'fgrInfo')
	const filed = Array.isArray(fgr?.antragIds) ? fgr.antragIds.length : undefined
	const claim = fgr === null || fgr === undefined
		? undefined
		: {
			...(typeof fgr.fgrMoeglich === 'boolean' ? { possible: fgr.fgrMoeglich } : {}),
			...(filed === undefined ? {} : { filedCount: filed }),
			...(typeof fgr.mehrfacheinreichungPossible === 'boolean'
				? { multipleAllowed: fgr.mehrfacheinreichungPossible }
				: {}),
		}

	const booking = {
		...(offerName ? { offerName } : {}),
		...(travelClass ? { travelClass } : {}),
		...(travellers > 0 ? { travellerCount: travellers } : {}),
		...(hasReservationInfo ? { seatReservation: reservations > 0 } : {}),
		...(orderNumber ? { orderNumber } : {}),
		...(validFrom ? { validFrom } : {}),
		...(validUntil ? { validUntil } : {}),
		...(direction ? { direction } : {}),
		...(wheelchairSpaces !== undefined ? { wheelchairSpaces } : {}),
		...(claim && Object.keys(claim).length > 0 ? { claim } : {}),
	}
	return {
		...(bookedIso ? { bookedAt: Date.parse(bookedIso) } : {}),
		...(Object.keys(booking).length > 0 ? { booking } : {}),
	}
}

const hasExplicitCancellation = (
	section: Record<string, unknown>,
	firstStop: Record<string, unknown> | null,
	lastStop: Record<string, unknown> | null,
): boolean => {
	const firstReplacement = nestedObject(firstStop, 'ersatzhaltNotiz')
	const lastReplacement = nestedObject(lastStop, 'ersatzhaltNotiz')
	const cancelledByNote = (Array.isArray(section.echtzeitNotizen) ? section.echtzeitNotizen : [])
		.some(value => {
			const note = objectValue(value)
			const text = firstString(note?.text, note?.value)
			return text !== null && /f(?:\u00e4|ae)llt\s+aus/i.test(text)
		})
	return booleanValue(section.originCancelled)
		|| booleanValue(section.destinationCancelled)
		|| firstString(firstReplacement?.typ) === 'GECANCELT'
		|| firstString(lastReplacement?.typ) === 'GECANCELT'
		|| cancelledByNote
}

const parseSection = (section: Record<string, unknown>, nowMs: number): ParsedSection => {
	const vehicle = nestedObject(section, 'verkehrsmittel')
	const product = firstString(vehicle?.produktGattung, section.produktGattung)
	const walking = firstString(section.typ) === 'FUSSWEG' || product === 'WALK'
	if (walking) return { walking: true, leg: null }

	const start = nestedObject(section, 'startHalt')
	const destination = nestedObject(section, 'zielHalt')
	const origin = nestedObject(section, 'abgangsOrt')
	const arrivalLocation = nestedObject(section, 'ankunftsOrt')
	const departureTime = nestedObject(start, 'abfahrt')
	const arrivalTime = nestedObject(destination, 'ankunft')
	const firstStop = firstObject(section.halte)
	const lastStop = lastObject(section.halte)

	const from = firstString(start?.name, origin?.name)
	const to = firstString(destination?.name, arrivalLocation?.name)
	const departure = validIso(departureTime?.sollzeit) ?? validIso(section.abgangsDatum)
	const arrival = validIso(arrivalTime?.sollzeit) ?? validIso(section.ankunftsDatum)
	if (!from || !to || !departure || !arrival) return { walking: false, leg: null }

	const category = firstString(vehicle?.kategorie, section.kategorie, vehicle?.produktGattung, section.produktGattung)
	const number = firstString(vehicle?.nummer, section.zugNummer, section.verkehrsmittelNummer)
	const generatedLine = [category, number].filter((value): value is string => value !== null).join(' ')
	const line = firstString(vehicle?.name, section.mitteltext, section.kurztext)
		?? (generatedLine || 'Train')
	const explicitActualArrival = validIso(section.ezAnkunftsDatum)
		?? validIso(lastStop?.ezAnkunftsDatum)
		?? validIso(arrivalTime?.ezAnkunftsDatum)

	return {
		walking: false,
		leg: {
			line,
			category,
			number,
			from,
			to,
			fromExtId: firstString(start?.extId, start?.evaNr, origin?.evaNr, origin?.locationId),
			toExtId: firstString(destination?.extId, destination?.evaNr, arrivalLocation?.evaNr, arrivalLocation?.locationId),
			departure,
			arrival,
			fromPlatform: firstString(start?.gleis, firstStop?.gleis),
			toPlatform: firstString(destination?.gleis, lastStop?.gleis),
			fromPlatformActual: firstString(firstStop?.ezGleis),
			toPlatformActual: firstString(lastStop?.ezGleis),
			samePlatformAfter: booleanValue(section.samePlatform)
				|| booleanValue(section.weiterfahrtAmGleichenBahnsteig),
			direction: firstString(vehicle?.richtung, section.richtung),
			actualArrival: explicitActualArrival !== null && Date.parse(explicitActualArrival) <= nowMs
				? explicitActualArrival : null,
			cancelled: hasExplicitCancellation(section, firstStop, lastStop),
		},
	}
}

const normalizedStation = (value: string): string => value
	.toLowerCase()
	.replace(/\u00e4/g, 'ae')
	.replace(/\u00f6/g, 'oe')
	.replace(/\u00fc/g, 'ue')
	.replace(/\u00df/g, 'ss')
	.normalize('NFKD')
	.replace(/[\u0300-\u036f]/g, '')
	.replace(/[^a-z0-9]+/g, ' ')
	.trim()

const normalizedTime = (value: string): string => {
	const wallClock = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(value)
	if (wallClock) return `${wallClock[1]}T${wallClock[2]}`
	return String(Math.floor(new Date(value).getTime() / 60_000))
}

const normalizedEva = (value: string): string => {
	const compact = value.trim().toLowerCase().replace(/\s+/g, '')
	return /^\d+$/.test(compact) ? compact.replace(/^0+(?=\d)/, '') : compact
}

const stationFingerprint = (eva: string | null, name: string): string =>
	eva ? `eva:${normalizedEva(eva)}` : `name:${normalizedStation(name)}`

const trainNumberFingerprint = (number: string | null): string => {
	if (!number) return '-'
	const compact = number.toLowerCase().replace(/\s+/g, '')
	return compact.replace(/^0+(?=\d)/, '')
}

/** Stable schedule identity shared by local, ordered, and saved journeys. */
export const journeyFingerprint = (journey: TrackedJourney): string => {
	const booked = bookedJourneyLegs(journey)
	if (booked.length === 0) return 'db-v2:invalid'
	const legs = booked.map(leg => [
		stationFingerprint(leg.fromExtId, leg.from),
		stationFingerprint(leg.toExtId, leg.to),
		normalizedTime(leg.departure),
		normalizedTime(leg.arrival),
		normalizedStation(leg.category ?? '-'),
		trainNumberFingerprint(leg.number),
	].join('|'))
	return `db-v2|${legs.join('||')}`
}

/** Convert a paid-ticket or saved-trip Vendo document into one tracked journey. */
/**
 * The reserved coach and seat per leg, from the traveller's own DB order.
 *
 * Field names measured 2026-09-01 against a real account response:
 * `reiseInfos.reservierungen[]` carries `zugnummer`, `kategorie`,
 * `abgangsOrt/ankunftsOrt.evaNr` and `wagen[].nummer` plus DB's own seat
 * wording in `wagen[].plaetzeBeschreibung`. A reservation is attached to a leg
 * only when the train or the exact segment matches, so a multi-leg order never
 * shows one leg's seat on another. Anything unmatched stays absent - unknown,
 * not "no reservation".
 *
 * SHORTCUT: the first matching entry wins. `fahrradResStatus` says an order can
 * also carry a bicycle, which would arrive as a second entry for the same train
 * with its own wagen/place wording - and DB's own text is the only honest way to
 * tell the two apart, since the status enum's values are unmeasured (no order
 * with a bicycle has been seen). Split this into one row per matching entry the
 * first time an order carries both.
 */
const reservationsByLeg = (document: unknown, legs: TrackedLeg[]): Array<TrackedLeg['reservation']> => {
	const root = objectValue(document)
	const reiseInfos = nestedObject(nestedObject(root, 'reise'), 'reiseInfos')
	const raw = reiseInfos?.reservierungen
	if (!Array.isArray(raw)) return legs.map(() => undefined)

	const entries = raw.filter(isObject).map(entry => {
		const wagen = Array.isArray(entry.wagen) ? entry.wagen.filter(isObject) : []
		const first = wagen[0]
		return {
			trainNumber: stringValue(entry.zugnummer),
			category: stringValue(entry.kategorie),
			fromEva: stringValue(nestedObject(entry, 'abgangsOrt')?.evaNr),
			toEva: stringValue(nestedObject(entry, 'ankunftsOrt')?.evaNr),
			coach: first ? stringValue(first.nummer) ?? null : null,
			seats: first ? stringValue(first.plaetzeBeschreibung) ?? null : null,
		}
	})

	return legs.map(leg => {
		const match = entries.find(entry => {
			const byTrain = entry.trainNumber !== undefined && leg.number !== null
				&& entry.trainNumber === leg.number
				&& (entry.category === undefined || leg.category === null || entry.category === leg.category)
			const bySegment = entry.fromEva !== undefined && entry.toEva !== undefined
				&& entry.fromEva === leg.fromExtId && entry.toEva === leg.toExtId
			return byTrain || bySegment
		})
		if (!match || (match.coach === null && match.seats === null)) return undefined
		return { coach: match.coach, seats: match.seats }
	})
}

/** Ticket cancellation is distinct from a train cancellation or a cancelled reservation. */
const bookingCancellation = (document: unknown): boolean | undefined => {
	const root = objectValue(document)
	const reise = nestedObject(root, 'reise')
	const nodes = [root, reise, nestedObject(reise, 'standardInfos'),
		nestedObject(reise, 'reiseInfos'), nestedObject(root, 'reiseDetails'), nestedObject(root, 'auftrag')]
	const states = nodes.flatMap(node => [node?.storniertStatus, node?.auftragStatus, node?.status])
	if (states.includes('TEILWEISE_STORNIERT') || states.includes('NICHT_STORNIERT')) return false
	if (states.includes('STORNIERT')) return true
	return undefined
}

export const trackedJourneyFromVendo = (
	document: unknown,
	externalRef: string,
	nowMs: number,
): TrackedJourney | null => {
	if (bookingCancellation(document) === true) return null
	const connection = findConnection(document)
	if (!connection) return null
	const rawSections = connection.verbindungsAbschnitte
	if (!Array.isArray(rawSections) || rawSections.length === 0) return null

	const legs: TrackedLeg[] = []
	for (const raw of rawSections) {
		if (!isObject(raw)) return null
		const parsed = parseSection(raw, nowMs)
		if (parsed.walking) continue
		if (!parsed.leg) return null
		legs.push(parsed.leg)
	}
	if (legs.length === 0) return null

	const seats = reservationsByLeg(document, legs)
	const legsWithSeats = legs.map((leg, index) => (
		seats[index] ? { ...leg, reservation: seats[index] } : leg))

	const details = bookingDetails(document)
	const base: TrackedJourney = {
		id: externalRef,
		createdAt: nowMs,
		...details,
		legs: legsWithSeats,
		farePaidEur: null,
		lastCheckedAt: null,
		...(externalRef.startsWith('db-account:order:') &&
		/\bFlexpreis\b/i.test(details.booking?.offerName ?? '') ? {
			existingTicket: {
				kind: 'flex' as const,
				source: 'db-account' as const,
				validity: 'db-booking' as const,
				boughtWithDb: true,
			},
		} : {}),
	}
	const fingerprint = journeyFingerprint(base)
	return {
		...base,
		source: {
			kind: 'db-account',
			externalRef,
			fingerprint,
			externalRefs: [externalRef],
			...(bookingCancellation(document) === false ? { bookingCancelled: false } : {}),
		},
	}
}

const sourceReferences = (source: DbAccountJourneySource | undefined): string[] => {
	if (!source) return []
	return Array.from(new Set([source.externalRef, ...(source.externalRefs ?? [])]))
}

const sameLegSchedule = (left: TrackedLeg, right: TrackedLeg): boolean =>
	normalizedTime(left.departure) === normalizedTime(right.departure)
	&& normalizedTime(left.arrival) === normalizedTime(right.arrival)
	&& normalizedStation(left.from) === normalizedStation(right.from)
	&& normalizedStation(left.to) === normalizedStation(right.to)

const mergedJourney = (existing: TrackedJourney, imported: TrackedJourney): TrackedJourney => {
	const importedSource = imported.source
	if (!importedSource) return existing
	const existingSource = existing.source?.kind === 'db-account' ? existing.source : undefined
	const externalRefs = Array.from(new Set([
		...sourceReferences(existingSource),
		...sourceReferences(importedSource),
	]))
	const localBooked = existing.bookedLegs ?? existing.legs
	const ticketChoice = existing.routeUpdatedAt !== undefined && existing.routeChangeKind === 'ticket-choice'
	const existingBase = ticketChoice
		? (({ bookedLegs: _bookedLegs, ...withoutBookedLegs }) => withoutBookedLegs)(existing)
		: existing
	const legs = imported.legs.map((leg, index) => {
		const local = localBooked.find(candidate => sameLegSchedule(candidate, leg))
			?? localBooked[index]
		if (!local) return leg
		return {
			...leg,
			actualArrival: local.actualArrival ?? leg.actualArrival,
			cancelled: local.cancelled || leg.cancelled,
		}
	})
	return {
		...existingBase,
		...imported,
		id: existing.id,
		createdAt: existing.createdAt,
		legs: existing.routeUpdatedAt === undefined ? legs : existing.legs,
		...(existing.routeUpdatedAt === undefined ? {} : {
			...(ticketChoice ? {} : { bookedLegs: legs }),
			routeUpdatedAt: existing.routeUpdatedAt,
		}),
		farePaidEur: existing.farePaidEur,
		lastCheckedAt: existing.lastCheckedAt,
		...(existing.options ? { options: existing.options } : {}),
		source: {
			kind: 'db-account',
			externalRef: existingSource?.externalRef ?? importedSource.externalRef,
			fingerprint: importedSource.fingerprint,
			externalRefs,
			...(importedSource.bookingCancelled !== undefined
				? { bookingCancelled: importedSource.bookingCancelled }
				: existingSource?.bookingCancelled === true && sourceReferences(existingSource).includes(importedSource.externalRef)
					? { bookingCancelled: true } : {}),
		},
	}
}

const emptySummary = (): DbAccountImportSummary => ({
	orders: 0,
	saved: 0,
	added: 0,
	updated: 0,
	unchanged: 0,
	duplicates: 0,
	skipped: 0,
	failed: 0,
})

const mergeImported = (
	existing: TrackedJourney[],
	imported: TrackedJourney[],
	summary: DbAccountImportSummary,
): TrackedJourney[] => {
	const journeys = [...existing]
	const byExternalRef = new Map<string, number>()
	const byFingerprint = new Map<string, number>()
	const indexJourney = (journey: TrackedJourney, index: number): void => {
		for (const reference of sourceReferences(journey.source)) byExternalRef.set(reference, index)
		byFingerprint.set(journeyFingerprint(journey), index)
	}
	journeys.forEach(indexJourney)

	for (const candidate of imported) {
		const source = candidate.source
		if (!source) continue
		const externalMatch = sourceReferences(source)
			.map(reference => byExternalRef.get(reference))
			.find((index): index is number => index !== undefined)
		const fingerprintMatch = byFingerprint.get(source.fingerprint)
		const match = externalMatch ?? fingerprintMatch
		if (match === undefined) {
			journeys.push(candidate)
			indexJourney(candidate, journeys.length - 1)
			summary.added++
			continue
		}
		if (externalMatch === undefined) summary.duplicates++
		const merged = mergedJourney(journeys[match], candidate)
		if (JSON.stringify(merged) === JSON.stringify(journeys[match])) summary.unchanged++
		else summary.updated++
		journeys[match] = merged
		indexJourney(merged, match)
	}
	return journeys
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

/** Fetch every current and historical DB-account candidate without committing it. */
export const prepareDbAccountJourneyImport = async (
	client: DbAccountClient,
	nowMs = Date.now(),
): Promise<PreparedDbAccountJourneyImport> => {
	const overview = await client.loadJourneyOverview()
	const summary = emptySummary()
	summary.orders = overview.orders.reduce((count, order) => count + order.customerRequestIds.length, 0)
	summary.saved = overview.saved.length
	const imported: TrackedJourney[] = []
	const cancelledRefs: string[] = []

	for (const order of overview.orders) {
		for (const customerRequestId of order.customerRequestIds) {
			try {
				const document = await client.loadOrderJourney(order.orderNumber, customerRequestId)
				if (bookingCancellation(document) === true) cancelledRefs.push(orderExternalRef(order.orderNumber, customerRequestId))
				const journey = trackedJourneyFromVendo(
					document,
					orderExternalRef(order.orderNumber, customerRequestId),
					nowMs,
				)
				if (journey) imported.push(journey)
				else summary.skipped++
			} catch (error) {
				if (error instanceof DbAccountError && error.status === 401) throw error
				summary.failed++
			}
		}
	}

	for (const saved of overview.saved) {
		try {
			const document = await client.loadSavedJourney(saved.rkUuid)
			if (bookingCancellation(document) === true) cancelledRefs.push(savedExternalRef(saved.rkUuid))
			const journey = trackedJourneyFromVendo(
				document,
				savedExternalRef(saved.rkUuid),
				nowMs,
			)
			if (journey) imported.push(journey)
			else summary.skipped++
		} catch (error) {
			if (error instanceof DbAccountError && error.status === 401) throw error
			summary.failed++
		}
	}

	return { imported, summary, ...(cancelledRefs.length > 0 ? { cancelledRefs } : {}) }
}

/**
 * Whether a fetched booking is already in the local list - by any DB identity
 * it carries, else by the schedule fingerprint. The same test `mergeImported`
 * applies, asked before the merge so a selection sheet can say so per row.
 */
export const isDbAccountDuplicate = (existing: TrackedJourney[], candidate: TrackedJourney): boolean => {
	const source = candidate.source
	if (!source) return false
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
		if (!journey.source || references.length === 0 || !references.every(ref => cancelled.has(ref))) return journey
		if (journey.source.bookingCancelled === true) return journey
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
