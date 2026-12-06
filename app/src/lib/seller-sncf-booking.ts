// Matching an SNCF proposal to the requested train, the fare's stable
// identity, and verification of the checkout link resolved for it.

import { parseAutomatedSellerCheckoutLink, type AutomatedSellerCheckoutState } from './seller-checkout-link.js'
import { sellerStationsMatch, type SellerItineraryLeg, type SellerStationIdentity } from './seller-match.js'
import type { SellerQuoteRequest } from './seller-quotes.js'
import type {
	SncfExactBookingContext, SncfExactBookingLink, SncfNormalizedFare, SncfNormalizedLeg, SncfNormalizedProposal,
	SncfSellerProviderOptions,
} from './seller-sncf.js'
import { sncfTrainCategoriesEquivalent, trainNumber } from './seller-sncf-json.js'
import { ISO_INSTANT, SNCF_SELLER_ID, SNCF_STATION_ID } from './seller-sncf-values.js'
import { utf16CodeUnitAt } from './utf16-code-unit.js'

type ResolveReturned = SncfSellerProviderOptions['resolveReturnedStation']
type CheckoutLeg = AutomatedSellerCheckoutState['legs'][number]
type CompleteLeg = SellerItineraryLeg & {
	origin: SellerStationIdentity
	destination: SellerStationIdentity
	departure: string
	arrival: string
	trainCategory: string
	trainNumber: string
}

const localParts = (instant: string): { day: string, time: string } | null => {
	if (!ISO_INSTANT.test(instant)) {
		return null
	}
	return { day: instant.slice(0, 10), time: instant.slice(11, 16) }
}

const legHasStations = (leg: SellerItineraryLeg): boolean => Boolean(leg.origin && leg.destination)

const legHasTimes = (leg: SellerItineraryLeg): boolean => Boolean(leg.departure && leg.arrival)

const legHasTrain = (leg: SellerItineraryLeg): boolean => Boolean(leg.trainCategory && leg.trainNumber)

const isCompleteLeg = (leg: SellerItineraryLeg | undefined): leg is CompleteLeg =>
	leg !== undefined && legHasStations(leg) && legHasTimes(leg) && legHasTrain(leg)

const proposalShapeMatches = (proposal: SncfNormalizedProposal, request: SellerQuoteRequest): boolean =>
	proposal.bookable && proposal.partyCount === request.travellers.length && proposal.legs.length === 1

/** The returned stations, resolved; a resolver that throws counts as no match. */
const returnedStations = (
	returned: SncfNormalizedLeg,
	resolveReturned: ResolveReturned,
): { origin: SellerStationIdentity, destination: SellerStationIdentity } | null => {
	try {
		const origin = resolveReturned(returned.originLabel)
		const destination = resolveReturned(returned.destinationLabel)
		return origin && destination ? { origin, destination } : null
	} catch {
		return null
	}
}

const localPartsMatch = (day: string, time: string, parts: { day: string, time: string } | null): boolean =>
	parts !== null && day === parts.day && time === parts.time

const scheduleMatches = (returned: SncfNormalizedLeg, requested: CompleteLeg): boolean =>
	localPartsMatch(returned.departureDay, returned.departureTime, localParts(requested.departure)) &&
	localPartsMatch(returned.arrivalDay, returned.arrivalTime, localParts(requested.arrival))

const trainMatches = (returned: SncfNormalizedLeg, requested: CompleteLeg): boolean =>
	sncfTrainCategoriesEquivalent(returned.trainCategory, requested.trainCategory) &&
	returned.trainNumber === trainNumber(requested.trainNumber)

export const exactProposal = (
	proposal: SncfNormalizedProposal,
	request: SellerQuoteRequest,
	resolveReturned: ResolveReturned,
): boolean => {
	if (!proposalShapeMatches(proposal, request)) {
		return false
	}
	const requested = request.itinerary.legs[0]
	const returned = proposal.legs[0]
	if (!returned || !isCompleteLeg(requested)) {
		return false
	}
	const stations = returnedStations(returned, resolveReturned)
	if (!stations || !sellerStationsMatch(stations.origin, requested.origin)) {
		return false
	}
	return sellerStationsMatch(stations.destination, requested.destination) &&
		scheduleMatches(returned, requested) && trainMatches(returned, requested)
}

