// Price M\u00c1V candidates into bookable operator trips.

import type { SellerFareQuote, SellerQuoteProvider } from './seller-quotes.js'
import { MAV_SELLER_ID, type MavSellerFareQuote, type MavStationRecord } from './seller-mav.js'
import type { MavCandidate } from './operator-mav-candidates.js'
import { objectValue, validInstant } from './operator-mav-segments.js'
import type { SellerOperatorRoute } from './operator-pkp-mav-route.js'
import type { OperatorTrip } from './operators.js'

export type MavOperatorRoute = SellerOperatorRoute<MavStationRecord>

const positiveAmount = (amount: unknown): boolean =>
	typeof amount === 'number' && Number.isFinite(amount) && amount > 0

const mavQuote = (value: unknown): value is MavSellerFareQuote => {
	const quote = objectValue(value)
	const evidence = objectValue(quote?.mavCheckoutEvidence)
	const native = objectValue(evidence?.native)
	return quote?.providerId === MAV_SELLER_ID && native?.currency === 'EUR' && positiveAmount(native.amount)
}

const fareBooking = (quote: MavSellerFareQuote): boolean =>
	quote.booking.precision === 'fare' && quote.booking.href.trim().length > 0

const forwardItinerary = (quote: MavSellerFareQuote): boolean => {
	const first = quote.itinerary.legs[0]
	const last = quote.itinerary.legs.at(-1)
	if (!first?.departure || !last?.arrival) {
		return false
	}
	return validInstant(first.departure) && validInstant(last.arrival) &&
		Date.parse(last.arrival) > Date.parse(first.departure)
}

const tripFromQuote = (
	route: MavOperatorRoute,
	candidate: MavCandidate,
	quote: MavSellerFareQuote,
): OperatorTrip => ({
	id: quote.id,
	providerId: MAV_SELLER_ID,
	operator: candidate.operator,
	departure: candidate.departure,
	arrival: candidate.arrival,
	durationMs: Date.parse(candidate.arrival) - Date.parse(candidate.departure),
	price: quote.mavCheckoutEvidence.native.amount,
	changes: quote.itinerary.legs.length - 1,
	departureStation: route.origin.name,
	arrivalStation: route.destination.name,
	departureStopId: route.from.code,
	arrivalStopId: route.to.code,
	className: quote.fareName,
	booking: { href: quote.booking.href, precision: 'fare' },
	itinerary: quote.itinerary,
})

const bookableQuote = (quote: MavSellerFareQuote): boolean =>
	fareBooking(quote) && forwardItinerary(quote)

const candidateTrips = (
	route: MavOperatorRoute,
	candidate: MavCandidate,
	quotes: readonly SellerFareQuote[],
	seen: Set<string>,
): OperatorTrip[] => {
	const trips: OperatorTrip[] = []
	for (const quote of quotes) {
		if (!mavQuote(quote) || seen.has(quote.id) || !bookableQuote(quote)) {
			continue
		}
		seen.add(quote.id)
		trips.push(tripFromQuote(route, candidate, quote))
	}
	return trips
}

/** Price every candidate; throw only when the day yields no trip and a quote failed. */
export const pricedTrips = async (
	seller: SellerQuoteProvider,
	route: MavOperatorRoute,
	candidates: readonly MavCandidate[],
): Promise<OperatorTrip[]> => {
	const trips: OperatorTrip[] = []
	const seen = new Set<string>()
	// One offer that cannot be priced does not take the day's other offers
	// with it; a day where NOTHING could be priced stays unknown rather than
	// becoming "no train".
	let failure: string | null = null
	for (const candidate of candidates) {
		const result = await seller.quotes(candidate.request)
		if (result.kind === 'failure') {
			failure = result.failure.code
			continue
		}
		trips.push(...candidateTrips(route, candidate, result.quotes, seen))
	}
	if (trips.length === 0 && failure) {
		throw new Error(`M\u00c1V -> ${failure}`)
	}
	return trips
}
