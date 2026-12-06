// Czech Railways (CD) route resolution over the measured station table.

import type { CdSellerRouteResolver, CdSellerStation } from './seller-cd-types.js'
import type { SellerStationIdentity } from './seller-match.js'
import { CD_CZECH_STATION_NAMES } from './operator-cd-stations.generated.js'
import {
	aliasId, isDigits, stationByExtId, stationIdentity, STATIONS, type StationEvidence,
} from './seller-stations-evidence.js'

const CD_SEARCH_LIST_ID = 100003

const cdStation = (extId: string): CdSellerStation | null => {
	const station = stationByExtId(extId)
	const id = station?.aliases.find(alias => alias.startsWith('cd:'))?.slice(3) ?? null
	if (!station || !isDigits(id)) {
		return null
	}
	return {
		searchListId: CD_SEARCH_LIST_ID,
		searchName: station.names[0],
		stationKeys: [Number(id)],
		stationNames: station.names,
		identity: stationIdentity(station),
	}
}

/** The measured station a CD alias names, preferring the one whose own id it is. */
const measuredCdStation = (measuredId: string): StationEvidence | undefined => {
	const alias = `cd:${measuredId}`
	return STATIONS.find(station => station.extId === measuredId && station.aliases.includes(alias)) ??
		STATIONS.find(station => station.aliases.includes(alias))
}

const cdRequestStation = (identity: SellerStationIdentity): CdSellerStation | null => {
	const measuredId = aliasId(identity, 'cd')
	const measured = measuredId && measuredCdStation(measuredId)
	if (measured) {
		return cdStation(measured.extId)
	}
	const extId = identity.identifiers.find(id => /^(eva|db):\d{7}$/.test(id))?.split(':')[1]
	const name = identity.displayName?.trim()
	if (!extId || !name) {
		return null
	}
	const searchName = CD_CZECH_STATION_NAMES[extId] ?? name
	return {
		searchListId: CD_SEARCH_LIST_ID,
		searchName,
		stationKeys: [],
		stationNames: [...new Set([searchName, name])],
		// This is a provider-local checkout token, not a claimed numeric CD key.
		identity: { ...identity, identifiers: [...identity.identifiers, `cd:${extId}`] },
	}
}

/** CD confirms named Czech-endpoint stations before quoting the exact train. */
export const resolveMeasuredCdRoute: CdSellerRouteResolver = request => {
	const from = cdRequestStation(request.origin)
	const to = cdRequestStation(request.destination)
	if (!from || !to) {
		return null
	}
	if (aliasId(from.identity, 'cd') === aliasId(to.identity, 'cd')) {
		return null
	}
	const czech = (station: CdSellerStation) => station.identity.identifiers.some(id => /^(eva|db):54\d{5}$/.test(id))
	if (!czech(from) && !czech(to)) {
		return null
	}
	// The web checkout contract currently represents one train, not an entire
	// transfer itinerary. Split comparisons call this separately for each part.
	if (request.itinerary && request.itinerary.legs.length !== 1) {
		return null
	}
	return { origin: from, destination: to, stations: [] }
}
