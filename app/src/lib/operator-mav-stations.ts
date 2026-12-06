import type { SellerStationIdentity } from './seller-match.js'
import type { MavStationRecord } from './seller-mav.js'
import { MAV_STATION_CODES } from './operator-mav-stations.generated.js'
import {
	decodeStationCodes, identifierValue, mavStationCode, uicCountry,
} from './provider-network.js'

/** MAV sells journeys that touch Hungary. */
export const MAV_HOME_COUNTRY = 'HU'

const NETWORK = decodeStationCodes(MAV_STATION_CODES)

/** How many stations MAV itself listed when the asset was generated. */
export const mavStationNetworkSize = (): number => NETWORK.size

/**
 * The MAV station behind one DB station identity.
 *
 * MAV writes the same international code DB does - measured 2026-09-02, 18 of
 * 18 sampled stations agreed - so the code is derived rather than looked up,
 * and the shipped network only answers whether MAV sells from there at all.
 */
export const resolveMavOperatorStation = (
	station: SellerStationIdentity,
): MavStationRecord | null => {
	// A code MAV itself returned is theirs by definition - transfer stops inside
	// an itinerary use MAV's internal numbering, which no DB station can produce.
	// The shipped network answers the other question: whether MAV sells from a
	// station DB named.
	const existing = identifierValue(station, 'mav')
	if (existing) {
		return /^\d{9}$/.test(existing) ? { code: existing, name: station.displayName ?? existing } : null
	}
	const uic = identifierValue(station, 'uic')
	const code = uic ? mavStationCode(uic) : null
	if (!code || !NETWORK.has(code)) {
		return null
	}
	return { code, name: station.displayName ?? code }
}

/** Whether MAV sells this pair: both stations are theirs and one is Hungarian. */
export const mavOperatorRouteServed = (
	from: MavStationRecord,
	to: MavStationRecord,
): boolean => from.code !== to.code &&
	(uicCountry(from.code) === MAV_HOME_COUNTRY || uicCountry(to.code) === MAV_HOME_COUNTRY)
