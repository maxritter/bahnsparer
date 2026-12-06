import type { SellerStationIdentity } from './seller-match.js'
import type { MavSellerProviderOptions, MavStationRecord } from './seller-mav.js'

const STATION_CODE = /^\d{9}$/

export type ResolveStation = MavSellerProviderOptions['resolveStation']

const validStationRecord = (value: MavStationRecord | null): value is MavStationRecord => {
	if (!value || typeof value.code !== 'string' || typeof value.name !== 'string') {
		return false
	}
	return STATION_CODE.test(value.code) && value.name.trim().length > 0
}

/** The resolver's station record when it is a valid nine-digit MAV code, else null. */
export const resolvedStation = (
	resolveStation: ResolveStation,
	station: SellerStationIdentity,
): MavStationRecord | null => {
	try {
		const value = resolveStation(station)
		return validStationRecord(value) ? { code: value.code, name: value.name.trim() } : null
	} catch {
		return null
	}
}
