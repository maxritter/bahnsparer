import type { SncfConnectItineraryRequest, SncfExactBookingContext } from './seller-sncf.js'
import { sellerExplicitInstant } from './seller-request.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ANCHOR_LEAD_MS = 60 * 60_000

type Context = SncfExactBookingContext
type ItineraryEndpoint = SncfConnectItineraryRequest['mainJourney']['origin']
type Passenger = SncfConnectItineraryRequest['passengers'][number]

const endpointMatches = (
	endpoint: ItineraryEndpoint,
	station: Context['origin'],
): boolean =>
	endpoint.id === station.id && endpoint.label === station.searchLabel &&
	endpoint.codes.length === 0 && endpoint.geolocation === false

const passengerIsAdult = (passenger: Passenger): boolean =>
	passenger.typology === 'ADULT' && passenger.age >= 30 && passenger.age <= 59

const passengerHasNoExtras = (passenger: Passenger): boolean =>
	passenger.discountCards.length === 0 && passenger.withoutSeatAssignment === false &&
	passenger.hasDisability === false && passenger.hasWheelchair === false

const requestHasNoExtras = (request: SncfConnectItineraryRequest): boolean =>
	request.pets.length === 0 && request.trainExpected === true &&
	request.wishBike === false && request.strictMode === false

const requestShowsAllResults = (request: SncfConnectItineraryRequest): boolean =>
	request.directJourney === false && request.forceDisplayResults === false &&
	request.transporterLabels.length === 0 && Object.keys(request.metadataY).length === 0

const requestIsPrivateShop = (request: SncfConnectItineraryRequest): boolean =>
	request.userNavigation.length === 1 && request.userNavigation[0] === 'IS_NOT_BUSINESS' &&
	request.branch === 'SHOP'

const requestAnchorMatches = (request: SncfConnectItineraryRequest, context: Context): boolean => {
	const departure = context.request.itinerary.legs[0]?.departure
	const discoveryDeparture = sellerExplicitInstant(`${context.request.isoDay}T04:00:00`)
	const expectedAnchors = [departure, discoveryDeparture]
		.map(value => value ? Date.parse(value) - ANCHOR_LEAD_MS : Number.NaN)
		.filter(Number.isFinite)
	const actualAnchor = Date.parse(request.schedule.outward.date)
	return request.schedule.outward.arrivalAt === false && Number.isFinite(actualAnchor) &&
		expectedAnchors.includes(actualAnchor)
}

/** Whether the replayed SNCF search request is exactly the one this app would send. */
export const requestIsExact = (
	request: SncfConnectItineraryRequest,
	context: Context,
): boolean => {
	const passenger = request.passengers[0]
	const checks = [
		() => endpointMatches(request.mainJourney.origin, context.origin),
		() => endpointMatches(request.mainJourney.destination, context.destination),
		() => UUID.test(request.itineraryId) && UUID.test(passenger.id),
		() => passengerIsAdult(passenger) && passengerHasNoExtras(passenger),
		() => requestHasNoExtras(request) && requestShowsAllResults(request),
		() => requestIsPrivateShop(request) && requestAnchorMatches(request, context),
	]
	return checks.every(check => check())
}
