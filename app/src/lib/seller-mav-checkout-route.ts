import type { MavExactBookingContext } from './seller-mav.js'

/** One verified rail leg as MAV station codes plus the selected train. */
export interface MavCheckoutLegProof {
	originId: string
	destinationId: string
	departure: string
	arrival: string
	trainCategory: string
	trainNumber: string
}

/** First departure, last arrival and the return date MAV's search form requires. */
export interface JourneyBounds {
	firstDeparture: string
	lastArrival: string
	travelReturnDate: string
}

interface RawOffer {
	raw: Record<string, unknown>
	rawLegs: unknown[]
	tickets: unknown[]
}

type RoutePart = Record<string, unknown> | null | undefined

export const SAFE_TEXT = /^[A-Za-z0-9._:@+ -]{1,180}$/
const MAX_RAW_ROUTE_LENGTH = 1_000_000
const MAX_OFFER_DATA_LENGTH = 500_000

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const finiteNumber = (value: unknown): number | null =>
	typeof value === 'number' && Number.isFinite(value) ? value : null

export const normalizedTrain = (value: string): string => value.toLowerCase().replaceAll(/[^a-z0-9]/g, '')

const closeMoney = (left: number, right: number): boolean => Math.abs(left - right) <= 0.005

const timeOf = (value: unknown): string | null => stringValue(objectValue(value)?.time)

const stationCode = (part: RoutePart, key: 'startStation' | 'destionationStation'): string | null =>
	stringValue(objectValue(part?.[key])?.code)

/** The route starts and ends at the requested stations and every part continues from the last. */
const routeIsConnected = (fullRoute: readonly RoutePart[], originId: string, destinationId: string): boolean => {
	const endsMatch = stationCode(fullRoute[0], 'startStation') === originId &&
		stationCode(fullRoute.at(-1), 'destionationStation') === destinationId
	return endsMatch && fullRoute.every((part, index) =>
		index === 0 || stationCode(fullRoute[index - 1], 'destionationStation') === stationCode(part, 'startStation'))
}

const isRailPart = (part: RoutePart): boolean => {
	const train = objectValue(part?.trainDetails)
	return objectValue(train?.trainKind) !== null && stringValue(train?.trainId) !== null
}

const railPartMatches = (part: RoutePart, expected: MavCheckoutLegProof | undefined): boolean => {
	const train = objectValue(part?.trainDetails)
	const kind = stringValue(objectValue(train?.trainKind)?.sortName)
	if (!part || !train || !kind || !expected) {
		return false
	}
	const timesMatch = timeOf(part.departure) === expected.departure && timeOf(part.arrival) === expected.arrival
	return timesMatch && normalizedTrain(kind) === normalizedTrain(expected.trainCategory) &&
		stringValue(train.trainNumber) === expected.trainNumber && stringValue(train.trainId) !== null
}

/** MAV's raw route must be exactly the selected itinerary, train by train. */
export const rawRouteMatches = (
	rawLegs: readonly unknown[],
	legs: readonly MavCheckoutLegProof[],
	originId: string,
	destinationId: string,
): boolean => {
	const fullRoute = rawLegs.map(objectValue)
	if (fullRoute.includes(null) || !routeIsConnected(fullRoute, originId, destinationId)) {
		return false
	}
	const railRoute = fullRoute.filter(isRailPart)
	return railRoute.length === legs.length && railRoute.every((part, index) => railPartMatches(part, legs[index]))
}

const priceMatches = (value: unknown, context: MavExactBookingContext): boolean => {
	const price = objectValue(value)
	const huf = finiteNumber(price?.amountInDefaultCurrency)
	const eur = finiteNumber(price?.amount)
	return huf !== null && eur !== null && huf === context.checkoutHuf && closeMoney(eur, context.nativeEur)
}

/** The name of the one quoted ticket that needs no seat reservation and has the quoted price. */
export const matchingFareName = (tickets: readonly unknown[], context: MavExactBookingContext): string | null => {
	const matching = tickets.map(objectValue).filter((ticket): ticket is Record<string, unknown> =>
		Boolean(ticket && stringValue(ticket.offerId) === context.fareId))
	const ticket = matching.length === 1 ? matching[0] : undefined
	if (ticket?.placeReservationNeeded !== false) {
		return null
	}
	const fareName = stringValue(ticket.name)
	if (!fareName || !SAFE_TEXT.test(fareName) || !priceMatches(ticket.discountedGrossPrice, context)) {
		return null
	}
	return fareName
}

/** The second-class total must equal the quoted checkout and native prices. */
export const secondClassTotalMatches = (raw: Record<string, unknown>, context: MavExactBookingContext): boolean => {
	const travelClasses = Array.isArray(raw.travelClasses) ? raw.travelClasses.map(objectValue) : []
	const second = travelClasses.filter(item => stringValue(item?.name) === '2')
	const total = second.length === 1 ? objectValue(second[0]?.price) : null
	return finiteNumber(total?.amountInDefaultCurrency) === context.checkoutHuf &&
		closeMoney(finiteNumber(total?.amount) ?? Number.NaN, context.nativeEur)
}

const serializedLength = (value: unknown): number | null => {
	try {
		return JSON.stringify(value).length
	} catch {
		return null
	}
}

const offerDataMatches = (raw: Record<string, unknown>, context: MavExactBookingContext): boolean => {
	const serializedOfferData = stringValue(raw.serializedOfferData)
	return serializedOfferData === context.serializedOfferData &&
		serializedOfferData.length <= MAX_OFFER_DATA_LENGTH &&
		stringValue(raw.offerIdentity) === context.offerIdentity
}

const offerTimesMatch = (raw: Record<string, unknown>, bounds: JourneyBounds): boolean =>
	stringValue(objectValue(raw.departure)?.time) === bounds.firstDeparture &&
	stringValue(objectValue(raw.arrival)?.time) === bounds.lastArrival

/** The bounded raw MAV route whose offer data and times are exactly the quoted ones. */
export const rawOffer = (context: MavExactBookingContext, bounds: JourneyBounds): RawOffer | null => {
	const length = serializedLength(context.rawRoute)
	const raw = objectValue(context.rawRoute)
	if (length === null || length > MAX_RAW_ROUTE_LENGTH || !raw) {
		return null
	}
	const details = objectValue(raw.details)
	const rawLegs = Array.isArray(details?.routes) ? details.routes : null
	const tickets = Array.isArray(details?.tickets) ? details.tickets : null
	if (!rawLegs || !tickets || !offerDataMatches(raw, context) || !offerTimesMatch(raw, bounds)) {
		return null
	}
	return { raw, rawLegs, tickets }
}
