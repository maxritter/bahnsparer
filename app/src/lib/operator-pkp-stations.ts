import type { SellerStationIdentity } from './seller-match.js'
import type { PkpStationRecord } from './seller-pkp.js'
import { identifierValue } from './provider-network.js'

/** PKP Intercity sells journeys that touch Poland. */
export const PKP_HOME_COUNTRY = '51'

const stationId = (value: string): number | null =>
	/^\d{7}$/.test(value) ? Number(value) : null

/**
 * The PKP station behind one DB station identity.
 *
 * PKP's international search speaks DB's own station numbering: measured
 * 2026-08-25 and re-checked 2026-09-02, Berlin Gesundbrunnen is 8011102,
 * Frankfurt(Oder) 8010113, Poznan Glowny 5100081 and Warszawa Centralna
 * 5100065 - the DB id in every case. The shipped list of four stations this
 * replaced was therefore a list of the four we happened to have measured, not
 * of what PKP sells.
 */
export const resolvePkpOperatorRequestStation = (
	station: SellerStationIdentity,
): PkpStationRecord | null => {
	const existing = identifierValue(station, 'pkp')
	const extId = identifierValue(station, 'eva') ?? identifierValue(station, 'db')
	const code = stationId(existing ?? extId ?? '')
	return code === null ? null : { uicCode: code, name: station.displayName ?? String(code) }
}

/**
 * The station identity for a code PKP returned inside an itinerary.
 *
 * PKP answers with its own numbering for Polish stops (Warszawa Centralna comes
 * back as 242, Poznan Glowny as 159) and with the shared numbering for foreign
 * ones. A code we cannot name in DB terms stays PKP's own identity, which is
 * enough to build and track the trip; the journey's two ends are the stations
 * the request itself named.
 */
export const resolvePkpOperatorReturnedStation = (
	stationCode: number,
): SellerStationIdentity | null => {
	if (!Number.isSafeInteger(stationCode) || stationCode <= 0) {
		return null
	}
	const shared = stationId(String(stationCode))
	return {
		identifiers: shared === null
			? [`pkp:${stationCode}`]
			: [`eva:${stationCode}`, `db:${stationCode}`, `pkp:${stationCode}`],
	}
}

const polish = (station: PkpStationRecord): boolean =>
	String(station.uicCode).startsWith(PKP_HOME_COUNTRY)

/** Whether PKP sells this pair: one of its ends is in Poland. */
export const pkpOperatorRouteServed = (
	from: PkpStationRecord,
	to: PkpStationRecord,
): boolean => from.uicCode !== to.uicCode && (polish(from) || polish(to))
