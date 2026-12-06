import type { SellerItineraryLeg, SellerStationIdentity } from './seller-match.js'
import type { SellerQuoteRequest } from './seller-quotes.js'
import {
	parseAutomatedSellerCheckoutLink, type AutomatedSellerCheckoutLeg, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import { mavCodeFromIdentifiers } from './provider-network.js'
import type { MavExactBookingContext, MavExactBookingLink } from './seller-mav.js'
import { MAV_SELLER_ID } from './seller-mav-offer.js'

const mavIdentifier = (station: SellerStationIdentity | null): string | null => {
	return station ? mavCodeFromIdentifiers(station.identifiers) : null
}

const normalizedTrain = (value: string): string => value.toLowerCase().replaceAll(/[^a-z0-9]/g, '')

type RequestLeg = SellerItineraryLeg

const sameFare = (state: AutomatedSellerCheckoutState, context: MavExactBookingContext): boolean =>
	state.providerId === MAV_SELLER_ID && Boolean(state.handoffToken) && state.fareId === context.fareId

const sameRequest = (state: AutomatedSellerCheckoutState, request: SellerQuoteRequest): boolean =>
	state.isoDay === request.isoDay && state.travelClass === request.travelClass &&
	state.originId === mavIdentifier(request.origin) &&
	state.destinationId === mavIdentifier(request.destination)

const sameStops = (leg: AutomatedSellerCheckoutLeg, requestLeg: RequestLeg): boolean =>
	leg.originId === mavIdentifier(requestLeg.origin) &&
	leg.destinationId === mavIdentifier(requestLeg.destination) &&
	leg.departure === requestLeg.departure && leg.arrival === requestLeg.arrival

const sameTrain = (leg: AutomatedSellerCheckoutLeg, requestLeg: RequestLeg): boolean => {
	if (!requestLeg.trainCategory || !requestLeg.trainNumber) {
		return false
	}
	return normalizedTrain(leg.trainCategory) === normalizedTrain(requestLeg.trainCategory) &&
		leg.trainNumber === requestLeg.trainNumber
}

const automatedBookingMatches = (
	href: string,
	context: MavExactBookingContext,
): boolean => {
	const state = parseAutomatedSellerCheckoutLink(href)
	if (!state || !sameFare(state, context) || !sameRequest(state, context.request)) {
		return false
	}
	const expected = context.request.itinerary.legs.filter(leg => leg.mode === 'rail')
	if (state.legs.length !== expected.length || expected.length === 0) {
		return false
	}
	return state.legs.every((leg, index) => {
		const requestLeg = expected[index]
		return requestLeg !== undefined && sameStops(leg, requestLeg) && sameTrain(leg, requestLeg)
	})
}

export const exactInternalBooking = (
	value: MavExactBookingLink | null,
	context: MavExactBookingContext,
): value is MavExactBookingLink => {
	if (!value || typeof value.href !== 'string' || value.precision !== 'fare' ||
		value.automation !== 'same-origin-webview') {
		return false
	}
	const href = value.href.trim()
	return automatedBookingMatches(href, context)
}
