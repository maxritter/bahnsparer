import { sellerStationsMatch, type SellerItineraryLeg, type SellerStationIdentity } from './seller-match.js'
import type { SellerProviderBlocker, SellerQuoteRequest } from './seller-quotes.js'
import type { MavStationRecord } from './seller-mav.js'
import { isInstant, stringValue, validIsoDay } from './seller-mav-values.js'
import { resolvedStation, type ResolveStation } from './seller-mav-stations.js'

export interface PreparedLeg {
	origin: MavStationRecord
	destination: MavStationRecord
}

export interface PreparedRequest {
	origin: MavStationRecord
	destination: MavStationRecord
	legs: PreparedLeg[]
	departure: string
}

interface PreflightSuccess {
	blocker: null
	prepared: PreparedRequest
}

interface PreflightFailure {
	blocker: SellerProviderBlocker
	prepared: null
}

export type Preflight = PreflightSuccess | PreflightFailure

type BlockerCode = SellerProviderBlocker['code']

/** A request leg carrying every field a MAV offer request needs. */
type CompleteLeg = SellerItineraryLeg & {
	origin: SellerStationIdentity
	destination: SellerStationIdentity
	departure: string
	arrival: string
}

const blocked = (code: BlockerCode): PreflightFailure => ({ blocker: { code, reason: null }, prepared: null })

const adultAgeInRange = (age: number): boolean => Number.isInteger(age) && age >= 27 && age <= 64

const oneSupportedAdult = (request: SellerQuoteRequest): boolean => {
	if (request.travellers.length !== 1) {
		return false
	}
	const traveller = request.travellers[0]
	if (traveller?.type !== 'ERWACHSENER') {
		return false
	}
	const ageSupported = traveller.age === undefined || adultAgeInRange(traveller.age)
	return ageSupported && traveller.bahncard === null && traveller.deutschlandTicket !== true
}

/** Request-level checks in the order their blockers are reported. */
const REQUEST_RULES: ReadonlyArray<readonly [BlockerCode, (request: SellerQuoteRequest) => boolean]> = [
	['day', request => validIsoDay(request.isoDay)],
	['travel-class', request => request.travelClass === 'second'],
	['party', oneSupportedAdult],
	['add-on', request => !request.bikeCarriage],
]

const requestBlocker = (request: SellerQuoteRequest): BlockerCode | null =>
	REQUEST_RULES.find(([, passes]) => !passes(request))?.[0] ?? null

const itineraryEndsMatch = (request: SellerQuoteRequest): boolean => {
	const legs = request.itinerary.legs
	if (legs.length === 0 || legs.some(leg => leg.mode !== 'rail')) {
		return false
	}
	const first = legs[0]
	const last = legs.at(-1)
	if (!first || !last) {
		return false
	}
	return sellerStationsMatch(first.origin, request.origin) &&
		sellerStationsMatch(last.destination, request.destination)
}

const orderedLegTimes = (departure: string | null, arrival: string | null): boolean =>
	isInstant(departure) && isInstant(arrival) && Date.parse(arrival) > Date.parse(departure)

const completeLeg = (leg: SellerItineraryLeg): leg is CompleteLeg => {
	if (!leg.origin || !leg.destination || !stringValue(leg.trainCategory)) {
		return false
	}
	return stringValue(leg.trainNumber) !== null && orderedLegTimes(leg.departure, leg.arrival)
}

const legFollows = (previous: SellerItineraryLeg, leg: CompleteLeg): boolean => {
	if (!previous.arrival || !sellerStationsMatch(previous.destination, leg.origin)) {
		return false
	}
	return Date.parse(previous.arrival) <= Date.parse(leg.departure)
}

const preparedLeg = (
	leg: SellerItineraryLeg,
	previous: SellerItineraryLeg | null,
	resolveStation: ResolveStation,
): PreparedLeg | null => {
	if (!completeLeg(leg)) {
		return null
	}
	const origin = resolvedStation(resolveStation, leg.origin)
	const destination = resolvedStation(resolveStation, leg.destination)
	if (!origin || !destination) {
		return null
	}
	return !previous || legFollows(previous, leg) ? { origin, destination } : null
}

const preparedLegs = (
	request: SellerQuoteRequest,
	resolveStation: ResolveStation,
): PreparedLeg[] | null => {
	const legs: PreparedLeg[] = []
	for (const [index, leg] of request.itinerary.legs.entries()) {
		const previous = index > 0 ? request.itinerary.legs[index - 1] ?? null : null
		const prepared = preparedLeg(leg, previous, resolveStation)
		if (!prepared) {
			return null
		}
		legs.push(prepared)
	}
	return legs
}

const finishedPreflight = (
	request: SellerQuoteRequest,
	route: Omit<PreparedRequest, 'departure'>,
): Preflight => {
	const { origin, destination, legs } = route
	if (legs[0]?.origin.code !== origin.code || legs.at(-1)?.destination.code !== destination.code) {
		return blocked('route')
	}
	const departure = request.itinerary.legs[0]?.departure
	if (!departure?.startsWith(request.isoDay)) {
		return blocked('day')
	}
	return { blocker: null, prepared: { origin, destination, legs, departure } }
}

export const prepareRequest = (
	request: SellerQuoteRequest,
	resolveStation: ResolveStation,
): Preflight => {
	const requestCode = requestBlocker(request)
	if (requestCode) {
		return blocked(requestCode)
	}
	const origin = resolvedStation(resolveStation, request.origin)
	const destination = resolvedStation(resolveStation, request.destination)
	if (!origin || !destination) {
		return blocked('route')
	}
	const legs = itineraryEndsMatch(request) ? preparedLegs(request, resolveStation) : null
	return legs ? finishedPreflight(request, { origin, destination, legs }) : blocked('itinerary')
}
