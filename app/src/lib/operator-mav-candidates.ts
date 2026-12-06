// Read MAV's offer list into candidates that name the requested train journey.

import type { SellerStationIdentity } from './seller-match.js'
import type { SellerQuoteRequest } from './seller-quotes.js'
import { MAV_SELLER_ID, type MavStationRecord } from './seller-mav.js'
import type { FareOptions } from './types.js'
import {
	chainedSegments, instantPair, integer, objectValue, railSegments, timeOf,
	type ParsedSegment, type RouteStation,
} from './operator-mav-segments.js'

const MAV_OPERATOR_CODE = '1155'
const MAV_NAME = 'M\u00c1V'
// Offer flags that must all be explicitly false for a plain one-way ticket.
const RESTRICTION_FLAGS = [
	'domesticSeasonTicket', 'hungaryPass', 'onlyForRegisteredUser', 'orderDisabled', 'pricingFailed',
] as const

export interface MavCandidate {
	request: SellerQuoteRequest
	operator: 'M\u00c1V' | 'M\u00c1V + Partner'
	/**
	 * When the traveller leaves the station they asked about and reaches the one
	 * they asked for - M\u00c1V's own figures for the whole offer.
	 *
	 * Not the first train's departure: an offer can start with a walk between
	 * platform levels (Berlin Hbf -> Berlin Hbf (Tief)) or end with city
	 * transport (Budapest-Nyugati -> Budapest-Keleti, 35 minutes). Taking the
	 * train's times instead would claim the last train arrives at a station it
	 * never reaches.
	 */
	departure: string
	arrival: string
}

/** The requested stations an offer must answer for. */
export interface MavCandidateRoute {
	originIdentity: SellerStationIdentity
	destinationIdentity: SellerStationIdentity
	from: MavStationRecord
	to: MavStationRecord
}

interface OfferSummary {
	departure: string
	arrival: string
	transfers: number
}

const internalStationIdentity = (code: string, name: string): SellerStationIdentity => ({
	identifiers: [`${MAV_SELLER_ID}:${code}`],
	displayName: name,
})

const plainOneWay = (raw: Record<string, unknown>): boolean =>
	RESTRICTION_FLAGS.every(flag => raw[flag] === false) && raw.direction === 'OneWay'

const offerSummary = (raw: Record<string, unknown>, isoDay: string): OfferSummary | null => {
	const times = instantPair(timeOf(raw.departure), timeOf(raw.arrival))
	const transfers = integer(raw.transfersCount)
	if (!times || Date.parse(times.arrival) <= Date.parse(times.departure) ||
		times.departure.slice(0, 10) !== isoDay) {
		return null
	}
	if (transfers === null || transfers < 0 || !plainOneWay(raw)) {
		return null
	}
	return { ...times, transfers }
}

const railWithinOffer = (rail: readonly ParsedSegment[], summary: OfferSummary): boolean => {
	const firstRail = rail[0]
	const lastRail = rail.at(-1)
	if (!firstRail || !lastRail || rail.length - 1 !== summary.transfers) {
		return false
	}
	return Date.parse(firstRail.departure) >= Date.parse(summary.departure) &&
		Date.parse(lastRail.arrival) <= Date.parse(summary.arrival)
}

const endpointIdentity = (
	station: RouteStation,
	requested: { code: string, identity: SellerStationIdentity },
): SellerStationIdentity => station.code === requested.code
	? requested.identity
	: internalStationIdentity(station.code, station.name)

interface OfferEnds {
	origin: SellerStationIdentity
	destination: SellerStationIdentity
}

// M\u00c1V answers a Berlin Hbf request with an itinerary boarding at Berlin Hbf
// (Tief) - its own platform-level station (measured 2026-09-02). The offer is
// still the answer to the pair we asked about, so the trip keeps the
// traveller's stations while the itinerary names the ones M\u00c1V will print on
// the ticket, which is what the same-journey check then reproduces exactly.
const offerEnds = (
	first: ParsedSegment,
	last: ParsedSegment,
	route: MavCandidateRoute,
): OfferEnds => ({
	origin: endpointIdentity(first.origin, { code: route.from.code, identity: route.originIdentity }),
	destination: endpointIdentity(last.destination, { code: route.to.code, identity: route.destinationIdentity }),
})

