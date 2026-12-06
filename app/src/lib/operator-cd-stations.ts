import type { CdSellerRoute, CdSellerStation } from './seller-cd-types.js'
import type { Station } from './types.js'
import { CD_CZECH_STATION_NAMES } from './operator-cd-stations.generated.js'
import { stableExtId } from './provider-network.js'

/** CD sells journeys that touch Czechia. */
export const CD_HOME_COUNTRY = '54'

/** The list CD keeps its stations in; its towns and stops use different ones. */
const CD_STATION_LIST = 100003

const czech = (extId: string): boolean => extId.startsWith(CD_HOME_COUNTRY)

/**
 * The station CD is asked about.
 *
 * CD names its stations exactly as DB does for every German, Austrian and
 * Polish station measured on 2026-09-02 - "Berlin Hbf", "Dresden Hbf",
 * "Warszawa Centralna" all resolve - so the traveller's own station name is the
 * name to ask about, and CD confirms it against its own list before any price
 * is requested. What it does NOT know is a German exonym: "Prag Hbf" finds
 * nothing, which is what the generated Czech names are for.
 */
const cdStation = (station: Station): CdSellerStation | null => {
	const extId = stableExtId(station)
	if (!/^\d{7}$/.test(extId)) {
		return null
	}
	const name = station.name.trim()
	if (!name) {
		return null
	}
	const cdName = CD_CZECH_STATION_NAMES[extId] ?? name
	return {
		searchListId: CD_STATION_LIST,
		searchName: cdName,
		// Empty keys mean "the station CD confirmed under this name"; the two
		// corridors measured in August pinned a key as well, and a pinned key
		// still has to match.
		stationKeys: [],
		stationNames: [...new Set([cdName, name])],
		identity: {
			// The DB station id doubles as CD's token in our own checkout handoff:
			// CD's numeric station key is only in its connection answers, and the
			// handoff needs one stable id per station before any request is made.
			identifiers: [`eva:${extId}`, `db:${extId}`, `cd:${extId}`],
			displayName: name,
		},
	}
}

/** Resolve any pair CD sells: both stations named, at least one Czech. */
export const resolveCdOperatorRoute = (
	origin: Station,
	destination: Station,
): CdSellerRoute | null => {
	const from = cdStation(origin)
	const to = cdStation(destination)
	if (!from || !to) {
		return null
	}
	const fromId = stableExtId(origin)
	const toId = stableExtId(destination)
	if (fromId === toId || (!czech(fromId) && !czech(toId))) {
		return null
	}
	return { origin: from, destination: to, stations: [], trustReturnedStations: true }
}
