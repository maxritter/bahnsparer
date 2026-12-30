// Parsing for one Vendo journey section (a leg) and the station, notice and
// occupancy values it shares with the whole journey. Split from
// db-vendo-fares-journey.ts.

import { idTextOf, numberOf, objectOf, objectsOf, textOf, type JsonObject } from './db-vendo-fares-json.js'
import type { Leg, Notice, Occupancy, Realtime, Station } from './types.js'

const shortLocationId = (id: string): string =>
	id.replaceAll(/@p=\d+/g, '').replaceAll(/@i=[^@]*/g, '')

export const occupancyOf = (value: unknown): Occupancy | null => {
	let first = 0
	let second = 0
	for (const load of objectsOf(value)) {
		const level = numberOf(load.stufe) ?? 0
		if (load.klasse === 'KLASSE_1') {
			first = Math.max(first, level)
		}
		if (load.klasse === 'KLASSE_2') {
			second = Math.max(second, level)
		}
	}
	return first === 0 && second === 0 ? null : { first, second }
}

export const realtimeOf = (planned: string | null, actual: string | null): Realtime | null => {
	if (!planned || !actual) {
		return null
	}
	const delta = new Date(actual).getTime() - new Date(planned).getTime()
	return Number.isNaN(delta) ? null : { actual, delayMinutes: Math.round(delta / 60000) }
}

const priorityOf = (value: unknown): Notice['priority'] => {
	const priority = idTextOf(value).toUpperCase()
	if (priority.includes('HOCH') || priority === 'HIGH') {
		return 'HOCH'
	}
	if (priority.includes('MITTEL') || priority === 'MEDIUM') {
		return 'MITTEL'
	}
	return 'NIEDRIG'
}

export const noticesOf = (...values: unknown[]): Notice[] => {
	const seen = new Set<string>()
	const notices: Notice[] = []
	for (const value of values) {
		for (const raw of objectsOf(value)) {
			const text = (textOf(raw.text) ?? textOf(raw.textLang) ?? '').trim()
			if (!text || text === 'textDefault' || seen.has(text)) {
				continue
			}
			seen.add(text)
			notices.push({ text, priority: priorityOf(raw.priority ?? raw.prioritaet) })
		}
	}
	const rank = { HOCH: 0, MITTEL: 1, NIEDRIG: 2 }
	return notices.sort((a, b) => rank[a.priority] - rank[b.priority])
}

export const locationOf = (value: unknown): Station => {
	const raw = objectOf(value) ?? {}
	const coordinates = objectOf(raw.position) ?? objectOf(raw.coordinates)
	const lat = numberOf(coordinates?.latitude)
	const lon = numberOf(coordinates?.longitude)
	return {
		id: shortLocationId(textOf(raw.locationId) ?? ''),
		extId: idTextOf(raw.evaNr),
		name: textOf(raw.name) ?? '',
		...(lat === null ? {} : { lat }),
		...(lon === null ? {} : { lon }),
	}
}

const haltCancelled = (halt: JsonObject): boolean => objectOf(halt.ersatzhaltNotiz)?.typ === 'GECANCELT'

export const lastOf = <T>(items: T[]): T | undefined => items.at(-1)

const AMENITIES: Record<string, string> = {
	BR: 'Bordrestaurant',
	CK: 'Komfort Check-in',
	FB: 'Fahrrad',
	FR: 'Fahrrad',
	IT: 'Sprinter',
	WV: 'WLAN',
}

/** Vendo product names that differ from the web API's; every other name is the same. */
const PRODUCT_ALIASES = new Map<string, string>([
	['IC_EC', 'EC_IC'],
	['IC', 'EC_IC'],
	['EC', 'EC_IC'],
	['RB', 'REGIONAL'],
	['RE', 'REGIONAL'],
	['S', 'SBAHN'],
	['U', 'UBAHN'],
	['STR', 'TRAM'],
	['SONSTIGE', 'BUS'],
])

