import type { SellerProviderFailure } from './seller-quotes.js'
import type {
	OebbDirectFareResolverOptions, OebbDirectReservationResolverOptions, OebbExactBookingResolver,
	OebbExactFareContext, OebbExactFareEvidence, OebbExactFareResolution, OebbExactFareResolver,
	OebbExactReservationResolver, OebbFareWithoutBooking,
} from './seller-oebb.js'
import { parseOfferFares } from './seller-oebb-fares.js'
import { pricedProof, searchConnection, type DirectOfferProof } from './seller-oebb-search.js'
import { reservationFromOffers } from './seller-oebb-sections.js'
import { ok, openSession, stepFailure, type ShopSession, type Step } from './seller-oebb-session.js'
import { INCOMPLETE_RESPONSE, failureValue } from './seller-oebb-values.js'

type DirectOfferResolution =
	| { kind: 'success', proof: DirectOfferProof | null }
	| { kind: 'failure', failure: SellerProviderFailure }

const resolutionFailure = (failure: SellerProviderFailure): { kind: 'failure', failure: SellerProviderFailure } =>
	({ kind: 'failure', failure })

const defaultPassengerId = (): number => {
	const values = new Uint32Array(1)
	globalThis.crypto.getRandomValues(values)
	return 100_000_000 + (values[0] ?? 0) % 1_900_000_000
}

const resolveDirectOffer = async ({
	transport,
	randomPassengerId,
	context,
}: {
	transport: ShopSession['transport']
	randomPassengerId: () => number
	context: OebbExactFareContext
}): Promise<DirectOfferResolution> => {
	const session = await openSession(transport, context)
	if (!session.ok) {
		return resolutionFailure(session.failure)
	}
	const search = await searchConnection(session.value, randomPassengerId)
	if (!search.ok) {
		return resolutionFailure(search.failure)
	}
	const { connection } = search.value
	if (!connection) {
		return { kind: 'success', proof: null }
	}
	const proof = await pricedProof(session.value, connection, search.value)
	return proof.ok ? { kind: 'success', proof: proof.value } : resolutionFailure(proof.failure)
}

const fareBooking = async (
	resolveExactBooking: OebbExactBookingResolver,
	context: OebbExactFareContext,
	fare: OebbFareWithoutBooking,
): Promise<Step<OebbExactFareEvidence['booking']>> => {
	let booking: OebbExactFareEvidence['booking'] | null
	try {
		booking = await resolveExactBooking(context, fare)
	} catch {
		return stepFailure('network', true)
	}
	return booking ? ok(booking) : stepFailure('unsupported-response')
}

const bookedFares = async (
	resolveExactBooking: OebbExactBookingResolver,
	context: OebbExactFareContext,
	faresWithoutBooking: readonly OebbFareWithoutBooking[],
): Promise<OebbExactFareResolution> => {
	const fares: OebbExactFareEvidence[] = []
	for (const fare of faresWithoutBooking) {
		const booking = await fareBooking(resolveExactBooking, context, fare)
		if (!booking.ok) {
			return resolutionFailure(booking.failure)
		}
		fares.push({ ...fare, booking: booking.value })
	}
	return { kind: 'success', fares }
}

/** Direct native OEBB flow. Chromium session.fetch is proven; blocked platforms can use the fallback resolver. */
export const createOebbDirectFareResolver = ({
	transport,
	resolveExactBooking,
	randomPassengerId = defaultPassengerId,
}: OebbDirectFareResolverOptions): OebbExactFareResolver => async context => {
	const direct = await resolveDirectOffer({ transport, randomPassengerId, context })
	if (direct.kind === 'failure') {
		return direct
	}
	if (!direct.proof) {
		return { kind: 'success', fares: [] }
	}
	const faresWithoutBooking = parseOfferFares(direct.proof.offers, { ...direct.proof, context })
	return faresWithoutBooking
		? bookedFares(resolveExactBooking, context, faresWithoutBooking)
		: resolutionFailure(failureValue(INCOMPLETE_RESPONSE, false))
}

/** Read the exact reservation-only section without requiring a ticket fare or creating ticket state. */
export const createOebbDirectReservationResolver = ({
	transport,
	randomPassengerId = defaultPassengerId,
}: OebbDirectReservationResolverOptions): OebbExactReservationResolver => async context => {
	const direct = await resolveDirectOffer({ transport, randomPassengerId, context })
	if (direct.kind === 'failure') {
		return direct
	}
	if (!direct.proof) {
		return { kind: 'success', reservation: null }
	}
	const parsed = reservationFromOffers(direct.proof.offers, direct.proof.connection, context)
	return parsed.kind === 'valid'
		? { kind: 'success', reservation: parsed.reservation }
		: resolutionFailure(failureValue(INCOMPLETE_RESPONSE, false))
}
