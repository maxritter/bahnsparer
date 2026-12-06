import {
	SNCF_SELLER_ID, sncfFareIdentity, sncfLinkFareName, sncfTrainCategoriesEquivalent,
	type SncfConnectItineraryRequest, type SncfExactBookingContext,
} from './seller-sncf.js'
import { requestIsExact } from './seller-sncf-checkout-request.js'

const SNCF_STATION_ID = /^RESARAIL_STA_\d{7,9}$/
const ISO_INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
const MAX_FARE_EUR = 10_000
const MAX_SERIALIZED_REQUEST_LENGTH = 20_000

export interface SncfCheckoutHandoff {
	originId: string
	destinationId: string
	originSearchLabel: string
	destinationSearchLabel: string
	originResultLabel: string
	destinationResultLabel: string
	isoDay: string
	travelClass: 'first' | 'second'
	departure: string
	arrival: string
	trainCategory: string
	trainNumber: string
	fareId: string
	linkFareName: string
	fareName: string
	rawOfferId: string
	totalEur: number
	uiFlexibility: 'conditional' | 'free' | 'none'
	searchRequest: SncfConnectItineraryRequest
}

type Context = SncfExactBookingContext
type RequestLeg = Context['request']['itinerary']['legs'][number]
type ProposalLeg = Context['proposal']['legs'][number]

const boundedText = (value: string, maximum = 180): string | null => {
	const trimmed = value.trim()
	return trimmed.length > 0 && trimmed.length <= maximum ? trimmed : null
}

const providerId = (identifiers: readonly string[]): string | null => {
	const prefix = `${SNCF_SELLER_ID}:`
	const found = identifiers.find(identifier => identifier.startsWith(prefix))?.slice(prefix.length).trim()
	return found && SNCF_STATION_ID.test(found) ? found : null
}

const termsAreKnown = ({ fare: { terms } }: Context): boolean =>
	terms.refund !== 'unknown' && terms.exchange !== 'unknown'

const termsAreTrainBound = ({ fare: { terms } }: Context): boolean =>
	terms.trainBinding === 'bound' && terms.validity.kind === 'itinerary'

const termsIncludeSeatOnly = ({ fare: { terms } }: Context): boolean =>
	terms.seatReservation === 'included' && terms.localTransit === 'not-included'

const supportedTerms = (context: Context): boolean =>
	termsAreTrainBound(context) && termsAreKnown(context) && termsIncludeSeatOnly(context)

const proposalIsSingleBookable = ({ request, proposal }: Context): boolean =>
	request.itinerary.legs.length === 1 && proposal.legs.length === 1 &&
	proposal.partyCount === 1 && proposal.bookable

const classIsComplete = ({ request, proposal, fare }: Context): boolean =>
	fare.travelClass === request.travelClass && proposal.availability[request.travelClass] === 'complete'

const fareIsUnique = ({ proposal, fare, fareId }: Context): boolean =>
	proposal.fares.filter(candidate =>
		candidate.offerId === fare.offerId &&
		sncfFareIdentity(proposal, candidate) === fareId).length === 1

const fareIdentityMatches = ({ proposal, fare, fareId, linkFareName }: Context): boolean =>
	sncfFareIdentity(proposal, fare) === fareId && sncfLinkFareName(fare.fareName) === linkFareName

const amountIsBounded = ({ fare: { amountEur } }: Context): boolean =>
	Number.isFinite(amountEur) && amountEur > 0 && amountEur <= MAX_FARE_EUR

const CONTEXT_CHECKS: readonly ((context: Context) => boolean)[] = [
	proposalIsSingleBookable,
	classIsComplete,
	fareIsUnique,
	fareIdentityMatches,
	amountIsBounded,
	supportedTerms,
]

interface Endpoints {
	originId: string
	destinationId: string
}

const legEndpointId = (station: RequestLeg['origin']): string | null =>
	station ? providerId(station.identifiers) : null

const endpointIds = ({ request }: Context, requestLeg: RequestLeg): Endpoints | null => {
	const originId = providerId(request.origin.identifiers)
	const destinationId = providerId(request.destination.identifiers)
	if (!originId || !destinationId) {
		return null
	}
	const legMatches = legEndpointId(requestLeg.origin) === originId &&
		legEndpointId(requestLeg.destination) === destinationId
	return legMatches ? { originId, destinationId } : null
}

interface StationLabels {
	originSearchLabel: string
	destinationSearchLabel: string
	originResultLabel: string
	destinationResultLabel: string
}