const railLegs = (
	rail: readonly ParsedSegment[],
	first: ParsedSegment,
	last: ParsedSegment,
	ends: OfferEnds,
): SellerQuoteRequest['itinerary']['legs'] => rail.map(segment => ({
	mode: 'rail' as const,
	origin: endpointIdentity(segment.origin, { code: first.origin.code, identity: ends.origin }),
	destination: endpointIdentity(segment.destination, { code: last.destination.code, identity: ends.destination }),
	departure: segment.departure,
	arrival: segment.arrival,
	trainCategory: segment.category ?? '',
	trainNumber: segment.number ?? '',
}))

const candidateOperator = (rail: readonly ParsedSegment[]): MavCandidate['operator'] | null => {
	const operatorCodes = rail.map(segment => segment.operatorCode ?? '')
	if (!operatorCodes.includes(MAV_OPERATOR_CODE)) {
		return null
	}
	return operatorCodes.every(code => code === MAV_OPERATOR_CODE) ? MAV_NAME : 'M\u00c1V + Partner'
}

const offerParts = (
	value: unknown,
	isoDay: string,
): { summary: OfferSummary, segments: ParsedSegment[], rail: ParsedSegment[] } | null => {
	const raw = objectValue(value)
	const details = objectValue(raw?.details)
	if (!raw || !details || !Array.isArray(details.routes) || details.routes.length === 0) {
		return null
	}
	const summary = offerSummary(raw, isoDay)
	const segments = summary && chainedSegments(details.routes)
	const rail = segments && railSegments(segments)
	if (!summary || !segments || !rail || !railWithinOffer(rail, summary)) {
		return null
	}
	return { summary, segments, rail }
}

const candidateFrom = (
	value: unknown,
	route: MavCandidateRoute,
	isoDay: string,
	options: FareOptions,
): MavCandidate | null => {
	const parts = offerParts(value, isoDay)
	if (!parts) {
		return null
	}
	const { summary, segments, rail } = parts
	const firstSegment = segments[0]
	const lastSegment = segments.at(-1)
	// The outer ends are the ones we asked M\u00c1V about, so the offer answers for
	// them even when M\u00c1V routes from a platform-level station of its own:
	// measured 2026-09-02, a Berlin Hbf request comes back boarding at Berlin
	// Hbf (Tief). Everything BETWEEN the ends still has to chain exactly.
	//
	// A link BEFORE the first train or AFTER the last one is part of the journey
	// M\u00c1V sells but not of the train journey being compared: measured 2026-09-02,
	// Dresden Hbf -> Budapest-Keleti runs its last train only to
	// Budapest-Nyugati and reaches Keleti by city transport 35 minutes later,
	// and Berlin Hbf -> Budapest-Keleti starts by walking down to Berlin Hbf
	// (Tief). Presenting either as a train between the searched stations would
	// name a station the train never calls at, or a departure the traveller
	// cannot make. Links BETWEEN two trains are skipped as before.
	if (!firstSegment || !lastSegment || rail[0] !== firstSegment || rail.at(-1) !== lastSegment) {
		return null
	}
	const ends = offerEnds(firstSegment, lastSegment, route)
	const legs = railLegs(rail, firstSegment, lastSegment, ends)
	const operator = candidateOperator(rail)
	const traveller = options.travellers[0]
	if (!operator || !traveller) {
		return null
	}
	return {
		operator,
		departure: summary.departure,
		arrival: summary.arrival,
		request: {
			origin: ends.origin,
			destination: ends.destination,
			isoDay,
			travelClass: 'second',
			travellers: [{ ...traveller, bahncard: null, deutschlandTicket: false }],
			bikeCarriage: false,
			itinerary: { legs },
		},
	}
}

const offerList = (body: string): unknown[] => {
	let data: unknown
	try {
		data = JSON.parse(body) as unknown
	} catch {
		throw new Error('M\u00c1V lieferte keine lesbare Verbindungsliste')
	}
	const root = objectValue(data)
	if (!root || !Array.isArray(root.route) || !Array.isArray(root.warningMessages)) {
		throw new Error('M\u00c1V lieferte eine unvollst\u00e4ndige Verbindungsliste')
	}
	if (root.warningMessages.length > 0) {
		throw new Error('M\u00c1V lieferte Warnungen statt einer vollst\u00e4ndigen Verbindungsliste')
	}
	return root.route
}

/** Every offer on the requested day that is a plain train journey M\u00c1V can price. */
export const candidatesFrom = (
	body: string,
	route: MavCandidateRoute,
	isoDay: string,
	options: FareOptions,
): MavCandidate[] => offerList(body)
	.map(value => candidateFrom(value, route, isoDay, options))
	.filter((candidate): candidate is MavCandidate => candidate !== null)
