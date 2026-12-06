// Reading one connection from a CD search as a direct, same-day train
// between the two requested stations.

import type { CdDiscoveredCandidate } from './operator-cd-discovery.js'
import { integer, localInstant, objectValue, stringValue } from './operator-cd-values.js'
import type { CdSellerRoute, CdSellerStation } from './seller-cd-types.js'

export type FoundCandidate = Omit<CdDiscoveredCandidate, 'handle' | 'handleOrder'>

type Rejection = { kind: 'unsupported' | 'invalid' }

export type ParsedCandidate =
	| { kind: 'valid', candidate: FoundCandidate }
	| Rejection

type Step<T> = { kind: 'ok', value: T } | Rejection

const INVALID = { kind: 'invalid' } as const
const UNSUPPORTED = { kind: 'unsupported' } as const

type RawRecord = Record<string, unknown>

const routeStation = (
	route: CdSellerRoute,
	keyValue: unknown,
	nameValue: unknown,
): CdSellerStation | null => {
	const key = integer(keyValue)
	const name = stringValue(nameValue)
	if (key === null || !name) {
		return null
	}
	return [route.origin, route.destination, ...route.stations].find(station =>
		station.stationNames.includes(name) &&
		(station.stationKeys.length === 0 || station.stationKeys.includes(key))) ?? null
}

/** The one train leg of a direct connection. */
const directTrain = (raw: RawRecord): Step<{ connectionId: number, leg: RawRecord }> => {
	const connectionId = integer(raw.iID)
	const trains = Array.isArray(raw.aoTrains) ? raw.aoTrains : []
	if (connectionId === null || connectionId <= 0 || trains.length === 0) {
		return INVALID
	}
	if (trains.length !== 1) {
		return UNSUPPORTED
	}
	const leg = objectValue(trains[0])
	const detail = objectValue(leg?.oTransportDetail)
	const isTrain = integer(detail?.iTrCat) === 1 && integer(detail?.iType) === 1
	return leg && isTrain ? { kind: 'ok', value: { connectionId, leg } } : UNSUPPORTED
}

const endsMatch = (leg: RawRecord, route: CdSellerRoute): boolean => {
	// This is a direct train between the two stations CD was asked about, so its
	// ends are those stations even when CD names them its own way - a Berlin Hbf
	// request comes back as Berlin Hbf (tief).
	const trusted = route.trustReturnedStations === true
	const origin = trusted ? route.origin : routeStation(route, leg.iStationKey1, leg.sStationName1)
	const destination = trusted
		? route.destination
		: routeStation(route, leg.iStationKey2, leg.sStationName2)
	return origin === route.origin && destination === route.destination
}

interface LegFacts { departure: string, arrival: string, trainCategory: string, trainNumber: string }

const legFacts = (leg: RawRecord, isoDay: string): Step<LegFacts> => {
	const departure = localInstant(leg.dtDateTime1)
	const arrival = localInstant(leg.dtDateTime2)
	const trainCategory = stringValue(leg.sType)
	const trainNumber = stringValue(leg.sNum1)
	if (!departure || !arrival || !trainCategory || !trainNumber) {
		return INVALID
	}
	const sameDayForward = departure.slice(0, 10) === isoDay && Date.parse(arrival) > Date.parse(departure)
	return sameDayForward ? { kind: 'ok', value: { departure, arrival, trainCategory, trainNumber } } : UNSUPPORTED
}

export const parseCandidate = (
	value: unknown,
	route: CdSellerRoute,
	isoDay: string,
): ParsedCandidate => {
	const raw = objectValue(value)
	if (!raw) {
		return INVALID
	}
	const train = directTrain(raw)
	if (train.kind !== 'ok') {
		return train
	}
	const facts = endsMatch(train.value.leg, route) ? legFacts(train.value.leg, isoDay) : UNSUPPORTED
	if (facts.kind !== 'ok') {
		return facts
	}
	return {
		kind: 'valid',
		candidate: {
			connectionId: train.value.connectionId,
			connectionFlags: integer(raw.iFlags),
			itinerary: { legs: [{
				mode: 'rail',
				origin: route.origin.identity,
				destination: route.destination.identity,
				...facts.value,
			}] },
			rawConnection: raw,
		},
	}
}

export const candidateSignature = (candidate: FoundCandidate): string => {
	const leg = candidate.itinerary.legs[0]
	return [
		leg?.departure, leg?.arrival, leg?.trainCategory, leg?.trainNumber,
		leg?.origin?.identifiers.join(','), leg?.destination?.identifiers.join(','),
	].join('|')
}