const stationLabels = ({ origin, destination }: Context): StationLabels | null => {
	const originSearchLabel = boundedText(origin.searchLabel)
	const destinationSearchLabel = boundedText(destination.searchLabel)
	const originResultLabel = boundedText(origin.resultLabel)
	const destinationResultLabel = boundedText(destination.resultLabel)
	if (!originSearchLabel || !destinationSearchLabel || !originResultLabel || !destinationResultLabel) {
		return null
	}
	return { originSearchLabel, destinationSearchLabel, originResultLabel, destinationResultLabel }
}

interface LegTimes {
	departure: string
	arrival: string
}

const isIsoInstant = (value: string | null): value is string =>
	value !== null && ISO_INSTANT.test(value)

const legTimes = (requestLeg: RequestLeg, isoDay: string): LegTimes | null => {
	const { departure, arrival } = requestLeg
	if (!isIsoInstant(departure) || !isIsoInstant(arrival) || departure.slice(0, 10) !== isoDay) {
		return null
	}
	return { departure, arrival }
}

interface LegTrain {
	trainCategory: string
	trainNumber: string
}

const legTrain = (requestLeg: RequestLeg): LegTrain | null => {
	const trainCategory = requestLeg.trainCategory ? boundedText(requestLeg.trainCategory, 60) : null
	const trainNumber = requestLeg.trainNumber ? boundedText(requestLeg.trainNumber, 30) : null
	return trainCategory && trainNumber ? { trainCategory, trainNumber } : null
}

const proposalLegStationsMatch = (proposalLeg: ProposalLeg, labels: StationLabels): boolean =>
	proposalLeg.originLabel === labels.originResultLabel &&
	proposalLeg.destinationLabel === labels.destinationResultLabel

const proposalLegTimesMatch = (proposalLeg: ProposalLeg, { departure, arrival }: LegTimes): boolean =>
	proposalLeg.departureDay === departure.slice(0, 10) && proposalLeg.departureTime === departure.slice(11, 16) &&
	proposalLeg.arrivalDay === arrival.slice(0, 10) && proposalLeg.arrivalTime === arrival.slice(11, 16)

const proposalLegTrainMatches = (proposalLeg: ProposalLeg, train: LegTrain): boolean =>
	sncfTrainCategoriesEquivalent(proposalLeg.trainCategory, train.trainCategory) &&
	proposalLeg.trainNumber === train.trainNumber

type HandoffFields = Omit<SncfCheckoutHandoff, 'searchRequest'>

const handoffFields = (context: Context): HandoffFields | null => {
	const requestLeg = context.request.itinerary.legs[0]
	const proposalLeg = context.proposal.legs[0]
	if (!requestLeg || !proposalLeg) {
		return null
	}
	const endpoints = endpointIds(context, requestLeg)
	const labels = stationLabels(context)
	const times = legTimes(requestLeg, context.request.isoDay)
	const train = legTrain(requestLeg)
	if (!endpoints || !labels || !times || !train) {
		return null
	}
	const fareName = boundedText(context.fare.fareName)
	const rawOfferId = boundedText(context.fare.offerId, 300)
	if (!fareName || !rawOfferId) {
		return null
	}
	const proposalLegMatches = proposalLegStationsMatch(proposalLeg, labels) &&
		proposalLegTimesMatch(proposalLeg, times) && proposalLegTrainMatches(proposalLeg, train)
	if (!proposalLegMatches) {
		return null
	}
	return {
		...endpoints,
		...labels,
		isoDay: context.request.isoDay,
		travelClass: context.request.travelClass,
		...times,
		trainCategory: proposalLeg.trainCategory,
		trainNumber: train.trainNumber,
		fareId: context.fareId,
		linkFareName: context.linkFareName,
		fareName,
		rawOfferId,
		totalEur: Number(context.fare.amountEur.toFixed(2)),
		uiFlexibility: context.fare.uiFlexibility,
	}
}

const copiedSearchRequest = (request: SncfConnectItineraryRequest): SncfConnectItineraryRequest | null => {
	try {
		const serialized = JSON.stringify(request)
		if (serialized.length > MAX_SERIALIZED_REQUEST_LENGTH) {
			return null
		}
		return JSON.parse(serialized) as SncfConnectItineraryRequest
	} catch {
		return null
	}
}

/** Validate a verified SNCF quote into a replayable checkout handoff, or null. */
export const checkoutHandoff = (context: Context): SncfCheckoutHandoff | null => {
	const { evidence } = context
	if (evidence.kind !== 'connect-bff' || !CONTEXT_CHECKS.every(check => check(context)) ||
		!requestIsExact(evidence.request, context)) {
		return null
	}
	const fields = handoffFields(context)
	const searchRequest = fields && copiedSearchRequest(evidence.request)
	return fields && searchRequest ? { ...fields, searchRequest } : null
}
