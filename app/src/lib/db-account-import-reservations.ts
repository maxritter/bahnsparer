import type { TrackedLeg } from './journeys.js'
import { isObject, nestedObject, objectValue, stringValue } from './db-account-import-values.js'

type JsonObject = Record<string, unknown>

interface ReservationEntry {
	trainNumber: string | null
	category: string | null
	fromEva: string | null
	toEva: string | null
	coach: string | null
	seats: string | null
}

const reservationEntry = (entry: JsonObject): ReservationEntry => {
	const wagen = Array.isArray(entry.wagen) ? entry.wagen.filter(isObject) : []
	const first = wagen[0]
	return {
		trainNumber: stringValue(entry.zugnummer),
		category: stringValue(entry.kategorie),
		fromEva: stringValue(nestedObject(entry, 'abgangsOrt')?.evaNr),
		toEva: stringValue(nestedObject(entry, 'ankunftsOrt')?.evaNr),
		coach: stringValue(first?.nummer),
		seats: stringValue(first?.plaetzeBeschreibung),
	}
}

const sameTrainCategory = (entry: ReservationEntry, leg: TrackedLeg): boolean =>
	leg.category === null || entry.category === leg.category

const matchesTrain = (entry: ReservationEntry, leg: TrackedLeg): boolean =>
	leg.number !== null && entry.trainNumber === leg.number && sameTrainCategory(entry, leg)

const matchesSegment = (entry: ReservationEntry, leg: TrackedLeg): boolean =>
	entry.fromEva === leg.fromExtId && entry.toEva === leg.toExtId

const legReservation = (entries: ReservationEntry[], leg: TrackedLeg): TrackedLeg['reservation'] => {
	const match = entries.find(entry => matchesTrain(entry, leg) || matchesSegment(entry, leg))
	if (!match || (match.coach === null && match.seats === null)) {
		return undefined
	}
	return { coach: match.coach, seats: match.seats }
}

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
export const reservationsByLeg = (document: unknown, legs: TrackedLeg[]): Array<TrackedLeg['reservation']> => {
	const reiseInfos = nestedObject(nestedObject(objectValue(document), 'reise'), 'reiseInfos')
	const raw = reiseInfos?.reservierungen
	if (!Array.isArray(raw)) {
		return legs.map(() => undefined)
	}
	const entries = raw.filter(isObject).map(reservationEntry)
	return legs.map(leg => legReservation(entries, leg))
}
