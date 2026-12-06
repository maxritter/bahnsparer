import { mavCodeFromIdentifiers } from './provider-network.js'
import type { SellerItineraryLeg, SellerStationIdentity } from './seller-match.js'
import type { MavCheckoutHandoff } from './seller-mav-checkout.js'
import {
	matchingFareName, rawOffer, rawRouteMatches, SAFE_TEXT, secondClassTotalMatches,
	type JourneyBounds, type MavCheckoutLegProof,
} from './seller-mav-checkout-route.js'
import type { MavExactBookingContext } from './seller-mav.js'
import type { Traveller } from './types.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const MAX_LEGS = 12
const RETURN_OFFSET_MINUTES = 30

interface RouteProof {
	originId: string
	destinationId: string
	legs: MavCheckoutLegProof[]
}

const providerId = mavCodeFromIdentifiers

/** Minutes east of UTC for a matched 'Z' or '+hh:mm' suffix. */
const offsetMinutes = (offset: RegExpExecArray): number => {
	if (offset[0] === 'Z') {
		return 0
	}
	const sign = offset[1] === '+' ? 1 : -1
	return (Number(offset[2]) * 60 + Number(offset[3])) * sign
}

/** Shift an instant by minutes while keeping its own UTC offset notation. */
const shiftedInstant = (instant: string, minutes: number): string | null => {
	const offset = /(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(instant)
	const parsed = Date.parse(instant)
	if (!offset || !Number.isFinite(parsed)) {
		return null
	}
	const local = new Date(parsed + (offsetMinutes(offset) + minutes) * 60_000)
	// offset[0] is the instant's own suffix: 'Z' or '+hh:mm'.
	return Number.isFinite(local.getTime()) ? `${local.toISOString().slice(0, 19)}${offset[0]}` : null
}

const ageSupported = (age: number | undefined): boolean =>
	age === undefined || (Number.isInteger(age) && age >= 27 && age <= 64)

const adultSupported = (traveller: Traveller | undefined): boolean =>
	traveller?.type === 'ERWACHSENER' && traveller.bahncard === null &&
	traveller.deutschlandTicket !== true && ageSupported(traveller.age)

const requestSupported = ({ request }: MavExactBookingContext): boolean =>
	request.travelClass === 'second' && !request.bikeCarriage &&
	request.travellers.length === 1 && adultSupported(request.travellers[0])

const amountsValid = ({ checkoutHuf, nativeEur }: MavExactBookingContext): boolean =>
	Number.isSafeInteger(checkoutHuf) && checkoutHuf > 0 && Number.isFinite(nativeEur) && nativeEur > 0

const contextSupported = (context: MavExactBookingContext): boolean =>
	UUID.test(context.sessionId) && SAFE_TEXT.test(context.fareId) &&
	amountsValid(context) && requestSupported(context)

const stationId = (station: SellerStationIdentity | null): string | null =>
	station ? providerId(station.identifiers) : null

const validTime = (value: string | null): value is string =>
	value !== null && Number.isFinite(Date.parse(value))

const legProof = (leg: SellerItineraryLeg): MavCheckoutLegProof | null => {
	const originId = stationId(leg.origin)
	const destinationId = stationId(leg.destination)
	const { departure, arrival, trainCategory, trainNumber } = leg
	if (!originId || !destinationId || !trainCategory || !trainNumber) {
		return null
	}
	if (!validTime(departure) || !validTime(arrival)) {
		return null
	}
	return { originId, destinationId, departure, arrival, trainCategory, trainNumber }
}

const isLegProof = (proof: MavCheckoutLegProof | null): proof is MavCheckoutLegProof => proof !== null

const proofLegs = (legs: readonly SellerItineraryLeg[]): MavCheckoutLegProof[] | null => {
	if (legs.length === 0 || legs.length > MAX_LEGS || legs.some(leg => leg.mode !== 'rail')) {
		return null
	}
	const proofs = legs.map(legProof)
	return proofs.every(isLegProof) ? proofs : null
}

/** MAV station codes for the whole request and every rail leg. */
const routeProof = (context: MavExactBookingContext): RouteProof | null => {
	const originId = providerId(context.request.origin.identifiers)
	const destinationId = providerId(context.request.destination.identifiers)
	const legs = proofLegs(context.request.itinerary.legs)
	return originId && destinationId && legs ? { originId, destinationId, legs } : null
}

const journeyBounds = (
	{ legs, originId, destinationId }: RouteProof,
	isoDay: string,
): JourneyBounds | null => {
	const first = legs[0]
	const last = legs.at(-1)
	if (first?.originId !== originId || last?.destinationId !== destinationId) {
		return null
	}
	const travelReturnDate = shiftedInstant(first.departure, RETURN_OFFSET_MINUTES)
	if (!travelReturnDate || first.departure.slice(0, 10) !== isoDay) {
		return null
	}
	return { firstDeparture: first.departure, lastArrival: last.arrival, travelReturnDate }
}

/** Sanitize one verified MAV quote into the proof a checkout may later reproduce. */
export const checkoutHandoff = (context: MavExactBookingContext): MavCheckoutHandoff | null => {
	if (!contextSupported(context)) {
		return null
	}
	const route = routeProof(context)
	const bounds = route && journeyBounds(route, context.request.isoDay)
	const offer = bounds && rawOffer(context, bounds)
	if (!route || !bounds || !offer) {
		return null
	}
	const fareName = rawRouteMatches(offer.rawLegs, route.legs, route.originId, route.destinationId)
		? matchingFareName(offer.tickets, context)
		: null
	if (!fareName || !secondClassTotalMatches(offer.raw, context)) {
		return null
	}
	return {
		sessionId: context.sessionId,
		originId: route.originId,
		destinationId: route.destinationId,
		isoDay: context.request.isoDay,
		...bounds,
		fareId: context.fareId,
		fareName,
		checkoutHuf: context.checkoutHuf,
		nativeEur: context.nativeEur,
		legs: route.legs,
	}
}
