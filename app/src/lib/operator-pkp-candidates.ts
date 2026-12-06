// Read PKP Intercity's journey search into dated candidates for the opened day.

import { sellerStationsMatch, type SellerItinerary, type SellerItineraryLeg, type SellerStationIdentity } from './seller-match.js'
import { sellerExplicitInstant } from './seller-request.js'
import { resolvePkpOperatorReturnedStation } from './operator-pkp-stations.js'

export const PKP_OPERATOR_MAX_CANDIDATES = 8

const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
const MAX_TRAINS = 3

export interface PkpCandidate {
	id: string
	itinerary: SellerItinerary
	departure: string
	arrival: string
}

/** The two requested ends a candidate is priced for. */
export interface PkpCandidateRoute {
	originIdentity: SellerStationIdentity
	destinationIdentity: SellerStationIdentity
}

type TimedLeg = SellerItineraryLeg & { departure: string, arrival: string }

interface ParsedLeg {
	leg: TimedLeg
	signature: string
}

export const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const integer = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

const stringArray = (value: unknown): readonly string[] | null =>
	Array.isArray(value) && value.every(item => typeof item === 'string')
		? value
		: null

const explicitLocalInstant = (value: unknown): string | null => {
	const local = stringValue(value)
	return local && LOCAL_DATE_TIME.test(local)
		? sellerExplicitInstant(local.replace(' ', 'T'))
		: null
}

const legCodes = (
	leg: Record<string, unknown> | null,
): { originCode: number, destinationCode: number, trainNumber: number } | null => {
	const originCode = integer(leg?.stacjaWyjazdu)
	const destinationCode = integer(leg?.stacjaPrzyjazdu)
	const trainNumber = integer(leg?.nrPociagu)
	if (originCode === null || destinationCode === null || trainNumber === null) {
		return null
	}
	return { originCode, destinationCode, trainNumber }
}

const legTimes = (leg: Record<string, unknown> | null): { departure: string, arrival: string } | null => {
	const departure = explicitLocalInstant(leg?.dataWyjazdu)
	const arrival = explicitLocalInstant(leg?.dataPrzyjazdu)
	if (!departure || !arrival || Date.parse(arrival) <= Date.parse(departure)) {
		return null
	}
	return { departure, arrival }
}

const parsedLeg = (value: unknown): ParsedLeg | null => {
	const leg = objectValue(value)
	const codes = legCodes(leg)
	const trainCategory = stringValue(leg?.kategoriaPociagu)
	const times = legTimes(leg)
	if (!codes || !trainCategory || !times || !stringArray(leg?.uwagi)) {
		return null
	}
	const origin = resolvePkpOperatorReturnedStation(codes.originCode)
	const destination = resolvePkpOperatorReturnedStation(codes.destinationCode)
	if (!origin || !destination) {
		return null
	}
	return {
		leg: {
			mode: 'rail', origin, destination, departure: times.departure, arrival: times.arrival,
			trainCategory, trainNumber: String(codes.trainNumber),
		},
		signature: `${codes.trainNumber}:${codes.originCode}:${codes.destinationCode}:${times.departure}`,
	}
}

const chainedLegs = (values: readonly unknown[]): { legs: TimedLeg[], signature: string[] } | null => {
	const legs: TimedLeg[] = []
	const signature: string[] = []
	for (const value of values) {
		const parsed = parsedLeg(value)
		if (!parsed) {
			return null
		}
		const previous = legs.at(-1)
		if (previous?.destination && !sellerStationsMatch(previous.destination, parsed.leg.origin)) {
			return null
		}
		legs.push(parsed.leg)
		signature.push(parsed.signature)
	}
	return { legs, signature }
}

const presaleConnection = (raw: Record<string, unknown>): boolean =>
	raw.dostepneWPrzedsprzedazy === true && integer(raw.idPolaczenia) !== null

const trainList = (value: unknown): value is unknown[] =>
	Array.isArray(value) && value.length > 0 && value.length <= MAX_TRAINS

const matchesSummary = (
	raw: Record<string, unknown>,
	first: TimedLeg,
	last: TimedLeg,
	isoDay: string,
): boolean =>
	first.departure.slice(0, 10) === isoDay &&
	explicitLocalInstant(raw.dataWyjazdu) === first.departure &&
	explicitLocalInstant(raw.dataPrzyjazdu) === last.arrival

const candidateFrom = (
	value: unknown,
	route: PkpCandidateRoute,
	isoDay: string,
): PkpCandidate | null => {
	const raw = objectValue(value)
	if (!raw || !presaleConnection(raw) || !trainList(raw.pociagi)) {
		return null
	}
	const chain = chainedLegs(raw.pociagi)
	if (!chain) {
		return null
	}
	// The two ends are the stations this request named, so PKP's answer is for
	// them; only the stops in between are read back from its own numbering,
	// which is PKP-internal for Polish stations (Warszawa Centralna comes back
	// as 242). Requiring those to be DB stations is what limited this provider
	// to four stations.
	const first = chain.legs[0]
	const last = chain.legs.at(-1)
	if (!first || !last) {
		return null
	}
	first.origin = route.originIdentity
	last.destination = route.destinationIdentity
	if (!matchesSummary(raw, first, last, isoDay)) {
		return null
	}
	return {
		id: `${integer(raw.idPolaczenia)}:${chain.signature.join('|')}`,
		itinerary: { legs: chain.legs },
		departure: first.departure,
		arrival: last.arrival,
	}
}

const connectionList = (body: string): unknown[] => {
	let data: unknown
	try {
		data = JSON.parse(body) as unknown
	} catch {
		throw new Error('PKP Intercity lieferte keine lesbare Verbindungsliste')
	}
	const root = objectValue(data)
	if (!root || !Array.isArray(root.polaczenia) || !Array.isArray(root.bledy)) {
		throw new Error('PKP Intercity lieferte keine vollst\u00e4ndige Verbindungsliste')
	}
	if (root.bledy.length > 0) {
		throw new Error('PKP Intercity lieferte einen Fahrplanfehler')
	}
	return root.polaczenia
}

/** The day's distinct candidates, earliest first, capped at the request budget. */
export const candidatesFrom = (
	body: string,
	route: PkpCandidateRoute,
	isoDay: string,
): PkpCandidate[] => {
	const candidates = connectionList(body)
		.map(value => candidateFrom(value, route, isoDay))
		.filter((value): value is PkpCandidate => value !== null)
		.sort((left, right) => Date.parse(left.departure) - Date.parse(right.departure))
	const unique = new Map(candidates.map(candidate => [candidate.id, candidate]))
	return [...unique.values()].slice(0, PKP_OPERATOR_MAX_CANDIDATES)
}
