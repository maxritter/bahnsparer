import type { EcbRateProvider } from './seller-fx.js'
import { createEcbRateProvider } from './seller-fx.js'
import { createPkpSellerProvider, type PkpExactBookingResolver } from './seller-pkp.js'
import { createMavSellerProvider, type MavExactBookingResolver } from './seller-mav.js'
import { createCdSellerProvider } from './seller-cd.js'
import type { CdExactBookingResolver, CdFareEvidenceResolver } from './seller-cd-types.js'
import type { SellerStationAliases } from './seller-request.js'
import type { SellerQuoteProvider } from './seller-quotes.js'
import type { SellerCheckoutRuntime } from './seller-checkout-runtime.js'
import {
	measuredSellerStationAliases,
	resolvePkpRequestStation, resolvePkpReturnedStation,
	resolveMavRequestStation,
	resolveMeasuredCdRoute,
	resolveEuropeanSleeperRequestStation, resolveSnalltagetRequestStation,
	resolveTrenitaliaRequestStation, resolveTrenitaliaReturnedStation,
} from './seller-stations.js'
import { reservationProviderPool } from './throttle.js'
import type { Transport } from './types.js'
import {
	createEuropeanSleeperSellerProvider, EUROPEAN_SLEEPER_SELLER_ID, type EuropeanSleeperExactBookingResolver,
} from './seller-european-sleeper.js'
import {
	createSnalltagetSellerProvider, type SnalltagetExactBookingResolver,
} from './seller-snalltaget.js'
import {
	createTrenitaliaSellerProvider, TRENITALIA_SELLER_ID,
	type TrenitaliaCookieJar, type TrenitaliaExactBookingResolver,
} from './seller-trenitalia.js'
import { createSerializedTrenitaliaCookieJar } from './seller-trenitalia-checkout.js'

export const AUTOMATIC_TICKET_SELLERS = [
	{ id: 'pkp', name: 'PKP Intercity' },
	{ id: 'mav', name: 'M\u00c1V' },
	{ id: 'cd', name: '\u010cD' },
	{ id: EUROPEAN_SLEEPER_SELLER_ID, name: 'European Sleeper' },
	{ id: 'snalltaget', name: 'Sn\u00e4llt\u00e5get' },
	{ id: TRENITALIA_SELLER_ID, name: 'Trenitalia' },
] as const

const AUTOMATIC_TICKET_SELLER_IDS = new Set<string>(
	AUTOMATIC_TICKET_SELLERS.map(provider => provider.id),
)

/** Sellers with a measured exact price win or provider-only coverage cohort. */
export const automaticTicketSellerEnabled = (providerId: string): boolean =>
	AUTOMATIC_TICKET_SELLER_IDS.has(providerId)

/** Foreground seller sources, currency proof and exact checkout handoff. */
export interface SellerQuoteRegistry {
	providers: readonly SellerQuoteProvider[]
	rates: EcbRateProvider
	aliases: SellerStationAliases
	checkout: SellerCheckoutRuntime | null
}

const pooledTransport = (transport: Transport, providerId: string): Transport => {
	const pool = reservationProviderPool(`seller-${providerId}`)
	return request => pool.run(() => transport(request))
}

/**
 * Sellers that already provide both an automated exact quote and an actionable
 * exact-trip handoff on every supported app platform.
 *
 * Session-bound WebView sellers join through the same registry only after their
 * resolver and checkout flow are installed; a price without an automatic
 * handoff is deliberately not registered.
 */
export const createSellerQuoteRegistry = (
	transport: Transport,
	{
		checkout = null,
		mavBooking = null,
		cdFareEvidence = null,
		cdBooking = null,
		europeanSleeperBooking = null,
		snalltagetBooking = null,
		pkpBooking = null,
		trenitaliaBooking = null,
		trenitaliaCookieJar = null,
	}: {
		checkout?: SellerCheckoutRuntime | null
		mavBooking?: MavExactBookingResolver | null
		cdFareEvidence?: CdFareEvidenceResolver | null
		cdBooking?: CdExactBookingResolver | null
		europeanSleeperBooking?: EuropeanSleeperExactBookingResolver | null
		snalltagetBooking?: SnalltagetExactBookingResolver | null
		pkpBooking?: PkpExactBookingResolver | null
		trenitaliaBooking?: TrenitaliaExactBookingResolver | null
		trenitaliaCookieJar?: TrenitaliaCookieJar | null
	} = {},
): SellerQuoteRegistry => ({
	providers: [
		...(automaticTicketSellerEnabled('pkp') && checkout && pkpBooking ? [createPkpSellerProvider({
			transport: pooledTransport(transport, 'pkp'),
			resolveRequestStation: resolvePkpRequestStation,
			resolveReturnedStation: resolvePkpReturnedStation,
			resolveExactBooking: pkpBooking,
		})] : []),
		...(automaticTicketSellerEnabled('mav') && checkout && mavBooking ? [createMavSellerProvider({
			transport: pooledTransport(transport, 'mav'),
			resolveStation: resolveMavRequestStation,
			resolveExactBooking: mavBooking,
		})] : []),
		...(automaticTicketSellerEnabled('cd') && checkout && cdFareEvidence && cdBooking ? [createCdSellerProvider({
			transport: pooledTransport(transport, 'cd-ticket'),
			resolveRoute: resolveMeasuredCdRoute,
			resolveFareEvidence: cdFareEvidence,
			resolveExactBooking: cdBooking,
		})] : []),
		...(automaticTicketSellerEnabled(EUROPEAN_SLEEPER_SELLER_ID) && checkout && europeanSleeperBooking ? [createEuropeanSleeperSellerProvider({
			transport: pooledTransport(transport, EUROPEAN_SLEEPER_SELLER_ID),
			resolveStation: resolveEuropeanSleeperRequestStation,
			resolveExactBooking: europeanSleeperBooking,
		})] : []),
		...(automaticTicketSellerEnabled('snalltaget') && checkout && snalltagetBooking ? [createSnalltagetSellerProvider({
			transport: pooledTransport(transport, 'snalltaget'),
			resolveStation: resolveSnalltagetRequestStation,
			resolveExactBooking: snalltagetBooking,
		})] : []),
		...(automaticTicketSellerEnabled(TRENITALIA_SELLER_ID) && checkout && trenitaliaBooking ? [createTrenitaliaSellerProvider({
			transport: pooledTransport(transport, TRENITALIA_SELLER_ID),
			cookieJar: trenitaliaCookieJar ?? createSerializedTrenitaliaCookieJar(),
			resolveRequestStation: resolveTrenitaliaRequestStation,
			resolveReturnedStation: resolveTrenitaliaReturnedStation,
			resolveExactBooking: trenitaliaBooking,
		})] : []),
	],
	rates: createEcbRateProvider({ transport: pooledTransport(transport, 'ecb') }),
	aliases: measuredSellerStationAliases,
	checkout,
})
