import type {
	ReservationBooking, ReservationProvider, ReservationProviderQuote,
} from './reservation-providers.js'
import type {
	OebbExactFareContext, OebbExactFareEvidence, OebbExactFareResolver, OebbExactReservationQuote,
	OebbExactReservationResolver, OebbReservationOnlyEvidence, OebbReservationProviderOptions,
} from './seller-oebb.js'
import {
	legMatchesContext, oebbHandoffState, sameStateSchedule, validReservationEvidence,
} from './seller-oebb-evidence.js'
import { reservationFareContext } from './seller-oebb-reservation-context.js'
import {
	CONNECTION_ID, INCOMPLETE_RESPONSE, OEBB_NAME, OEBB_SELLER_ID, closeMoney, failureValue,
} from './seller-oebb-values.js'

const SEAT_RESERVATION_NAME = 'Seat reservation'
const UNAVAILABLE: ReservationProviderQuote = { kind: 'unavailable' }

const exactReservationBooking = (
	booking: ReservationBooking | null,
	context: OebbExactFareContext,
	evidence: OebbReservationOnlyEvidence,
): booking is ReservationBooking => {
	if (booking?.precision !== 'fare' || booking.automation !== 'same-origin-webview') {
		return false
	}
	const state = oebbHandoffState(booking.url, context.request)
	const stateLeg = state?.legs.length === 1 ? state.legs[0] : undefined
	const expectedLeg = context.request.itinerary.legs[0]
	if (state?.fareId !== evidence.offerId || state.fareName !== SEAT_RESERVATION_NAME) {
		return false
	}
	return stateLeg !== undefined && expectedLeg !== undefined && sameStateSchedule(stateLeg, expectedLeg)
}

const contextEnds = (context: OebbExactFareContext): { originEva: number, destinationEva: number } => ({
	originEva: context.origin.eva,
	destinationEva: context.destination.eva,
})

const exactReservationEvidence = (
	fare: OebbExactFareEvidence,
	context: OebbExactFareContext,
): OebbReservationOnlyEvidence | null => {
	const evidence = fare.reservationOnly
	const leg = fare.legs.length === 1 ? fare.legs[0] : undefined
	if (!leg || !validReservationEvidence(evidence) || !closeMoney(evidence.amountEur, fare.optionalSeatPriceEur)) {
		return null
	}
	return legMatchesContext(leg, context, contextEnds(context)) ? evidence : null
}

const exactReservation = (reservation: OebbExactReservationQuote, context: OebbExactFareContext): boolean =>
	CONNECTION_ID.test(reservation.connectionId) &&
	legMatchesContext(reservation.leg, context, contextEnds(context)) &&
	validReservationEvidence(reservation.evidence)

/** Adapt the same-origin full response as a fallback reservation proof. */
export const createOebbReservationResolverFromFareResolver = (
	resolver: OebbExactFareResolver,
): OebbExactReservationResolver => async context => {
	const result = await resolver(context)
	if (result.kind === 'failure') {
		return result
	}
	const candidates = result.fares.flatMap(fare => {
		const evidence = exactReservationEvidence(fare, context)
		const leg = fare.legs[0]
		return evidence && leg ? [{ connectionId: fare.connectionId, leg, evidence }] : []
	})
	const unique = new Map(candidates.map(candidate => [
		`${candidate.connectionId}:${candidate.evidence.offerId}`,
		candidate,
	]))
	if (unique.size > 1) {
		return { kind: 'failure', failure: failureValue(INCOMPLETE_RESPONSE, false) }
	}
	return { kind: 'success', reservation: [...unique.values()][0] ?? null }
}

/** Provider-neutral OEBB seat quote, currently restricted to measured Austrian direct trains. */
export const createOebbReservationProvider = (
	options: OebbReservationProviderOptions,
): ReservationProvider => ({
	id: OEBB_SELLER_ID,
	name: OEBB_NAME,
	experimental: false,
	supports: request => reservationFareContext(request, options.resolveStation) !== null,
	async quote (request) {
		const context = reservationFareContext(request, options.resolveStation)
		if (!context) {
			return UNAVAILABLE
		}
		const resolution = await options.resolveExactReservation(context)
		if (resolution.kind === 'failure') {
			throw new Error('\u00d6BB-Sitzplatzpreis konnte nicht gepr\u00fcft werden. Versuche es erneut.')
		}
		const reservation = resolution.reservation
		if (!reservation || !exactReservation(reservation, context)) {
			return UNAVAILABLE
		}
		const evidence = reservation.evidence
		const booking = await options.resolveExactBooking({ request, fareContext: context, evidence })
		if (!exactReservationBooking(booking, context, evidence)) {
			return UNAVAILABLE
		}
		return {
			kind: 'available',
			price: { amount: evidence.amountEur, currency: 'EUR' },
			booking,
		}
	},
})
