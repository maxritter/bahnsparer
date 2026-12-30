// Parsing for the Vendo board and train-run answers. Split from db-vendo.ts,
// which owns the public models and the client.

import type { BoardRow, RunStop, VendoStation } from './db-vendo.js'
import { toShortLid } from './db-api-request.js'
import { hasCancellationNote } from './train-cancellation.js'
import type { Notice, Occupancy } from './types.js'

// ---- Raw shapes ----------------------------------------------------------

export interface RawLoc {
	locationId?: string
	name?: string
	locationType?: string
	evaNr?: string
	coordinates?: { latitude?: number, longitude?: number }
	position?: { latitude?: number, longitude?: number }
}

// `priority` is a string on disruption notes (himNotizen) but a numeric display
// order on attribute notes (attributNotizen) - so it is typed loosely and
// coerced, never called as a string.
interface RawNote { key?: string, text?: string, priority?: string | number }

export interface RawBoardRow {
	zuglaufId?: string
	abgangsDatum?: string
	ezAbgangsDatum?: string
	ankunftsDatum?: string
	ezAnkunftsDatum?: string
	gleis?: string
	ezGleis?: string
	richtung?: string
	abgangsOrt?: { name?: string }
	mitteltext?: string
	kurztext?: string
	zugnummer?: string
	echtzeitNotizen?: RawNote[]
	wagenreihung?: boolean
}

interface RawLoad { klasse?: string, stufe?: number }

interface RawHalt {
	ort?: {
		locationId?: string
		name?: string
		evaNr?: string
		mainMastEvaNr?: string
		position?: { latitude?: number, longitude?: number }
	}
	abgangsDatum?: string
	ezAbgangsDatum?: string
	ankunftsDatum?: string
	ezAnkunftsDatum?: string
	gleis?: string
	ezGleis?: string
	ersatzhaltNotiz?: { typ?: string }
	istZusatzhalt?: boolean
	auslastungsInfos?: RawLoad[]
	echtzeitNotizen?: RawNote[]
}

export interface RawZuglauf {
	produktGattung?: string
	zugnummer?: string
	mitteltext?: string
	kurztext?: string
	halte?: RawHalt[]
	attributNotizen?: RawNote[]
	himNotizen?: RawNote[]
	polylineGroup?: { polylineDesc?: Array<{ coordinates?: Array<{ latitude?: number, longitude?: number }> }> }
}

// ---- Parsing helpers -----------------------------------------------------

const delayMinutes = (planned?: string | null, actual?: string | null): number | null => {
	if (!planned || !actual) {
		return null
	}
	const diff = (new Date(actual).getTime() - new Date(planned).getTime()) / 60000
	return Number.isFinite(diff) ? Math.round(diff) : null
}

/** DB only marks a cancellation as HOCH; everything else is a lesser note. */
const priorityOf = (raw?: string | number): Notice['priority'] => {
	const value = String(raw ?? '').toUpperCase()
	if (value.includes('HOCH') || value === 'HIGH') {
		return 'HOCH'
	}
	if (value.includes('MITTEL') || value === 'MEDIUM') {
		return 'MITTEL'
	}
	return 'NIEDRIG'
}

export const noticesOf = (raw?: RawNote[]): Notice[] => (raw ?? [])
	.map(note => ({ text: (note.text ?? '').trim(), priority: priorityOf(note.priority) }))
	.filter(note => note.text.length > 0)

const occupancyOf = (loads?: RawLoad[]): Occupancy | null => {
	if (!loads || loads.length === 0) {
		return null
	}
	let first = 0
	let second = 0
	for (const load of loads) {
		const klasse = (load.klasse ?? '').toUpperCase()
		if (klasse.includes('1')) {
			first = load.stufe ?? 0
		} else if (klasse.includes('2')) {
			second = load.stufe ?? 0
		}
	}
	return { first, second }
}

