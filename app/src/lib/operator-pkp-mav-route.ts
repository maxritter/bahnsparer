// The route shape PKP Intercity and M\u00c1V share: both requested stations as
// DB stations, as seller identities and as the shop's own station records.

import type { SellerStationIdentity } from './seller-match.js'
import type { OperatorRoute } from './operators.js'
import type { Station } from './types.js'

export interface SellerOperatorRoute<StationRecord> extends OperatorRoute {
	origin: Station
	destination: Station
	originIdentity: SellerStationIdentity
	destinationIdentity: SellerStationIdentity
	from: StationRecord
	to: StationRecord
}

export interface SellerOperatorStations<StationRecord> {
	identity: (station: Station) => SellerStationIdentity
	resolve: (identity: SellerStationIdentity) => StationRecord | null
	served: (from: StationRecord, to: StationRecord) => boolean
}

/** The route between two DB stations when the shop sells that pair, else null. */
export const sellerOperatorRoute = <StationRecord>(
	providerId: string,
	stations: SellerOperatorStations<StationRecord>,
	origin: Station,
	destination: Station,
): SellerOperatorRoute<StationRecord> | null => {
	const originIdentity = stations.identity(origin)
	const destinationIdentity = stations.identity(destination)
	const from = stations.resolve(originIdentity)
	const to = stations.resolve(destinationIdentity)
	if (!from || !to || !stations.served(from, to)) {
		return null
	}
	return {
		providerId,
		origin,
		destination,
		originIdentity,
		destinationIdentity,
		from,
		to,
	}
}
