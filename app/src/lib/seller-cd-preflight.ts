import { sellerStationsMatch } from './seller-match.js'
import type { SellerProviderBlocker, SellerQuoteRequest } from './seller-quotes.js'
import type { CdSellerRoute, CdSellerRouteResolver } from './seller-cd-types.js'
import { ISO_DAY, nonEmptyString, validInstant } from './seller-cd-values.js'

const ISO_PARTS = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/

interface PreflightSuccess {
	blocker: null
	route: CdSellerRoute
	departureMs: number
}

interface PreflightFailure {
	blocker: SellerProviderBlocker
	route: null
	departureMs: null
}

export type CdPreflight = PreflightSuccess | PreflightFailure

type RequestLeg = SellerQuoteRequest['itinerary']['legs'][number]

interface RequestRule {
	blocked: (request: SellerQuoteRequest) => boolean
	blocker: SellerProviderBlocker
}

const firstDepartureOffDay = (request: SellerQuoteRequest): boolean => {
	const firstDeparture = request.itinerary.legs[0]?.departure
	return validInstant(firstDeparture) && firstDeparture.slice(0, 10) !== request.isoDay
}

/** Request-level limits, checked in order; the first one that applies blocks CD. */
const REQUEST_RULES: readonly RequestRule[] = [
	{
		blocked: request => request.travelClass !== 'second',
		blocker: { code: 'travel-class', reason: '\u010cD wird hier nur f\u00fcr die 2. Klasse gepr\u00fcft.' },
	},
	{
		blocked: request => request.travellers.length !== 1 || request.travellers[0]?.type !== 'ERWACHSENER',
		blocker: { code: 'party', reason: '\u010cD wird hier nur f\u00fcr genau eine erwachsene Person gepr\u00fcft.' },
	},
	{
		blocked: request => request.travellers[0]?.bahncard !== null,
		blocker: { code: 'bahncard', reason: 'Der \u010cD-Preis ber\u00fccksichtigt keine BahnCard.' },
	},
	{
		blocked: request => request.travellers[0]?.deutschlandTicket === true,
		blocker: { code: 'deutschland-ticket', reason: 'Der \u010cD-Preis ber\u00fccksichtigt kein Deutschlandticket.' },
	},
	{
		blocked: request => request.bikeCarriage,
		blocker: { code: 'add-on', reason: 'Der \u010cD-Preis enth\u00e4lt keine Fahrradmitnahme.' },
	},
	{
		blocked: request => !ISO_DAY.test(request.isoDay),
		blocker: { code: 'day', reason: '\u010cD braucht einen eindeutigen Reisetag.' },
	},
	{
		blocked: firstDepartureOffDay,
		blocker: { code: 'day', reason: 'Die \u010cD-Verbindung f\u00e4hrt nicht am gew\u00e4hlten Reisetag ab.' },
	},
]

const railOnly = (legs: readonly RequestLeg[]): boolean =>
	legs.length > 0 && legs.every(leg => leg.mode === 'rail')

const itineraryEndsMatch = (request: SellerQuoteRequest): boolean => {
	const first = request.itinerary.legs[0]
	const last = request.itinerary.legs.at(-1)
	if (!first || !last) {
		return false
	}
	return sellerStationsMatch(first.origin, request.origin) &&
		sellerStationsMatch(last.destination, request.destination)
}

const legStationsKnown = (leg: RequestLeg): boolean =>
	sellerStationsMatch(leg.origin, leg.origin) && sellerStationsMatch(leg.destination, leg.destination)

const legTrainKnown = (leg: RequestLeg): boolean =>
	nonEmptyString(leg.trainCategory) !== null && nonEmptyString(leg.trainNumber) !== null

const legComplete = (leg: RequestLeg): boolean =>
	legStationsKnown(leg) && validInstant(leg.departure) && validInstant(leg.arrival) && legTrainKnown(leg)

const utcMilliseconds = (departure: string): number | null => {
	const parts = ISO_PARTS.exec(departure)
	if (!parts) {
		return null
	}
	const departureMs = Date.UTC(
		Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]),
		Number(parts[4]), Number(parts[5]), Number(parts[6] ?? '0'),
	)
	return Number.isSafeInteger(departureMs) ? departureMs : null
}

const completeRailItinerary = (request: SellerQuoteRequest): boolean => {
	const { legs } = request.itinerary
	return railOnly(legs) && itineraryEndsMatch(request) && legs.every(legComplete)
}

const requestedDeparture = (request: SellerQuoteRequest): number | null => {
	if (!ISO_DAY.test(request.isoDay) || !completeRailItinerary(request)) {
		return null
	}
	const departure = request.itinerary.legs[0]?.departure
	if (departure?.slice(0, 10) !== request.isoDay) {
		return null
	}
	return utcMilliseconds(departure)
}

const resolvedRoute = (request: SellerQuoteRequest, resolveRoute: CdSellerRouteResolver): CdSellerRoute | null => {
	try {
		return resolveRoute(request)
	} catch {
		return null
	}
}

const blocked = (blocker: SellerProviderBlocker): PreflightFailure => ({ blocker, route: null, departureMs: null })

/** Check the request, the itinerary and the verified CD route before any CD request. */
export const cdPreflight = (request: SellerQuoteRequest, resolveRoute: CdSellerRouteResolver): CdPreflight => {
	const ruleBlocker = REQUEST_RULES.find(rule => rule.blocked(request))?.blocker
	if (ruleBlocker) {
		return blocked({ ...ruleBlocker })
	}
	const departureMs = requestedDeparture(request)
	if (departureMs === null) {
		return blocked({ code: 'itinerary', reason: '\u010cD braucht eine vollst\u00e4ndige Verbindung nur mit Z\u00fcgen.' })
	}
	const route = resolvedRoute(request, resolveRoute)
	if (!route || route.trustReturnedStations === true) {
		return blocked({ code: 'route', reason: 'F\u00fcr diese Verbindung fehlt eine gepr\u00fcfte \u010cD-Zuordnung.' })
	}
	return { blocker: null, route, departureMs }
}