const stationKind = (type?: string): VendoStation['kind'] => {
	if (type === 'ADR') {
		return 'address'
	}
	if (type === 'POI') {
		return 'poi'
	}
	return 'station'
}

export const parseLocation = (raw: RawLoc): VendoStation => {
	const coord = raw.coordinates ?? raw.position
	return {
		locationId: raw.locationId ?? '',
		name: raw.name ?? '',
		evaNr: raw.evaNr ?? null,
		lat: typeof coord?.latitude === 'number' ? coord.latitude : null,
		lon: typeof coord?.longitude === 'number' ? coord.longitude : null,
		kind: stationKind(raw.locationType),
	}
}

export const parseBoardRow = (raw: RawBoardRow, arrival: boolean): BoardRow => {
	const planned = arrival ? raw.ankunftsDatum : raw.abgangsDatum
	const actual = arrival ? raw.ezAnkunftsDatum : raw.ezAbgangsDatum
	return {
		zuglaufId: raw.zuglaufId ?? null,
		line: (raw.mitteltext ?? raw.kurztext ?? raw.zugnummer ?? '').trim(),
		towards: (arrival ? raw.abgangsOrt?.name : raw.richtung) ?? '',
		platform: raw.gleis ?? null,
		platformActual: raw.ezGleis && raw.ezGleis !== raw.gleis ? raw.ezGleis : null,
		time: planned ?? '',
		timeActual: actual && actual !== planned ? actual : null,
		delayMinutes: delayMinutes(planned, actual),
		cancelled: hasCancellationNote(raw.echtzeitNotizen),
		notes: noticesOf(raw.echtzeitNotizen).map(note => note.text),
		hasCoachSequence: raw.wagenreihung === true,
	}
}

export const parseHalt = (raw: RawHalt): RunStop => ({
	name: raw.ort?.name ?? '',
	evaNr: raw.ort?.evaNr ?? null,
	...(raw.ort?.locationId ? { locationId: toShortLid(raw.ort.locationId) } : {}),
	mainMastEvaNr: raw.ort?.mainMastEvaNr ?? null,
	arrival: raw.ankunftsDatum ?? null,
	arrivalActual: raw.ezAnkunftsDatum && raw.ezAnkunftsDatum !== raw.ankunftsDatum ? raw.ezAnkunftsDatum : null,
	departure: raw.abgangsDatum ?? null,
	departureActual: raw.ezAbgangsDatum && raw.ezAbgangsDatum !== raw.abgangsDatum ? raw.ezAbgangsDatum : null,
	platform: raw.gleis ?? null,
	platformActual: raw.ezGleis && raw.ezGleis !== raw.gleis ? raw.ezGleis : null,
	cancelled: raw.ersatzhaltNotiz?.typ === 'GECANCELT' || hasCancellationNote(raw.echtzeitNotizen),
	additional: raw.istZusatzhalt === true,
	occupancy: occupancyOf(raw.auslastungsInfos),
	// Pair planned and actual by the SAME event, never mixing planned-departure
	// with live-arrival (that invents a delay). Prefer the departure delay, but
	// fall back to the arrival delay when the departure has no realtime yet - a
	// train dwelling 15 min late has its arrival delay in but not its departure
	// one, and committing to the departure pair would drop that known delay.
	delayMinutes: delayMinutes(raw.abgangsDatum, raw.ezAbgangsDatum)
		?? delayMinutes(raw.ankunftsDatum, raw.ezAnkunftsDatum),
	arrivalDelayMinutes: delayMinutes(raw.ankunftsDatum, raw.ezAnkunftsDatum),
	departureDelayMinutes: delayMinutes(raw.abgangsDatum, raw.ezAbgangsDatum),
	lat: typeof raw.ort?.position?.latitude === 'number' ? raw.ort.position.latitude : null,
	lon: typeof raw.ort?.position?.longitude === 'number' ? raw.ort.position.longitude : null,
})
