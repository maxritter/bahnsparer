import {
	NIGHTJET_STATIONS, NIGHTJET_TRAINS,
	type NightjetStationRecord, type NightjetTrainRecord,
} from './operator-nightjet-stations.generated.js'
import type { OperatorRoute } from './operators.js'
import type { Station } from './types.js'

export const NIGHTJET_ID = 'nightjet'

export interface NightjetRoute extends OperatorRoute {
	origin: Station
	destination: Station
	from: NightjetStationRecord
	to: NightjetStationRecord
	trains: readonly NightjetTrainRecord[]
}

/**
 * Same-building platform wings whose DB EVA id differs from the stop EVA id
 * Nightjet publishes for the exact same station.
 */
const PLATFORM_WING_ALIASES: Readonly<Record<string, string>> = {
	'8011160': '8098160', // Berlin Hbf -> Berlin Hbf (tief)
}

/**
 * City exonyms so German and local station names match in coordinate fallback
 * when a caller has no numeric EVA id.
 */
const EXONYMS: Readonly<Record<string, string>> = {
	roma: 'rom',
	venezia: 'venedig',
	firenze: 'florenz',
	bruxelles: 'bruessel',
	brussels: 'bruessel',
	praha: 'prag',
	brno: 'bruenn',
	warszawa: 'warschau',
	krakow: 'krakau',
	vienna: 'wien',
	munich: 'muenchen',
	cologne: 'koeln',
	zurich: 'zuerich',
}

/**
 * Station qualifiers that distinguish different stations within the same city
 * (e.g. Muenchen Hbf vs Muenchen Ost, Hamburg Hbf vs Hamburg Dammtor).
 */
const QUALIFIERS = new Set([
	'altona', 'bad', 'charlottenburg', 'dammtor', 'flughafen', 'harburg',
	'lichtenberg', 'meidling', 'mestre', 'midi', 'nord', 'ost', 'sbb',
	'sued', 'suedkreuz', 'termini', 'tiburtina', 'west', 'westbahnhof',
])

const STATION_BY_ID = new Map<string, NightjetStationRecord>(
	NIGHTJET_STATIONS.map(station => [station.id, station]),
)

/** Bare train numbers for EuroNight partner trains sold on nightjet.com. */
export const NIGHTJET_EN_NUMBERS: ReadonlySet<string> = new Set(
	NIGHTJET_TRAINS
		.filter(train => train.trainNumber.startsWith('EN '))
		.map(train => train.trainNumber.slice(3).trim()),
)

const normalized = (value: string): string => value
	.toLowerCase()
	.replaceAll('\u00e4', 'ae')
	.replaceAll('\u00f6', 'oe')
	.replaceAll('\u00fc', 'ue')
	.replaceAll('\u00df', 'ss')
	.normalize('NFKD')
	.replaceAll(/[\u0300-\u036f]/g, '')
	.replaceAll(/[^a-z0-9]+/g, ' ')
	.trim()

const tokens = (value: string): string[] => normalized(value)
	.split(/\s+/)
	.filter(token => token.length > 2 && !['hbf', 'bahnhof', 'main', 'station', 'central', 'tief'].includes(token))
	.map(token => EXONYMS[token] ?? token)

const qualifiersOf = (value: string): string[] =>
	tokens(value).filter(token => QUALIFIERS.has(token))

const nameMatchesCandidate = (stationName: string, candidate: NightjetStationRecord): boolean => {
	const wanted = normalized(stationName)
	const candidateNames = [candidate.name, ...(candidate.aliases ?? [])]
	if (candidateNames.some(name => normalized(name) === wanted)) {
		return true
	}
	const wantedTokens = tokens(stationName)
	if (wantedTokens.length === 0) {
		return false
	}
	const wantedQualifiers = qualifiersOf(stationName)
	return candidateNames.some(name => {
		const candidateTokens = tokens(name)
		if (!wantedTokens.some(token => candidateTokens.includes(token))) {
			return false
		}
		const candidateQualifiers = qualifiersOf(name)
		return wantedQualifiers.every(qualifier => candidateQualifiers.includes(qualifier)) &&
			candidateQualifiers.every(qualifier => wantedQualifiers.includes(qualifier))
	})
}

