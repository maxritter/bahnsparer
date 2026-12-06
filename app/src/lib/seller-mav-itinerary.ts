import { sellerItinerariesMatch, type SellerItinerary, type SellerItineraryLeg } from './seller-match.js'
import type { SellerQuoteRequest } from './seller-quotes.js'
import type { PreparedLeg, PreparedRequest } from './seller-mav-request.js'
import {
	UNSUPPORTED, INVALID, checkedRoutes, type ParseRejection, type ReturnedRoute,
} from './seller-mav-routes.js'

const RAIL_MODALITY = 100

export interface ParsedItinerary {
	itinerary: SellerItinerary
	operatorCodes: string[]
}

type RouteItineraryResult = { kind: 'valid', parsed: ParsedItinerary } | ParseRejection

interface RailRoute extends ReturnedRoute {
	category: string
	number: string
	operatorCode: string
}

interface RailMatch {
	routes: readonly ReturnedRoute[]
	railIndexes: readonly number[]
	requestedLegs: readonly SellerItineraryLeg[]
	preparedLegs: readonly PreparedLeg[]
}

type RailLegResult = { kind: 'valid', leg: SellerItineraryLeg, operatorCode: string } | ParseRejection

type SegmentKind = 'rail' | 'pseudo' | ParseRejection['kind']

const segmentKind = (route: ReturnedRoute): SegmentKind => {
	const trainFields = [route.category, route.number, route.trainId]
	if (trainFields.every(field => field !== null)) {
		return route.modalityCode === RAIL_MODALITY && route.operatorCode ? 'rail' : 'unsupported'
	}
	// The link M\u00c1V runs no train on, named by the absence of every train
	// identity rather than by a duration - see operator-mav.ts.
	const pseudoSegment = trainFields.every(field => field === null) &&
		route.operatorCode === null && route.modalityCode === null
	return pseudoSegment ? 'pseudo' : 'invalid'
}

type RailIndexes = { kind: 'valid', indexes: number[] } | ParseRejection

const railRouteIndexes = (routes: readonly ReturnedRoute[], expectedCounts: readonly number[]): RailIndexes => {
	const indexes: number[] = []
	for (const [index, route] of routes.entries()) {
		const kind = segmentKind(route)
		if (kind === 'unsupported' || kind === 'invalid') {
			return { kind }
		}
		if (kind === 'rail') {
			indexes.push(index)
		}
	}
	return expectedCounts.every(count => count === indexes.length) ? { kind: 'valid', indexes } : INVALID
}

const isRailRoute = (route: ReturnedRoute | undefined): route is RailRoute =>
	Boolean(route?.category && route.number && route.operatorCode)

const touchesStation = (segments: readonly ReturnedRoute[], code: string): boolean =>
	segments.some(segment => segment.originCode === code || segment.destinationCode === code)

const boundariesMatch = (match: RailMatch, index: number, rawIndex: number, resolved: PreparedLeg): boolean => {
	const previousRail = index > 0 ? match.railIndexes[index - 1] ?? -1 : -1
	const nextRail = match.railIndexes[index + 1] ?? match.routes.length
	return touchesStation(match.routes.slice(previousRail + 1, rawIndex + 1), resolved.origin.code) &&
		touchesStation(match.routes.slice(rawIndex, nextRail), resolved.destination.code)
}

const railLeg = (match: RailMatch, index: number): RailLegResult => {
	const rawIndex = match.railIndexes[index]
	const route = rawIndex === undefined ? undefined : match.routes[rawIndex]
	const requested = match.requestedLegs[index]
	const resolved = match.preparedLegs[index]
	if (rawIndex === undefined || !isRailRoute(route) || !requested || !resolved) {
		return INVALID
	}
	if (!boundariesMatch(match, index, rawIndex, resolved)) {
		return UNSUPPORTED
	}
	return {
		kind: 'valid',
		leg: {
			mode: 'rail',
			origin: requested.origin,
			destination: requested.destination,
			departure: route.departure,
			arrival: route.arrival,
			trainCategory: route.category,
			trainNumber: route.number,
		},
		operatorCode: route.operatorCode,
	}
}

const railLegs = (match: RailMatch): RouteItineraryResult => {
	const legs: SellerItineraryLeg[] = []
	const operatorCodes: string[] = []
	for (const index of match.railIndexes.keys()) {
		const result = railLeg(match, index)
		if (result.kind !== 'valid') {
			return result
		}
		legs.push(result.leg)
		operatorCodes.push(result.operatorCode)
	}
	return { kind: 'valid', parsed: { itinerary: { legs }, operatorCodes } }
}

export const routeItinerary = (
	raw: Record<string, unknown>,
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
): RouteItineraryResult => {
	const checked = checkedRoutes(raw, prepared)
	if (checked.kind !== 'valid') {
		return checked
	}
	const requestedLegs = request.itinerary.legs
	const rails = railRouteIndexes(checked.routes, [requestedLegs.length, prepared.legs.length])
	if (rails.kind !== 'valid') {
		return rails
	}
	const matched = railLegs({
		routes: checked.routes, railIndexes: rails.indexes, requestedLegs, preparedLegs: prepared.legs,
	})
	if (matched.kind !== 'valid') {
		return matched
	}
	return sellerItinerariesMatch(matched.parsed.itinerary, request.itinerary) ? matched : UNSUPPORTED
}
