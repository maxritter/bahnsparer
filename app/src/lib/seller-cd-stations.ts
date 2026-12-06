import { sellerStationsMatch } from './seller-match.js'
import type { SellerQuoteRequest } from './seller-quotes.js'
import type { CdSellerRoute, CdSellerStation } from './seller-cd-types.js'
import { integer, nonEmptyString, objectValue } from './seller-cd-values.js'

const STATION_SUFFIXES = ['1', '2'] as const

export interface CdStationSearchItem {
	iListID: number
	sName: string
}

const normalizeName = (name: string) => name.normalize('NFKD').replaceAll(/[\u0300-\u036f]/g, '').toLowerCase()

const stationItemMatches = (item: Record<string, unknown> | null, name: string | null, expected: CdSellerStation): name is string =>
	integer(item?.iListID) === expected.searchListId && name !== null &&
	normalizeName(name) === normalizeName(expected.searchName)

/** The one station-search hit for the configured list and name, or null when not exactly one. */
export const cdStationSearchResult = (
	data: unknown,
	expected: CdSellerStation,
): CdStationSearchItem | null => {
	if (!Array.isArray(data)) {
		return null
	}
	const matches: CdStationSearchItem[] = []
	for (const raw of data) {
		const item = objectValue(objectValue(raw)?.oItem)
		const name = nonEmptyString(item?.sName)
		if (stationItemMatches(item, name, expected)) {
			matches.push({ iListID: expected.searchListId, sName: name })
		}
	}
	return matches.length === 1 ? matches[0] ?? null : null
}

const legStationKeys = (value: unknown, station: CdSellerStation): number[] => {
	const leg = objectValue(value)
	return STATION_SUFFIXES.flatMap(suffix => {
		const key = integer(leg?.[`iStationKey${suffix}`])
		const name = nonEmptyString(leg?.[`sStationName${suffix}`])
		return key !== null && name !== null && station.stationNames.includes(name) ? [key] : []
	})
}

interface ReturnedEnd {
	key: number
	name: string
}

/** The key and name CD returned for one end of a direct train. */
const returnedEnd = (leg: Record<string, unknown> | null, suffix: typeof STATION_SUFFIXES[number]): ReturnedEnd | null => {
	const key = integer(leg?.[`iStationKey${suffix}`])
	const name = nonEmptyString(leg?.[`sStationName${suffix}`])
	return key === null || name === null ? null : { key, name }
}

/**
 * The ends of a direct train on a route that trusts CD's own station names.
 * Such a route already accepted the train between the two stations it asked
 * about, even where CD names a station its own way: a Berlin Hbf request comes
 * back from "Berlin Hbf (tief)", key 8098160 (approved by Max on 2026-12-06).
 */
const trustedEnds = (
	route: CdSellerRoute,
	rawLegs: readonly unknown[],
): { origin: ReturnedEnd | null, destination: ReturnedEnd | null } => {
	const leg = route.trustReturnedStations === true && rawLegs.length === 1 ? objectValue(rawLegs[0]) : null
	return { origin: returnedEnd(leg, '1'), destination: returnedEnd(leg, '2') }
}

/** Pin the key CD returned only after its station name and exact train matched. */
export const cdConfirmedRoute = (route: CdSellerRoute, rawConnection: Readonly<Record<string, unknown>>): CdSellerRoute => {
	const rawLegs: readonly unknown[] = Array.isArray(rawConnection.aoTrains) ? rawConnection.aoTrains : []
	const pin = (station: CdSellerStation, trusted: ReturnedEnd | null = null): CdSellerStation => {
		if (station.stationKeys.length > 0) {
			return station
		}
		const keys = new Set(rawLegs.flatMap(value => legStationKeys(value, station)))
		if (keys.size > 0 || !trusted) {
			return { ...station, stationKeys: [...keys] }
		}
		return {
			...station,
			stationKeys: [trusted.key],
			stationNames: [...new Set([...station.stationNames, trusted.name])],
		}
	}
	const ends = trustedEnds(route, rawLegs)
	return {
		...route,
		origin: pin(route.origin, ends.origin),
		destination: pin(route.destination, ends.destination),
		stations: route.stations.map(station => pin(station)),
	}
}

const mappedStations = (route: CdSellerRoute): readonly CdSellerStation[] =>
	[route.origin, route.destination, ...route.stations]

/** Rewrite the request's stations to the identities of the confirmed CD route. */
export const cdRequestForRoute = (request: SellerQuoteRequest, route: CdSellerRoute): SellerQuoteRequest => {
	const stations = mappedStations(route)
	const mapped = (station: SellerQuoteRequest['origin']) =>
		stations.find(candidate => sellerStationsMatch(candidate.identity, station))?.identity ?? station
	const mappedOrNull = (station: SellerQuoteRequest['origin'] | null) => station ? mapped(station) : null
	return {
		...request,
		origin: mapped(request.origin),
		destination: mapped(request.destination),
		itinerary: {
			legs: request.itinerary.legs.map(leg => ({
				...leg,
				origin: mappedOrNull(leg.origin),
				destination: mappedOrNull(leg.destination),
			})),
		},
	}
}

const keyMatches = (station: CdSellerStation, key: number): boolean =>
	station.stationKeys.length === 0 || station.stationKeys.includes(key)

/** The configured station CD named in a returned leg, or a new one when the route trusts CD. */
export const cdStationIdentity = (
	route: CdSellerRoute,
	keyValue: unknown,
	nameValue: unknown,
): CdSellerStation | null => {
	const key = integer(keyValue)
	const name = nonEmptyString(nameValue)
	if (key === null || name === null) {
		return null
	}
	// A station CD confirmed under its own name is that station; the numeric key
	// is pinned only where one was measured, and then it still has to match.
	const mapped = mappedStations(route).find(station =>
		station.stationNames.includes(name) && keyMatches(station, key)) ?? null
	if (mapped || route.trustReturnedStations !== true) {
		return mapped
	}
	return {
		searchListId: route.origin.searchListId,
		searchName: name,
		stationKeys: [key],
		stationNames: [name],
		identity: { identifiers: [`cd:${key}`], displayName: name },
	}
}
