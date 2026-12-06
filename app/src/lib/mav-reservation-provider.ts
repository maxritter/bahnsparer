import { resolveMavOperatorStation } from './operator-mav-stations.js'
import { parseAutomatedSellerCheckoutLink, type AutomatedSellerCheckoutState } from './seller-checkout-link.js'
import { reservationProviderPool, type RequestPool } from './throttle.js'
import type {
	ReservationBooking, ReservationProvider, ReservationRequest,
} from './reservation-providers.js'
import type { Transport } from './types.js'
import {
	incompleteResponse, invalidResponse, MavReservationProviderError,
} from './mav-reservation-provider-error.js'
import { prepare, responseData, type PreparedRequest } from './mav-reservation-provider-request.js'
import { exactReservation, type ExactReservation } from './mav-reservation-provider-route.js'
import { allEqual, normalizedTrainCategory, objectValue } from './mav-reservation-provider-values.js'

export { MavReservationProviderError, type MavReservationFailureCode } from './mav-reservation-provider-error.js'
export { MAV_RESERVATION_OFFER_ENDPOINT } from './mav-reservation-provider-request.js'

export const MAV_RESERVATION_PROVIDER_ID = 'mav-reservation'
export const MAV_RESERVATION_HANDOFF_FARE_NAME = 'Seat reservation'

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export interface MavReservationStation {
	code: string
	name: string
}

export interface MavReservationStationInput {
	extId: string | null
	/** DB's own international code for the stop, which is MAV's station code. */
	uic: string | null
	name: string
}

/** Resolve a DB station to one exact public MAV station code without networking. */
export type MavReservationStationResolver = (
	station: MavReservationStationInput,
) => MavReservationStation | null

/** Exact evidence retained only long enough to prepare the official fare screen. */
export interface MavReservationBookingContext {
	sessionId: string
	request: ReservationRequest
	origin: MavReservationStation
	destination: MavReservationStation
	departure: string
	arrival: string
	trainId: string
	offerIdentity: string
	serializedOfferData: string
	fareId: string
	fareName: string
	bookingFareName: typeof MAV_RESERVATION_HANDOFF_FARE_NAME
	checkoutHuf: number
	nativeEur: number
	rawRoute: Readonly<Record<string, unknown>>
}

/** Create a bounded automatic handoff for one freshly verified reservation quote. */
export type MavReservationBookingResolver = (
	context: MavReservationBookingContext,
) => Promise<ReservationBooking | null>

export interface MavReservationProviderOptions {
	transport: Transport
	resolveStation: MavReservationStationResolver
	resolveExactBooking: MavReservationBookingResolver
	pool?: RequestPool
	randomUuid?: () => string
}

/** The two official M\u00c1V price fields retained without treating either as an FX conversion. */
export interface MavReservationCheckoutEvidence {
	checkout: { amount: number, currency: 'HUF', field: 'amountInDefaultCurrency' }
	native: { amount: number, currency: 'EUR', field: 'amount' }
}

export type MavReservationProviderQuote =
	| {
		kind: 'available'
		price: { amount: number, currency: 'HUF' }
		booking: ReservationBooking
		mavCheckoutEvidence: MavReservationCheckoutEvidence
	}
	| { kind: 'unavailable' }

/** Reservation provider with M\u00c1V's independently retained HUF/EUR evidence. */
export interface MavReservationProvider extends ReservationProvider {
	quote (request: ReservationRequest): Promise<MavReservationProviderQuote>
}

const linkOfferMatches = (state: AutomatedSellerCheckoutState, context: MavReservationBookingContext): boolean =>
	allEqual([
		[state.providerId, MAV_RESERVATION_PROVIDER_ID],
		[state.originId, context.origin.code],
		[state.destinationId, context.destination.code],
		[state.isoDay, context.departure.slice(0, 10)],
		[state.travelClass, 'second'],
		[state.fareId, context.fareId],
		[state.fareName, context.bookingFareName],
		[state.legs.length, 1],
	])

const linkLegMatches = (
	leg: AutomatedSellerCheckoutState['legs'][number] | undefined,
	context: MavReservationBookingContext,
): boolean => allEqual([
	[leg?.originId, context.origin.code],
	[leg?.destinationId, context.destination.code],
	[leg?.departure, context.departure],
	[leg?.arrival, context.arrival],
	[normalizedTrainCategory(leg?.trainCategory ?? ''), normalizedTrainCategory(context.request.train.category ?? '')],
	[leg?.trainNumber, context.request.train.number],
])

const bookingMatches = (
	booking: ReservationBooking | null,
	context: MavReservationBookingContext,
): booking is ReservationBooking => {
	if (booking?.precision !== 'fare' || booking.automation !== 'same-origin-webview') {
		return false
	}
	const state = parseAutomatedSellerCheckoutLink(booking.url)
	if (!state?.handoffToken) {
		return false
	}
	return linkOfferMatches(state, context) && linkLegMatches(state.legs[0], context)
}

