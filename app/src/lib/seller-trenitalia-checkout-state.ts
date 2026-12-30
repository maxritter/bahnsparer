// Re-checks a stored Trenitalia handoff against the checkout state a link
// carries, so a link can only open the exact checkout it was issued for.

import type { AutomatedSellerCheckoutState } from './seller-checkout-link.js'
import type { TrenitaliaCheckoutHandoff, TrenitaliaCheckoutLegProof } from './seller-trenitalia-checkout.js'
import { normalizedTrain } from './seller-trenitalia-checkout-text.js'
import { TRENITALIA_SELLER_ID } from './seller-trenitalia-values.js'

type CheckoutLeg = AutomatedSellerCheckoutState['legs'][number]

const stateIdentityMatches = (handoff: TrenitaliaCheckoutHandoff, state: AutomatedSellerCheckoutState): boolean =>
	state.providerId === TRENITALIA_SELLER_ID && state.handoffToken !== undefined && state.isoDay === handoff.isoDay

const stateRouteMatches = (handoff: TrenitaliaCheckoutHandoff, state: AutomatedSellerCheckoutState): boolean =>
	state.originId === handoff.originId && state.destinationId === handoff.destinationId &&
	state.legs.length === handoff.legs.length

const stateFareMatches = (handoff: TrenitaliaCheckoutHandoff, state: AutomatedSellerCheckoutState): boolean =>
	state.travelClass === handoff.travelClass && state.fareId === handoff.fareId &&
	state.fareName === handoff.linkFareName

const legTimesMatch = (leg: CheckoutLeg, expected: TrenitaliaCheckoutLegProof): boolean =>
	leg.departure === expected.departure && leg.arrival === expected.arrival

const legTrainMatches = (leg: CheckoutLeg, expected: TrenitaliaCheckoutLegProof): boolean =>
	normalizedTrain(leg.trainCategory) === normalizedTrain(expected.trainCategory) &&
	leg.trainNumber === expected.trainNumber

const legProofMatches = (leg: CheckoutLeg, expected: TrenitaliaCheckoutLegProof | undefined): boolean => {
	if (expected?.originId !== leg.originId || leg.destinationId !== expected.destinationId) {
		return false
	}
	return legTimesMatch(leg, expected) && legTrainMatches(leg, expected)
}

export const handoffMatchesState = (
	handoff: TrenitaliaCheckoutHandoff,
	state: AutomatedSellerCheckoutState,
): boolean =>
	stateIdentityMatches(handoff, state) && stateRouteMatches(handoff, state) &&
	stateFareMatches(handoff, state) &&
	state.legs.every((leg, index) => legProofMatches(leg, handoff.legs[index]))
