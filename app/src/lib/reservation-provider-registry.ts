import { createCdReservationProvider } from './cd-reservation-provider.js'
import {
	createEcbCurrencyConverter, type CurrencyConverter, type ReservationProvider,
} from './reservation-providers.js'
import { reservationProviderPool } from './throttle.js'
import type { Transport } from './types.js'
import type { SellerCheckoutRuntime } from './seller-checkout-runtime.js'
import type { CdReservationBookingResolver } from './cd-reservation-checkout.js'
import {
	createOebbDirectReservationResolver, createOebbFallbackReservationResolver,
	createOebbReservationProvider, createOebbReservationResolverFromFareResolver,
	type OebbExactFareResolver, type OebbReservationBookingResolver,
} from './seller-oebb.js'
import { resolveOebbReservationStation } from './seller-stations.js'
import {
	createMavReservationProvider, resolveMavReservationStation,
	type MavReservationBookingResolver,
} from './mav-reservation-provider.js'

export interface ReservationProviderRegistry {
	providers: ReservationProvider[]
	currencyConverter: CurrencyConverter
	checkout?: SellerCheckoutRuntime | null
}

/** Providers shown under Profile even before a route makes one applicable. */
export const AUTOMATIC_RESERVATION_PROVIDERS = [
	{ id: 'cd', name: '\u010cD' },
	{ id: 'mav-reservation', name: 'M\u00c1V' },
	{ id: 'oebb-reservation', name: '\u00d6BB' },
] as const

/** The extension point for independent seat-reservation sellers. */
export const createReservationProviderRegistry = (
	transport: Transport,
	{
		cdBooking,
		oebbReservationBooking = null,
		mavReservationBooking = null,
		oebbFallbackFares = null,
		checkout = null,
	}: {
		cdBooking: CdReservationBookingResolver | null
		oebbReservationBooking?: OebbReservationBookingResolver | null
		mavReservationBooking?: MavReservationBookingResolver | null
		oebbFallbackFares?: OebbExactFareResolver | null
		checkout?: SellerCheckoutRuntime | null
	},
): ReservationProviderRegistry => {
	return {
		providers: [
			...(checkout && cdBooking ? [createCdReservationProvider({
				transport, resolveExactBooking: cdBooking, pool: reservationProviderPool('cd'),
			})] : []),
			...(checkout && oebbReservationBooking && oebbFallbackFares ? [createOebbReservationProvider({
				resolveStation: resolveOebbReservationStation,
				resolveExactReservation: createOebbFallbackReservationResolver(
					createOebbDirectReservationResolver({
						transport: request => reservationProviderPool('oebb').run(() => transport(request)),
					}),
					createOebbReservationResolverFromFareResolver(oebbFallbackFares),
				),
				resolveExactBooking: oebbReservationBooking,
			})] : []),
			...(checkout && mavReservationBooking ? [createMavReservationProvider({
				transport,
				resolveStation: resolveMavReservationStation,
				resolveExactBooking: mavReservationBooking,
				pool: reservationProviderPool('mav-reservation'),
			})] : []),
		],
		currencyConverter: createEcbCurrencyConverter({ transport, pool: reservationProviderPool('ecb') }),
		checkout,
	}
}
