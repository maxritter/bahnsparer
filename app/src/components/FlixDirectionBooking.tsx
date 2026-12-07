import { useMemo } from 'react'
import type { DbApi } from '../lib/db-api.js'
import type { OperatorProvider } from '../lib/operators.js'
import { sellerExplicitInstant } from '../lib/seller-request.js'
import { connectionShopLink } from '../lib/shop-link.js'
import type { RequestPool } from '../lib/throttle.js'
import { allTravellersHaveDeutschlandTicket, type FareOptions } from '../lib/types.js'
import { FlixJourneyBooking } from './FlixJourneyBooking.js'
import { connectionFareOptions, LABELS, type SummaryLeg } from './TripSummaryShared.js'

export const FlixDirectionBooking = ({ leg, api, options, provider, pool, roundTrip }: {
	leg: SummaryLeg, api: DbApi, options: FareOptions, provider?: OperatorProvider, pool: RequestPool, roundTrip: boolean
}) => {
	const { connection, origin, destination } = leg
	const input = useMemo(() => connection && ({
		api, pool, provider, connection, origin, destination, options: connectionFareOptions(options, connection),
	}), [api, pool, provider, connection, origin, destination, options])
	if (!input || !provider) return null
	const title = roundTrip ? LABELS[leg.key] + ' buchen' : 'Preise und Buchung'
	const departure = sellerExplicitInstant(input.connection.departure)
	const dbHref = departure ? connectionShopLink(origin, destination, departure, input.options, {
		direct: input.connection.changes === 0, ownsDeutschlandTicket: allTravellersHaveDeutschlandTicket(options.travellers),
	}) : null
	return <FlixJourneyBooking key={JSON.stringify([connection?.refreshToken, input.options, origin.id, destination.id])}
		input={input} title={title} dbHref={dbHref} />
}
