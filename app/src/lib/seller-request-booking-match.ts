import type { SellerStationIdentity } from './seller-match.js'
import { parseAutomatedSellerCheckoutLink, type AutomatedSellerCheckoutState } from './seller-checkout-link.js'
import type { SellerQuoteRequest } from './seller-quotes.js'

/** An automatic fare link a seller's resolver hands back for one quote. */
export interface AutomatedFareBookingLink {
	href: string
	precision: 'fare'
	automation: 'same-origin-webview'
}

/** What the automatic checkout link must reproduce exactly. */
export interface ExpectedAutomatedBooking {
	sellerId: string
	request: SellerQuoteRequest
	fareId: string
	/** The exact fare name, when the seller binds the link to it. */
	fareName?: string
}

type RequestLeg = SellerQuoteRequest['itinerary']['legs'][number]
type CheckoutLeg = AutomatedSellerCheckoutState['legs'][number]

const providerIdentifier = (sellerId: string, station: SellerStationIdentity | null): string | null =>
	station?.identifiers.find(identifier => identifier.startsWith(`${sellerId}:`))
		?.slice(`${sellerId}:`.length) ?? null

const normalizedTrain = (value: string | null | undefined): string | undefined =>
	value?.toLowerCase().replaceAll(/[^a-z0-9]/g, '')

const legStationsMatch = (sellerId: string, leg: CheckoutLeg, expected: RequestLeg): boolean =>
	leg.originId === providerIdentifier(sellerId, expected.origin) &&
	leg.destinationId === providerIdentifier(sellerId, expected.destination)

const legTrainMatches = (leg: CheckoutLeg, expected: RequestLeg): boolean =>
	leg.departure === expected.departure &&
	leg.arrival === expected.arrival &&
	normalizedTrain(leg.trainCategory) === normalizedTrain(expected.trainCategory) &&
	leg.trainNumber === expected.trainNumber

const legsMatch = (sellerId: string, state: AutomatedSellerCheckoutState, request: SellerQuoteRequest): boolean => {
	const railLegs = request.itinerary.legs.filter(leg => leg.mode === 'rail')
	// Equal lengths pair every checkout leg with the rail leg at the same index.
	return state.legs.length === railLegs.length && state.legs.every((leg, index) => {
		const expected = railLegs[index]
		return expected !== undefined && legStationsMatch(sellerId, leg, expected) && legTrainMatches(leg, expected)
	})
}

const routeMatches = (sellerId: string, state: AutomatedSellerCheckoutState, request: SellerQuoteRequest): boolean =>
	state.originId === providerIdentifier(sellerId, request.origin) &&
	state.destinationId === providerIdentifier(sellerId, request.destination) &&
	state.isoDay === request.isoDay &&
	state.travelClass === request.travelClass

const fareMatches = (state: AutomatedSellerCheckoutState, expected: ExpectedAutomatedBooking): boolean =>
	state.providerId === expected.sellerId &&
	Boolean(state.handoffToken) &&
	state.fareId === expected.fareId &&
	(expected.fareName === undefined || state.fareName === expected.fareName)

/** Whether a resolver's link is an automatic checkout for exactly this seller, fare and itinerary. */
export const automatedBookingMatches = <T extends AutomatedFareBookingLink>(
	booking: T | null,
	expected: ExpectedAutomatedBooking,
): booking is T => {
	if (booking?.precision !== 'fare' || booking.automation !== 'same-origin-webview') {
		return false
	}
	const state = parseAutomatedSellerCheckoutLink(booking.href)
	return state !== null &&
		fareMatches(state, expected) &&
		routeMatches(expected.sellerId, state, expected.request) &&
		legsMatch(expected.sellerId, state, expected.request)
}