const productOf = (raw: string | null): string => {
	if (raw === null) {
		return ''
	}
	return PRODUCT_ALIASES.get(raw) ?? raw
}

type Vehicle = Pick<Leg, 'line' | 'product' | 'category' | 'number'>

const WALK: Vehicle = { line: 'Fu\u00dfweg', product: 'WALK', category: null, number: null }

const vehicleOf = (section: JsonObject): Vehicle => {
	if (section.typ === 'FUSSWEG') {
		return WALK
	}
	return {
		line: textOf(section.mitteltext) ?? textOf(section.kurztext) ?? '',
		product: productOf(textOf(section.produktGattung)),
		category: textOf(section.kurztext),
		number: idTextOf(section.zugNummer ?? section.verkehrsmittelNummer).trim() || null,
	}
}

const amenitiesOf = (attributes: JsonObject[]): string[] => [...new Set(attributes
	.map(attribute => AMENITIES[textOf(attribute.key) ?? ''])
	.filter((label): label is string => Boolean(label)))]

const SECOND_CLASS_ONLY = /nur 2\. klasse/i

const secondClassOnly = (attribute: JsonObject): boolean =>
	(attribute.key === 'K2' || attribute.key === 'J2') && SECOND_CLASS_ONLY.test(textOf(attribute.text) ?? '')

const reservationRequiredOf = (attributes: JsonObject[]): boolean =>
	attributes.some(attribute =>
		attribute.key === 'RP' || attribute.kategorie === 'RESERVIERUNGSPFLICHT')

const CANCELLED_NOTE = /f\u00e4llt aus/i

const sectionCancelled = (firstHalt: JsonObject | undefined, lastHalt: JsonObject | undefined, notes: Notice[]): boolean =>
	Boolean(firstHalt && haltCancelled(firstHalt)) ||
	Boolean(lastHalt && haltCancelled(lastHalt)) ||
	notes.some(note => CANCELLED_NOTE.test(note.text))

export const legOf = (section: JsonObject): Leg => {
	const from = locationOf(section.abgangsOrt)
	const to = locationOf(section.ankunftsOrt)
	const halts = objectsOf(section.halte)
	const firstHalt = halts[0]
	const lastHalt = lastOf(halts)
	const attributes = objectsOf(section.attributNotizen)
	const plannedDeparture = textOf(section.abgangsDatum)
	const plannedArrival = textOf(section.ankunftsDatum)
	return {
		...vehicleOf(section),
		from: from.name,
		to: to.name,
		fromExtId: from.extId || null,
		toExtId: to.extId || null,
		fromUic: null,
		toUic: null,
		departure: plannedDeparture ?? '',
		arrival: plannedArrival ?? '',
		fromPlatform: textOf(firstHalt?.gleis),
		toPlatform: textOf(lastHalt?.gleis),
		fromPlatformActual: textOf(firstHalt?.ezGleis),
		toPlatformActual: textOf(lastHalt?.ezGleis),
		departureRealtime: realtimeOf(plannedDeparture, textOf(section.ezAbgangsDatum)),
		arrivalRealtime: realtimeOf(plannedArrival, textOf(section.ezAnkunftsDatum)),
		samePlatformAfter: section.weiterfahrtAmGleichenBahnsteig === true,
		direction: textOf(section.richtung),
		...(textOf(section.zuglaufId) ?? textOf(section.journeyId)
			? { journeyId: textOf(section.zuglaufId) ?? textOf(section.journeyId) }
			: {}),
		amenities: amenitiesOf(attributes),
		operator: textOf(attributes.find(attribute => attribute.key === 'OP')?.text),
		firstClassUnavailable: attributes.some(secondClassOnly),
		...(reservationRequiredOf(attributes) ? { reservationRequired: true } : {}),
		occupancy: occupancyOf(section.auslastungsInfos),
		cancelled: sectionCancelled(firstHalt, lastHalt, noticesOf(section.echtzeitNotizen)),
	}
}
