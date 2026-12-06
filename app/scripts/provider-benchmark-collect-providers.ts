import {
	createCdReservationBookingResolver, createCdReservationCheckoutStore,
} from '../src/lib/cd-reservation-checkout.js'
import { createCdReservationProvider } from '../src/lib/cd-reservation-provider.js'
import type { ReservationProvider } from '../src/lib/reservation-providers.js'
import {
	createMavReservationProvider, resolveMavReservationStation,
} from '../src/lib/mav-reservation-provider.js'
import {
	createMavReservationBookingResolver, createMavReservationCheckoutStore,
} from '../src/lib/mav-reservation-checkout.js'
import {
	createOebbDirectReservationResolver, createOebbReservationProvider,
} from '../src/lib/seller-oebb.js'
import {
	createOebbCheckoutHandoffStore, createOebbReservationBookingResolver,
} from '../src/lib/seller-oebb-checkout.js'
import { resolveOebbReservationStation } from '../src/lib/seller-stations.js'
import type { RequestPool } from '../src/lib/throttle.js'
import type { Transport } from '../src/lib/types.js'

const CHECKOUT_STORE_ENTRIES = 32

type ReservationProviderFactory = (transport: Transport, pool: RequestPool) => ReservationProvider

const RESERVATION_PROVIDERS: Record<string, ReservationProviderFactory> = {
	'cd-reservation': (transport, pool) => createCdReservationProvider({
		transport,
		pool,
		resolveExactBooking: createCdReservationBookingResolver(createCdReservationCheckoutStore({
			maxEntries: CHECKOUT_STORE_ENTRIES,
		})),
	}),
	'mav-reservation': (transport, pool) => {
		const store = createMavReservationCheckoutStore({ maxEntries: CHECKOUT_STORE_ENTRIES })
		return createMavReservationProvider({
			transport,
			pool,
			resolveStation: resolveMavReservationStation,
			resolveExactBooking: createMavReservationBookingResolver(store),
		})
	},
	'oebb-reservation': transport => {
		const store = createOebbCheckoutHandoffStore({ maxEntries: CHECKOUT_STORE_ENTRIES })
		return createOebbReservationProvider({
			resolveStation: resolveOebbReservationStation,
			resolveExactReservation: createOebbDirectReservationResolver({
				transport,
			}),
			resolveExactBooking: createOebbReservationBookingResolver(store),
		})
	},
}

/** Seat-reservation provider measured by the seat benchmark collector. */
export const reservationProvider = (
	id: string,
	transport: Transport,
	pool: RequestPool,
): ReservationProvider => {
	const factory = Object.hasOwn(RESERVATION_PROVIDERS, id) ? RESERVATION_PROVIDERS[id] : undefined
	if (!factory) {
		throw new Error(`Collector not implemented for provider ${id}`)
	}
	return factory(transport, pool)
}
