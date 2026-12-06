import type { SellerItinerary, SellerStationIdentity } from './seller-match.js'
import type { SellerQuoteRequest, SellerTravelClass } from './seller-quotes.js'
import { sellerExplicitInstant } from './seller-request.js'
import type {
	SncfNormalizedLeg, SncfNormalizedProposal, SncfSellerProviderOptions, SncfStationRecord,
} from './seller-sncf.js'
import type { OperatorRoute } from './operators.js'
import type { FareOptions, Station } from './types.js'

export interface SncfRoute extends OperatorRoute {
	origin: Station
	destination: Station
	originIdentity: SellerStationIdentity
	destinationIdentity: SellerStationIdentity
	from: SncfStationRecord
	to: SncfStationRecord
}

export interface SncfCandidate {
	proposal: SncfNormalizedProposal
	request: SellerQuoteRequest
	departure: string
	arrival: string
}

const discoveryItinerary = (
	origin: SellerStationIdentity,
	destination: SellerStationIdentity,
	isoDay: string,
): SellerItinerary | null => {
	const departure = sellerExplicitInstant(`${isoDay}T04:00:00`)
	const arrival = sellerExplicitInstant(`${isoDay}T04:01:00`)
	if (!departure || !arrival) {
		return null
	}
	return { legs: [{
		mode: 'rail',
		origin,
		destination,
		departure,
		arrival,
		trainCategory: 'TRAIN',
		trainNumber: 'DISCOVERY',
	}] }
}

export const discoveryRequest = (
	route: SncfRoute,
	isoDay: string,
	options: FareOptions,
): SellerQuoteRequest | null => {
	const itinerary = discoveryItinerary(route.originIdentity, route.destinationIdentity, isoDay)
	if (!itinerary) {
		return null
	}
	return {
		origin: route.originIdentity,
		destination: route.destinationIdentity,
		isoDay,
		travelClass: options.firstClass ? 'first' : 'second',
		travellers: options.travellers,
		bikeCarriage: false,
		itinerary,
	}
}

const returnedEndpointMatches = (
	label: string,
	expected: SellerStationIdentity,
	resolveReturned: SncfSellerProviderOptions['resolveReturnedStation'],
): boolean => {
	try {
		const returned = resolveReturned(label)
		if (!returned) {
			return false
		}
		return returned.identifiers.some(identifier => expected.identifiers.includes(identifier))
	} catch {
		return false
	}
}

/** One opened-day search: the route, the class asked for and how returned labels resolve. */
export interface SncfDay {
	route: SncfRoute
	isoDay: string
	travelClass: SellerTravelClass
	fareOptions: FareOptions
	resolveReturned: SncfSellerProviderOptions['resolveReturnedStation']
}

/** The proposal's only leg, when it is a bookable direct train for this party. */
const directLeg = (
	proposal: SncfNormalizedProposal,
	day: SncfDay,
): SncfNormalizedLeg | null => {
	if (!proposal.bookable || proposal.partyCount !== day.fareOptions.travellers.length ||
		proposal.legs.length !== 1) {
		return null
	}
	return proposal.legs[0] ?? null
}

const namedTrain = (leg: SncfNormalizedLeg): boolean =>
	leg.trainCategory.trim().length > 0 && leg.trainNumber.trim().length > 0

const servesRequestedEndpoints = (
	leg: SncfNormalizedLeg,
	day: SncfDay,
): boolean =>
	returnedEndpointMatches(leg.originLabel, day.route.originIdentity, day.resolveReturned) &&
	returnedEndpointMatches(leg.destinationLabel, day.route.destinationIdentity, day.resolveReturned)

export const candidateFrom = (proposal: SncfNormalizedProposal, day: SncfDay): SncfCandidate | null => {
	const leg = directLeg(proposal, day)
	if (leg?.departureDay !== day.isoDay || !namedTrain(leg) || !servesRequestedEndpoints(leg, day)) {
		return null
	}
	const departure = sellerExplicitInstant(`${leg.departureDay}T${leg.departureTime}:00`)
	const arrival = sellerExplicitInstant(`${leg.arrivalDay}T${leg.arrivalTime}:00`)
	if (!departure || !arrival || Date.parse(arrival) <= Date.parse(departure)) {
		return null
	}
	const { route } = day
	const request: SellerQuoteRequest = {
		origin: route.originIdentity,
		destination: route.destinationIdentity,
		isoDay: day.isoDay,
		travelClass: day.travelClass,
		travellers: day.fareOptions.travellers,
		bikeCarriage: false,
		itinerary: { legs: [{
			mode: 'rail',
			origin: route.originIdentity,
			destination: route.destinationIdentity,
			departure,
			arrival,
			trainCategory: leg.trainCategory,
			trainNumber: leg.trainNumber,
		}] },
	}
	return { proposal, request, departure, arrival }
}
