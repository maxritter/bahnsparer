import type { TrackedLeg } from './journeys.js'
import {
	booleanValue, firstObject, firstString, lastObject, nestedObject, objectValue, validIso,
} from './db-account-import-values.js'

export interface ParsedSection {
	walking: boolean
	leg: TrackedLeg | null
}

export const findConnection = (document: unknown): Record<string, unknown> | null => {
	const root = objectValue(document)
	if (!root) {
		return null
	}
	const reise = nestedObject(root, 'reise')
	const reiseInfos = nestedObject(reise, 'reiseInfos')
	const reiseDetails = nestedObject(root, 'reiseDetails')
	let connection = nestedObject(reiseInfos, 'verbindung')
		?? nestedObject(reiseDetails, 'verbindung')
		?? nestedObject(root, 'verbindung')
		?? root
	for (let depth = 0; depth < 2; depth++) {
		if (Array.isArray(connection.verbindungsAbschnitte)) {
			return connection
		}
		const wrapped = nestedObject(connection, 'verbindung')
		if (!wrapped) {
			break
		}
		connection = wrapped
	}
	return Array.isArray(connection.verbindungsAbschnitte) ? connection : null
}

const isCancellationNote = (value: unknown): boolean => {
	const note = objectValue(value)
	const text = firstString(note?.text, note?.value)
	return text !== null && /f(?:\u00e4|ae)llt\s+aus/i.test(text)
}

const hasCancellationNote = (section: Record<string, unknown>): boolean =>
	Array.isArray(section.echtzeitNotizen) && section.echtzeitNotizen.some(isCancellationNote)

const isCancelledReplacementStop = (stop: Record<string, unknown> | null): boolean =>
	firstString(nestedObject(stop, 'ersatzhaltNotiz')?.typ) === 'GECANCELT'

const hasCancelledEndpoint = (section: Record<string, unknown>): boolean =>
	booleanValue(section.originCancelled) || booleanValue(section.destinationCancelled)

const hasExplicitCancellation = (
	section: Record<string, unknown>,
	firstStop: Record<string, unknown> | null,
	lastStop: Record<string, unknown> | null,
): boolean => hasCancelledEndpoint(section) || isCancelledReplacementStop(firstStop) ||
	isCancelledReplacementStop(lastStop) || hasCancellationNote(section)

export const parseSection = (section: Record<string, unknown>, nowMs: number): ParsedSection => {
	const vehicle = nestedObject(section, 'verkehrsmittel')
	const product = firstString(vehicle?.produktGattung, section.produktGattung)
	const walking = firstString(section.typ) === 'FUSSWEG' || product === 'WALK'
	if (walking) {
		return { walking: true, leg: null }
	}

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
	if (!from || !to || !departure || !arrival) {
		return { walking: false, leg: null }
	}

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