const fnv = (value: string): string => {
	let hash = 0x811c9dc5
	for (let index = 0; index < value.length; index += 1) {
		hash ^= utf16CodeUnitAt(value, index)
		hash = Math.imul(hash, 0x01000193) >>> 0
	}
	return hash.toString(16).padStart(8, '0')
}

/** Stable, URL-safe semantic identity for one SNCF fare; raw offer ids stay in memory. */
export const sncfFareIdentity = (
	proposal: SncfNormalizedProposal,
	fare: SncfNormalizedFare,
): string => `sncf-${fnv([
	...proposal.legs.flatMap(leg => [
		leg.originLabel, leg.destinationLabel, leg.departureDay, leg.departureTime,
		leg.arrivalDay, leg.arrivalTime, leg.trainCategory, leg.trainNumber,
	]),
	fare.fareName,
	fare.amountEur.toFixed(2),
	fare.terms.refund,
	fare.terms.exchange,
].join('|'))}-${Math.round(fare.amountEur * 100)}`

/** ASCII display proof carried by the internal checkout link. */
export const sncfLinkFareName = (fareName: string): string => {
	const normalized = fareName.normalize('NFKD').replaceAll(/[^\x20-\x7E]/g, '')
		.replaceAll(/\s+/g, ' ').trim()
	return /^[A-Za-z0-9._:@+ -]{1,180}$/.test(normalized) ? normalized : 'Verified SNCF fare'
}

const sncfIdentifier = (station: SellerStationIdentity | null): string | null => {
	const prefix = `${SNCF_SELLER_ID}:`
	const value = station?.identifiers.find(identifier => identifier.startsWith(prefix))
		?.slice(prefix.length).trim()
	return value && SNCF_STATION_ID.test(value) ? value : null
}

const stateRouteMatches = (state: AutomatedSellerCheckoutState, request: SellerQuoteRequest): boolean =>
	state.originId === sncfIdentifier(request.origin) &&
	state.destinationId === sncfIdentifier(request.destination) &&
	state.isoDay === request.isoDay

const stateFareMatches = (state: AutomatedSellerCheckoutState, context: SncfExactBookingContext): boolean =>
	state.travelClass === context.request.travelClass && state.fareId === context.fareId &&
	state.fareName === context.linkFareName

const stateHeaderMatches = (state: AutomatedSellerCheckoutState, context: SncfExactBookingContext): boolean =>
	state.providerId === SNCF_SELLER_ID && Boolean(state.handoffToken) &&
	stateRouteMatches(state, context.request) && stateFareMatches(state, context)

const checkoutLegMatches = (leg: CheckoutLeg, expected: SellerItineraryLeg): boolean => {
	if (leg.originId !== sncfIdentifier(expected.origin) || leg.destinationId !== sncfIdentifier(expected.destination)) {
		return false
	}
	if (leg.departure !== expected.departure || leg.arrival !== expected.arrival) {
		return false
	}
	return sncfTrainCategoriesEquivalent(leg.trainCategory, expected.trainCategory ?? '') &&
		leg.trainNumber === expected.trainNumber
}

export const exactBooking = (
	booking: SncfExactBookingLink | null,
	context: SncfExactBookingContext,
): booking is SncfExactBookingLink => {
	if (booking?.precision !== 'fare' || booking.automation !== 'same-origin-webview') {
		return false
	}
	const state = parseAutomatedSellerCheckoutLink(booking.href.trim())
	const expected = context.request.itinerary.legs[0]
	const leg = state?.legs.length === 1 ? state.legs[0] : undefined
	if (!state || !expected || !leg) {
		return false
	}
	return stateHeaderMatches(state, context) && checkoutLegMatches(leg, expected)
}
