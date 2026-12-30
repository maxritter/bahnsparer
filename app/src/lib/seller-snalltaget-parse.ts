import type { SellerQuoteRequest, SellerTravelClass } from './seller-quotes.js'
import { desiredBundles, type ParsedBundle } from './seller-snalltaget-bundles.js'
import type { PreparedRequest } from './seller-snalltaget-request.js'
import {
	hasBothComfortZones, matchingAdultPassengers, offerSections, productFamilyMap, travelRoutes,
	type OfferSections,
} from './seller-snalltaget-offer.js'
import {
	legMatchesRequest, routeLeg, routeLegParts, type RouteLeg,
} from './seller-snalltaget-route-leg.js'
import { objectValue, type JsonObject } from './seller-snalltaget-values.js'

export type { ParsedBundle, ProductFamilyId } from './seller-snalltaget-bundles.js'
export { SNALLTAGET_RAIL_SERVICES } from './seller-snalltaget-route-leg.js'

export interface ParsedRoute extends RouteLeg {
	bundles: ParsedBundle[]
}

type RequestedLeg = SellerQuoteRequest['itinerary']['legs'][number]

interface RouteScope {
	prepared: PreparedRequest
	requestedLeg: RequestedLeg
	productFamilies: Map<string, JsonObject>
	travelClass: SellerTravelClass
	passengerCount: number
}

type RouteOutcome =
	| { kind: 'invalid' }
	| { kind: 'skip' }
	| { kind: 'match', route: ParsedRoute }

const INVALID_OUTCOME: RouteOutcome = { kind: 'invalid' }
const SKIP_OUTCOME: RouteOutcome = { kind: 'skip' }

const routeOutcome = (value: unknown, scope: RouteScope): RouteOutcome => {
	const route = objectValue(value)
	if (!route || !Array.isArray(route.legs) || !Array.isArray(route.bundles)) {
		return INVALID_OUTCOME
	}
	if (route.legs.length !== 1) {
		return SKIP_OUTCOME
	}
	const parts = routeLegParts(route.legs[0])
	const leg = routeLeg(route, parts)
	const salesRestrictions = parts?.leg.salesRestrictions
	if (!leg || !Array.isArray(salesRestrictions)) {
		return INVALID_OUTCOME
	}
	const bundles = salesRestrictions.length === 0 && legMatchesRequest(leg, scope.prepared, scope.requestedLeg)
		? desiredBundles(route.bundles, leg.legId, scope.productFamilies, scope.travelClass, scope.passengerCount)
		: null
	return bundles ? { kind: 'match', route: { ...leg, bundles } } : SKIP_OUTCOME
}

/** Every exactly matching route, or null when any route is malformed. */
const matchingRoutes = (routes: unknown[], scope: RouteScope): ParsedRoute[] | null => {
	const matches: ParsedRoute[] = []
	for (const value of routes) {
		const outcome = routeOutcome(value, scope)
		if (outcome.kind === 'invalid') {
			return null
		}
		if (outcome.kind === 'match') {
			matches.push(outcome.route)
		}
	}
	return matches
}

const routeScope = (
	offer: OfferSections,
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
): RouteScope | null => {
	const productFamilies = productFamilyMap(offer.productFamilies)
	const requestedLeg = request.itinerary.legs[0]
	if (!productFamilies || !hasBothComfortZones(offer.comfortZones) || !requestedLeg) {
		return null
	}
	return {
		prepared,
		requestedLeg,
		productFamilies,
		travelClass: request.travelClass,
		passengerCount: prepared.search.passengers.length,
	}
}

const INVALID_ROUTE = { valid: false, route: null } as const

/** Find the one exact requested route in a Snalltaget search response. */
export const parsedRoute = (
	data: unknown,
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
): { valid: boolean, route: ParsedRoute | null } => {
	const offer = offerSections(data)
	const expectedCount = prepared.search.passengers.length
	const scope = offer && matchingAdultPassengers(offer.passengers, expectedCount)
		? routeScope(offer, request, prepared)
		: null
	const routes = offer && scope ? travelRoutes(offer.travels) : null
	const matches = routes && scope ? matchingRoutes(routes, scope) : null
	if (!matches) {
		return INVALID_ROUTE
	}
	return { valid: true, route: matches.length === 1 ? matches[0] ?? null : null }
}
