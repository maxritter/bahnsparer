// Parsing for one int.bahn.de journey section (a leg), and the occupancy and
// realtime values it shares with the whole journey. Split from
// db-api-journey.ts.

import { uicFromLid } from './provider-network.js'
import type { RawAttribute, RawHalt, RawLoad, RawSection, RawTime } from './db-api-raw.js'
import type { Leg, Occupancy, Realtime } from './types.js'

/**
 * Onboard facilities worth showing. DB sends a long, partly duplicated list of
 * `zugattribute`; only the categories a traveller actually decides on are kept,
 * and each is reduced to a short label so a row of them stays readable.
 */
const AMENITY_LABELS: Record<string, string> = {
	BORDBISTRO: 'Bordbistro',
	BORDRESTAURANT: 'Bordrestaurant',
	FAHRRADMITNAHME: 'Fahrrad',
	BARRIEREFREI: 'Barrierefrei',
	SPRINTER: 'Sprinter',
	WLAN: 'WLAN',
}

/** Selected DB attribute keys under `kategorie: 'INFORMATION'` worth surfacing. */
const AMENITY_BY_KEY: Record<string, string> = {
	CK: 'Komfort Check-in',
	WV: 'WLAN',
}

const STOP_RESTRICTION_KEYS = new Set([
	'text.realtime.stop.exit.disabled',
	'text.realtime.stop.entry.disabled',
])

const amenitiesOf = (attributes: RawAttribute[] | undefined): string[] => {
	if (!attributes) {
		return []
	}
	const labels: string[] = []
	for (const attribute of attributes) {
		const label = AMENITY_LABELS[attribute.kategorie ?? ''] ?? AMENITY_BY_KEY[attribute.key ?? '']
		if (label && !labels.includes(label)) {
			labels.push(label)
		}
	}
	return labels
}

const reservationRequiredOf = (attributes: RawAttribute[] | undefined): boolean =>
	attributes?.some(attribute =>
		attribute.key === 'RP' || attribute.kategorie === 'RESERVIERUNGSPFLICHT') ?? false

const stopRestrictionOf = (halt: RawHalt | undefined): string | null => {
	const note = halt?.risNotizen?.find(item =>
		STOP_RESTRICTION_KEYS.has(item.key ?? '') && typeof item.value === 'string' && item.value.trim().length > 0)
	return note?.value?.trim() ?? null
}

const operatorOf = (attributes: RawAttribute[] | undefined): string | null =>
	attributes?.find(attribute => attribute.kategorie === 'BEF\u00d6RDERER')?.value?.trim() || null

const firstClassUnavailable = (attributes: RawAttribute[] | undefined): boolean =>
	attributes?.some(attribute =>
		(attribute.key === 'K2' || attribute.key === 'J2') &&
		/nur 2\. klasse/i.test(attribute.value ?? '')) ?? false

export const occupancyOf = (loads: RawLoad[] | undefined): Occupancy | null => {
	if (!loads?.length) {
		return null
	}
	let first = 0
	let second = 0
	for (const load of loads) {
		const level = typeof load.stufe === 'number' ? load.stufe : 0
		if (load.klasse === 'KLASSE_1') {
			first = Math.max(first, level)
		}
		if (load.klasse === 'KLASSE_2') {
			second = Math.max(second, level)
		}
	}
	return first === 0 && second === 0 ? null : { first, second }
}

/**
 * DB's prognosis for one time, or null when it has none.
 *
 * Null is load-bearing: a train that has not started carries no `echtzeit` at
 * all, and reporting that as zero minutes would render "on time" for every
 * connection in a calendar built weeks ahead.
 */
export const realtimeOf = (time: RawTime | undefined): Realtime | null => {
	const planned = time?.sollzeit
	const actual = time?.echtzeit
	if (!planned || !actual) {
		return null
	}
	const delta = new Date(actual).getTime() - new Date(planned).getTime()
	if (Number.isNaN(delta)) {
		return null
	}
	return { actual, delayMinutes: Math.round(delta / 60000) }
}

export const lastOf = <T>(items: T[] | undefined): T | undefined =>
	items && items.length > 0 ? items.at(-1) : undefined

export const parseLeg = (section: RawSection): Leg => ({
	line: section.verkehrsmittel?.name ?? 'Fu\u00dfweg',
	product: section.verkehrsmittel?.produktGattung ?? 'WALK',
	category: section.verkehrsmittel?.kategorie ?? null,
	number: section.verkehrsmittel?.nummer ?? null,
	from: section.startHalt?.name ?? '',
	to: section.zielHalt?.name ?? '',
	fromExtId: section.startHalt?.extId ?? null,
	toExtId: section.zielHalt?.extId ?? null,
	// startHalt carries no handle; the stop list does, and its ends are this
	// leg's ends - the same pair the platform fields below are read from.
	fromUic: uicFromLid(section.halte?.[0]?.id ?? ''),
	toUic: uicFromLid(lastOf(section.halte)?.id ?? ''),
	departure: section.startHalt?.abfahrt?.sollzeit ?? '',
	arrival: section.zielHalt?.ankunft?.sollzeit ?? '',
	fromPlatform: section.startHalt?.gleis ?? section.halte?.[0]?.gleis ?? null,
	toPlatform: section.zielHalt?.gleis ?? lastOf(section.halte)?.gleis ?? null,
	// ezGleis only ever appears on the stop list, never on startHalt/zielHalt.
	fromPlatformActual: section.halte?.[0]?.ezGleis ?? null,
	toPlatformActual: lastOf(section.halte)?.ezGleis ?? null,
	departureRealtime: realtimeOf(section.startHalt?.abfahrt),
	arrivalRealtime: realtimeOf(section.zielHalt?.ankunft),
	samePlatformAfter: section.samePlatform === true,
	direction: section.verkehrsmittel?.richtung ?? null,
	...(section.journeyId ? { journeyId: section.journeyId } : {}),
	amenities: amenitiesOf(section.verkehrsmittel?.zugattribute),
	operator: operatorOf(section.verkehrsmittel?.zugattribute),
	firstClassUnavailable: firstClassUnavailable(section.verkehrsmittel?.zugattribute),
	...(reservationRequiredOf(section.verkehrsmittel?.zugattribute) ? { reservationRequired: true } : {}),
	...(stopRestrictionOf(section.halte?.[0]) ? { fromStopNote: stopRestrictionOf(section.halte?.[0]) } : {}),
	...(stopRestrictionOf(lastOf(section.halte)) ? { toStopNote: stopRestrictionOf(lastOf(section.halte)) } : {}),
	occupancy: occupancyOf(section.auslastungsmeldungen),
	cancelled: section.originCancelled === true || section.destinationCancelled === true,
})
