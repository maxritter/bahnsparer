import { sellerStationsMatch, type SellerItineraryLeg, type SellerStationIdentity } from './seller-match.js'
import type { SellerProviderBlocker, SellerQuoteRequest } from './seller-quotes.js'
import type {
	OebbExactFareContext, OebbSellerProviderOptions, OebbStationRecord,
} from './seller-oebb.js'
import { SAFE_TEXT, orderedInstants, validIsoDay, validStation } from './seller-oebb-values.js'

interface PreparedRequest {
	context: OebbExactFareContext
}

export type Preflight =
	| { blocker: null, prepared: PreparedRequest }
	| { blocker: SellerProviderBlocker, prepared: null }

type BlockerCode = SellerProviderBlocker['code']
type ResolveStation = OebbSellerProviderOptions['resolveStation']

interface StationPair {
	origin: OebbStationRecord
	destination: OebbStationRecord
}

/** The one rail leg of a request with every field the OEBB shop needs. */
type CompleteLeg = SellerItineraryLeg & {
	origin: SellerStationIdentity
	destination: SellerStationIdentity
	departure: string
	arrival: string
	trainCategory: string
	trainNumber: string
}

const blocked = (code: BlockerCode): Preflight => ({ blocker: { code, reason: null }, prepared: null })

const resolvedStation = (
	resolver: ResolveStation,
	station: SellerStationIdentity,
): OebbStationRecord | null => {
	try {
		const value = resolver(station)
		return validStation(value) ? value : null
	} catch {
		return null
	}
}

const adultAgeInRange = (age: number): boolean => Number.isInteger(age) && age >= 27 && age <= 64

const oneSupportedAdult = (request: SellerQuoteRequest): boolean => {
	if (request.travellers.length !== 1) {
		return false
	}
	const traveller = request.travellers[0]
	if (traveller?.type !== 'ERWACHSENER' || traveller.bahncard !== null) {
		return false
	}
	return traveller.deutschlandTicket !== true &&
		(traveller.age === undefined || adultAgeInRange(traveller.age))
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

const safeText = (value: string | null): value is string => value !== null && Boolean(value) && SAFE_TEXT.test(value)

const legTimesValid = (leg: SellerItineraryLeg, isoDay: string): boolean => {
	const { departure, arrival } = leg
	if (!departure || !arrival || !orderedInstants(departure, arrival)) {
		return false
	}
	return departure.slice(0, 10) === isoDay
}

const completeLeg = (leg: SellerItineraryLeg, request: SellerQuoteRequest): leg is CompleteLeg => {
	if (leg.mode !== 'rail' || !sellerStationsMatch(leg.origin, request.origin)) {
		return false
	}
	return sellerStationsMatch(leg.destination, request.destination) &&
		legTimesValid(leg, request.isoDay) && safeText(leg.trainCategory) && safeText(leg.trainNumber)
}

const singleLeg = (request: SellerQuoteRequest): CompleteLeg | null => {
	const legs = request.itinerary.legs
	const leg = legs.length === 1 ? legs[0] : undefined
	return leg && completeLeg(leg, request) ? leg : null
}

const resolvedEnds = (request: SellerQuoteRequest, resolveStation: ResolveStation): StationPair | null => {
	const origin = resolvedStation(resolveStation, request.origin)
	const destination = resolvedStation(resolveStation, request.destination)
	return origin && destination ? { origin, destination } : null
}

const sameSearchStation = (
	station: OebbStationRecord | null,
	expected: OebbStationRecord,
): station is OebbStationRecord => station?.searchNumber === expected.searchNumber

/** The leg's own stations, which must search as the requested ends. */
const legStations = (leg: CompleteLeg, ends: StationPair, resolveStation: ResolveStation): StationPair | null => {
	const origin = resolvedStation(resolveStation, leg.origin)
	const destination = resolvedStation(resolveStation, leg.destination)
	return sameSearchStation(origin, ends.origin) && sameSearchStation(destination, ends.destination)
		? { origin, destination }
		: null
}

const fareContext = (
	request: SellerQuoteRequest,
	leg: CompleteLeg,
	{ origin, destination }: StationPair,
): OebbExactFareContext => ({
	request,
	origin,
	destination,
	leg: {
		origin,
		destination,
		departure: leg.departure,
		arrival: leg.arrival,
		trainCategory: leg.trainCategory,
		trainNumber: leg.trainNumber,
	},
})

export const prepareRequest = (
	request: SellerQuoteRequest,
	resolveStation: ResolveStation,
): Preflight => {
	const requestCode = requestBlocker(request)
	if (requestCode) {
		return blocked(requestCode)
	}
	const ends = resolvedEnds(request, resolveStation)
	if (!ends) {
		return blocked('route')
	}
	const leg = singleLeg(request)
	const stations = leg ? legStations(leg, ends, resolveStation) : null
	return leg && stations
		? { blocker: null, prepared: { context: fareContext(request, leg, stations) } }
		: blocked('itinerary')
}