const defaultRandomUuid = (): string => {
	try {
		return globalThis.crypto.randomUUID()
	} catch {
		return ''
	}
}

const newSessionId = (randomUuid: () => string): string => {
	let sessionId: string
	try {
		sessionId = randomUuid()
	} catch {
		throw invalidResponse()
	}
	if (!UUID_V4.test(sessionId)) {
		throw invalidResponse()
	}
	return sessionId
}

/** The one exact reservation MAV offered, null when it offered none. */
const singleExactReservation = (data: unknown, prepared: PreparedRequest): ExactReservation | null => {
	const root = objectValue(data)
	if (!root || !Array.isArray(root.route) || !Array.isArray(root.warningMessages)) {
		throw invalidResponse()
	}
	if (root.warningMessages.length > 0) {
		throw incompleteResponse()
	}
	const parsed = root.route.map(route => exactReservation(route, prepared))
	if (parsed.some(result => result.kind === 'invalid')) {
		throw invalidResponse()
	}
	const matches = parsed.flatMap(result => result.kind === 'match' ? [result.value] : [])
	if (matches.length > 1) {
		throw incompleteResponse()
	}
	return matches[0] ?? null
}

const bookingContext = (
	sessionId: string,
	request: ReservationRequest,
	prepared: PreparedRequest,
	exact: ExactReservation,
): MavReservationBookingContext => ({
	sessionId,
	request,
	origin: prepared.origin,
	destination: prepared.destination,
	departure: exact.departure,
	arrival: exact.arrival,
	trainId: exact.trainId,
	offerIdentity: exact.offerIdentity,
	serializedOfferData: exact.serializedOfferData,
	fareId: exact.fareId,
	fareName: exact.fareName,
	bookingFareName: MAV_RESERVATION_HANDOFF_FARE_NAME,
	checkoutHuf: exact.checkoutHuf,
	nativeEur: exact.nativeEur,
	rawRoute: exact.rawRoute,
})

const verifiedBooking = async (
	resolveExactBooking: MavReservationBookingResolver,
	context: MavReservationBookingContext,
): Promise<ReservationBooking> => {
	let booking: ReservationBooking | null
	try {
		booking = await resolveExactBooking(context)
	} catch {
		throw new MavReservationProviderError('network', true)
	}
	if (!bookingMatches(booking, context)) {
		throw incompleteResponse()
	}
	return booking
}

const availableQuote = (exact: ExactReservation, booking: ReservationBooking): MavReservationProviderQuote => ({
	kind: 'available',
	price: { amount: exact.checkoutHuf, currency: 'HUF' },
	booking,
	mavCheckoutEvidence: {
		checkout: {
			amount: exact.checkoutHuf,
			currency: 'HUF',
			field: 'amountInDefaultCurrency',
		},
		native: { amount: exact.nativeEur, currency: 'EUR', field: 'amount' },
	},
})

/**
 * Every station MAV sells a seat from, read off the train DB returned.
 *
 * This replaced a three-station map (Budapest-Keleti, Wien Hbf, M\u00fcnchen Hbf)
 * that left every other Hungarian corridor without a seat comparison.
 */
export const resolveMavReservationStation: MavReservationStationResolver = station => {
	const resolved = resolveMavOperatorStation({
		identifiers: [
			...(station.extId ? [`eva:${station.extId}`] : []),
			...(station.uic ? [`uic:${station.uic}`] : []),
		],
		displayName: station.name,
	})
	return resolved ? { code: resolved.code, name: resolved.name } : null
}

/** Public MAV reservation-only quote provider for one exact second-class seat. */
export const createMavReservationProvider = ({
	transport,
	resolveStation,
	resolveExactBooking,
	pool = reservationProviderPool(MAV_RESERVATION_PROVIDER_ID),
	randomUuid = defaultRandomUuid,
}: MavReservationProviderOptions): MavReservationProvider => ({
	id: MAV_RESERVATION_PROVIDER_ID,
	name: 'M\u00c1V',
	experimental: true,
	supports: request => prepare(request, resolveStation) !== null,

	async quote (request): Promise<MavReservationProviderQuote> {
		const prepared = prepare(request, resolveStation)
		if (!prepared) {
			return { kind: 'unavailable' }
		}
		const sessionId = newSessionId(randomUuid)
		const data = await responseData(transport, pool, sessionId, prepared)
		const exact = singleExactReservation(data, prepared)
		if (!exact) {
			return { kind: 'unavailable' }
		}
		const booking = await verifiedBooking(resolveExactBooking, bookingContext(sessionId, request, prepared, exact))
		return availableQuote(exact, booking)
	},
})
