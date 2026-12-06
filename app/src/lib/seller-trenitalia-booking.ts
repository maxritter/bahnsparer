// Verification that a resolved Trenitalia booking link opens exactly the
// quoted itinerary before its fare may be shown.

import {
	parseAutomatedSellerCheckoutLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import type { SellerItineraryLeg } from './seller-match.js'
import type { TrenitaliaExactBookingContext, TrenitaliaExactBookingLink } from './seller-trenitalia.js'
import { TRENITALIA_SELLER_ID } from './seller-trenitalia-values.js'

type CheckoutLeg = AutomatedSellerCheckoutState['legs'][number]

const providerIdentifier = (identifiers: readonly string[]): string | null => {
	const prefix = `${TRENITALIA_SELLER_ID}:`
	const found = identifiers.find(identifier => identifier.startsWith(prefix))?.slice(prefix.length).trim()
	return found && /^\d{9,12}$/.test(found) ? found : null
}

const trainCategoryKey = (category: string | null | undefined): string | undefined =>
	category?.toLowerCase().replaceAll(/[^a-z0-9]/g, '')

const routeMatches = (state: AutomatedSellerCheckoutState, context: TrenitaliaExactBookingContext): boolean => {
	const originId = providerIdentifier(context.request.origin.identifiers)
	const destinationId = providerIdentifier(context.request.destination.identifiers)
	if (!originId || !destinationId) {
		return false
	}
	return state.originId === originId && state.destinationId === destinationId
}

const requestMatches = (state: AutomatedSellerCheckoutState, context: TrenitaliaExactBookingContext): boolean => {
	const { request } = context
	return state.isoDay === request.isoDay && state.travelClass === request.travelClass &&
		state.legs.length === request.itinerary.legs.length
}

const legStationsMatch = (leg: CheckoutLeg, expected: SellerItineraryLeg): boolean => {
	if (!expected.origin || !expected.destination) {
		return false
	}
	return leg.originId === providerIdentifier(expected.origin.identifiers) &&
		leg.destinationId === providerIdentifier(expected.destination.identifiers)
}

const legTrainMatches = (leg: CheckoutLeg, expected: SellerItineraryLeg): boolean =>
	leg.departure === expected.departure && leg.arrival === expected.arrival &&
	trainCategoryKey(leg.trainCategory) === trainCategoryKey(expected.trainCategory) &&
	leg.trainNumber === expected.trainNumber

const legMatches = (leg: CheckoutLeg, expected: SellerItineraryLeg | undefined): boolean =>
	expected?.mode === 'rail' && legStationsMatch(leg, expected) && legTrainMatches(leg, expected)

const checkoutStateMatches = (
	state: AutomatedSellerCheckoutState,
	context: TrenitaliaExactBookingContext,
): boolean => {
	if (state.providerId !== TRENITALIA_SELLER_ID || state.handoffToken === undefined) {
		return false
	}
	if (!routeMatches(state, context) || !requestMatches(state, context)) {
		return false
	}
	return state.legs.every((leg, index) => legMatches(leg, context.request.itinerary.legs[index]))
}

export const exactBooking = (
	booking: TrenitaliaExactBookingLink | null,
	context: TrenitaliaExactBookingContext,
): booking is TrenitaliaExactBookingLink => {
	if (booking?.precision !== 'fare' || booking.automation !== 'same-origin-webview') {
		return false
	}
	const state = parseAutomatedSellerCheckoutLink(booking.href)
	return state !== null && checkoutStateMatches(state, context)
}
