import { useCallback } from 'react'
import type { DbApi } from '../lib/db-api.js'
import { runSellerAudit, type SellerAuditOutcome } from '../lib/seller-audit.js'
import type { SellerQuoteRegistry } from '../lib/seller-registry.js'
import { connectionShopLink } from '../lib/shop-link.js'
import type { RequestPool } from '../lib/throttle.js'
import type { Connection, FareOffer, FareOptions } from '../lib/types.js'
import { useVouchers } from './VoucherContext.js'
import type { Async } from './TripPanels.js'
import { dbFareLoader } from './TripSummaryLegSavingsChecks.js'
import {
	SELLER_CHECKOUT_SCHEME, connectionFareOptions, safeDeutschlandTicketConnection, withinCheckDeadline,
	type SummaryLeg,
} from './TripSummaryShared.js'
import { sellerChoice } from './TripSummaryTotals.js'

/**
 * Re-ask the shops for one leg on the booking tap. The fresh answer replaces
 * the leg's audit; the href is the shop's in-app checkout when the same
 * provider still offers the fare, otherwise null.
 */
export const refreshLegSellerAudit = async ({
	leg, providerId, options, api, pool, sellerRegistry, ownsDeutschlandTicket, vouchers,
}: {
	leg: SummaryLeg
	providerId: string
	options: FareOptions
	api: DbApi
	pool: RequestPool
	sellerRegistry: SellerQuoteRegistry
	ownsDeutschlandTicket: boolean
	vouchers: ReturnType<typeof useVouchers>
}): Promise<{ next: Async<SellerAuditOutcome>, href: string | null } | null> => {
	const connection = safeDeutschlandTicketConnection(leg.connection)
	if (!connection) {
		return null
	}
	const effectiveOptions = connectionFareOptions(options, connection)
	const result = await runSellerAudit({
		connection,
		origin: leg.origin,
		destination: leg.destination,
		options: effectiveOptions,
		registry: sellerRegistry,
		loadDbFares: dbFareLoader(api, pool, connection, effectiveOptions),
		dbBookingHref: connectionShopLink(
			leg.origin, leg.destination, connection.departure, effectiveOptions,
			{ direct: connection.changes === 0, ownsDeutschlandTicket },
		),
		vouchers,
	})
	const next: Async<SellerAuditOutcome> = result
		? { kind: 'ready', value: result }
		: { kind: 'none' }
	const choice = sellerChoice(next)
	const href = choice?.quote.providerId === providerId &&
		choice.quote.booking.href.startsWith(SELLER_CHECKOUT_SCHEME)
		? choice.quote.booking.href
		: null
	return { next, href }
}

/** The booking tap's refresh for leg `index`: the fresh audit is stored and a lost offer reported. */
export const useSellerBookingRefresh = ({
	legs, options, api, pool, sellerRegistry, ownsDeutschlandTicket, onAudit, onFailed,
}: {
	legs: SummaryLeg[]
	options: FareOptions
	api: DbApi
	pool: RequestPool
	sellerRegistry: SellerQuoteRegistry
	ownsDeutschlandTicket: boolean
	onAudit: (leg: SummaryLeg, state: Async<SellerAuditOutcome>) => void
	onFailed: (failed: boolean) => void
}) => {
	const vouchers = useVouchers()
	return async (index: number, providerId: string): Promise<string | null> => {
		const leg = legs[index]
		if (!leg) {
			return null
		}
		const refreshed = await refreshLegSellerAudit({
			leg, providerId, options, api, pool, sellerRegistry, ownsDeutschlandTicket, vouchers,
		})
		if (!refreshed) {
			return null
		}
		onAudit(leg, refreshed.next)
		onFailed(refreshed.href === null)
		return refreshed.href
	}
}

/** DB's regional fares for the directory, through the shared pool and under the check deadline. */
export const useRegionalFareLoader = (api: DbApi, pool: RequestPool) => useCallback(
	(connection: Connection, fareOptions: FareOptions): Promise<FareOffer[]> => {
		const token = connection.refreshToken
		if (!token) {
			return Promise.resolve([])
		}
		return withinCheckDeadline(pool.run(() => api.fareLadder(token, connection.departure, fareOptions)))
	},
	[api, pool],
)