const distanceKm = (left: Station, right: NightjetStationRecord): number => {
	if (left.lat === undefined || left.lon === undefined) {
		return Number.POSITIVE_INFINITY
	}
	const radians = Math.PI / 180
	const lat1 = left.lat * radians
	const lat2 = right.lat * radians
	const dLat = (right.lat - left.lat) * radians
	const dLon = (right.lon - left.lon) * radians
	const a = Math.sin(dLat / 2) ** 2 +
		Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
	return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

const stableExtId = (station: Station): string =>
	(station.extId || station.id).replace(/@p=.*$/, '').trim()

const MAX_FALLBACK_DISTANCE_KM = 2

/** Resolve a DB station to one exact stop in the generated Nightjet network. */
export const resolveNightjetStation = (station: Station): NightjetStationRecord | null => {
	if (/autoreisezug/i.test(station.name)) {
		return null
	}
	const extId = stableExtId(station)
	const direct = STATION_BY_ID.get(extId)
	if (direct) {
		return direct
	}
	const wingId = PLATFORM_WING_ALIASES[extId]
	if (wingId) {
		const wing = STATION_BY_ID.get(wingId)
		if (wing) {
			return wing
		}
	}
	// A 7-digit EVA id that is not in the shipped network or wing alias map
	// identifies a different physical station (e.g. Roma Termini vs Tiburtina,
	// or a car-loading terminal); never fuzzy-match it onto a nearby stop.
	if (/^\d{7}$/.test(extId)) {
		return null
	}
	let best: NightjetStationRecord | null = null
	let bestDistance = Number.POSITIVE_INFINITY
	for (const candidate of NIGHTJET_STATIONS) {
		const distance = distanceKm(station, candidate)
		if (distance > MAX_FALLBACK_DISTANCE_KM || distance >= bestDistance) {
			continue
		}
		if (!nameMatchesCandidate(station.name, candidate)) {
			continue
		}
		best = candidate
		bestDistance = distance
	}
	return best
}

interface ParsedStop {
	eva: string
	pickup: boolean
	dropoff: boolean
}

const parseStop = (entry: string): ParsedStop => {
	const [eva, flags] = entry.split(':')
	return {
		eva: eva ?? '',
		pickup: flags === undefined || flags.includes('p'),
		dropoff: flags === undefined || flags.includes('d'),
	}
}

const trainServesPair = (train: NightjetTrainRecord, fromId: string, toId: string): boolean => {
	let fromIndex = -1
	for (let index = 0; index < train.stops.length; index++) {
		const stop = parseStop(train.stops[index] ?? '')
		if (fromIndex < 0 && stop.eva === fromId && stop.pickup) {
			fromIndex = index
		} else if (fromIndex >= 0 && stop.eva === toId && stop.dropoff) {
			return true
		}
	}
	return false
}

/** Resolve all direct Nightjet/EuroNight trains serving `origin -> destination`, network-free. */
export const resolveNightjetRoute = (
	origin: Station,
	destination: Station,
): NightjetRoute | null => {
	const from = resolveNightjetStation(origin)
	const to = resolveNightjetStation(destination)
	if (!from || !to || from.id === to.id) {
		return null
	}
	const trains = NIGHTJET_TRAINS
		.filter(train => trainServesPair(train, from.id, to.id))
		.sort((left, right) => Number(left.partner) - Number(right.partner) ||
			left.trainNumber.localeCompare(right.trainNumber, 'en'))
	if (trains.length === 0) {
		return null
	}
	return { providerId: NIGHTJET_ID, origin, destination, from, to, trains }
}
