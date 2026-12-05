import type { EcbRateProvider, SellerEuroApproximation } from './seller-fx.js'
import type { SellerItinerary, SellerStationIdentity } from './seller-match.js'
import type { SellerQuoteRequest } from './seller-quotes.js'
import { sellerExplicitInstant } from './seller-request.js'
import {
	createSnalltagetSellerProvider, SNALLTAGET_SEARCH_ENDPOINT, SNALLTAGET_TOKEN_ENDPOINT, SNALLTAGET_RAIL_SERVICES,
	type SnalltagetExactBookingResolver, type SnalltagetSearchRequest,
} from './seller-snalltaget.js'
import {
	resolveSnalltagetOperatorRequestStation, resolveSnalltagetOperatorStation,
	snalltagetPairRunsOn, snalltagetPotentialPair,
	type ResolvedSnalltagetOperatorStation,
} from './operator-snalltaget-stations.js'
import type { OperatorBlocker, OperatorProvider, OperatorRoute, OperatorTrip } from './operators.js'
import type { FareOptions, Leg, Station, Transport, TransportResponse } from './types.js'

export const SNALLTAGET_OPERATOR_ID = 'snalltaget'

const SCAN_BOOKING: SnalltagetExactBookingResolver = async () => ({
	href: 'bahnsparer-scan://snalltaget',
	precision: 'fare',
	automation: 'same-origin-webview',
})

const SITE_ORIGIN = 'https://www.snalltaget.se'
const BROWSER_USER_AGENT =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
	'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/

interface SnalltagetRoute extends OperatorRoute {
	origin: Station
	destination: Station
	originIdentity: SellerStationIdentity
	destinationIdentity: SellerStationIdentity
	from: ResolvedSnalltagetOperatorStation
	to: ResolvedSnalltagetOperatorStation
}

interface SnalltagetCandidate {
	routeId: string
	trainCategory: string
	trainNumber: string
	departure: string
	arrival: string
	originUic: string
	destinationUic: string
}

export interface SnalltagetOperatorOptions {
	transport: Transport
	rates: EcbRateProvider
	resolveExactBooking?: SnalltagetExactBookingResolver | null
}

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const isRoute = (route: OperatorRoute): route is SnalltagetRoute =>
	route.providerId === SNALLTAGET_OPERATOR_ID &&
	objectValue(route) !== null && objectValue(route)?.from !== undefined && objectValue(route)?.to !== undefined

const oneSupportedAdult = (options: FareOptions): boolean => {
	if (options.travellers.length !== 1) return false
	const traveller = options.travellers[0]
	return traveller?.type === 'ERWACHSENER' &&
		(traveller.age === undefined ||
			(Number.isInteger(traveller.age) && traveller.age >= 26 && traveller.age <= 64))
}

const blocker = (options: FareOptions): OperatorBlocker | null => {
	if (options.firstClass) return 'first-class'
	return oneSupportedAdult(options) && !options.bikeCarriage ? null : 'party'
}

const tokenRequest = async (transport: Transport): Promise<TransportResponse> => transport({
	url: SNALLTAGET_TOKEN_ENDPOINT,
	method: 'GET',
	headers: {
		Accept: 'application/json',
		'Accept-Language': 'en-GB,en;q=0.9',
		'Content-Type': 'application/json',
		Referer: `${SITE_ORIGIN}/`,
		'User-Agent': BROWSER_USER_AGENT,
	},
	body: null,
})

const accessTokenFrom = (response: TransportResponse): string => {
	let data: unknown
	try {
		data = JSON.parse(response.body) as unknown
	} catch {
		throw new Error('Sn\u00e4llt\u00e5get lieferte kein lesbares Zugriffstoken')
	}
	const root = objectValue(data)
	const token = stringValue(root?.access_token)
	const expiresIn = root?.expires_in
	if (!token || token.length < 20 || token.length > 8_192 ||
		typeof expiresIn !== 'number' || !Number.isInteger(expiresIn) ||
		expiresIn < 60 || expiresIn > 3_600) {
		throw new Error('Sn\u00e4llt\u00e5get lieferte ein ung\u00fcltiges Zugriffstoken')
	}
	return token
}

const exactSearchRequest = (route: SnalltagetRoute, isoDay: string): SnalltagetSearchRequest => ({
	origin: route.from.searchValue,
	destination: route.to.searchValue,
	departure: isoDay,
	oppositedate: null,
	passengers: [{ type: 'AD' }],
	travelWithpet: false,
})

const searchRequest = async (
	transport: Transport,
	request: SnalltagetSearchRequest,
	accessToken: string,
): Promise<TransportResponse> => transport({
	url: SNALLTAGET_SEARCH_ENDPOINT,
	method: 'POST',
	headers: {
		Accept: 'application/json',
		'Accept-Language': 'en-GB,en;q=0.9',
		Authorization: `Bearer ${accessToken}`,
		'Content-Type': 'application/json',
		Origin: SITE_ORIGIN,
		Referer: `${SITE_ORIGIN}/`,
		'User-Agent': BROWSER_USER_AGENT,
	},
	body: JSON.stringify(request),
})

const candidatesFrom = (
	body: string,
	route: SnalltagetRoute,
	isoDay: string,
): SnalltagetCandidate[] => {
	let data: unknown
	try {
		data = JSON.parse(body) as unknown
	} catch {
		throw new Error('Sn\u00e4llt\u00e5get lieferte keine lesbare Verbindungsliste')
	}
	const offer = objectValue(objectValue(data)?.offer)
	if (!offer || !Array.isArray(offer.travels)) {
		throw new Error('Sn\u00e4llt\u00e5get lieferte keine vollst\u00e4ndige Verbindungsliste')
	}
	const candidates: SnalltagetCandidate[] = []
	for (const travelValue of offer.travels) {
		const travel = objectValue(travelValue)
		if (!travel || !Array.isArray(travel.routes)) {
			throw new Error('Sn\u00e4llt\u00e5get lieferte eine unvollst\u00e4ndige Verbindungsliste')
		}
		for (const routeValue of travel.routes) {
			const returnedRoute = objectValue(routeValue)
			if (!returnedRoute || !Array.isArray(returnedRoute.legs) ||
				!Array.isArray(returnedRoute.bundles)) {
				throw new Error('Sn\u00e4llt\u00e5get lieferte eine ung\u00fcltige Verbindung')
			}
			if (returnedRoute.legs.length !== 1) continue
			const leg = objectValue(returnedRoute.legs[0])
			const departureStation = objectValue(leg?.departureStation)
			const arrivalStation = objectValue(leg?.arrivalStation)
			const serviceType = objectValue(leg?.serviceType)
			const routeId = stringValue(returnedRoute.id)
			const trainNumber = stringValue(leg?.serviceName)
			const departureLocal = stringValue(departureStation?.departureTimestamp)
			const arrivalLocal = stringValue(arrivalStation?.arrivalTimestamp)
			const originUic = stringValue(departureStation?.uicStationCode)
			const destinationUic = stringValue(arrivalStation?.uicStationCode)
			if (!leg || !routeId || !trainNumber || !departureLocal || !arrivalLocal ||
				!LOCAL_DATE_TIME.test(departureLocal) || !LOCAL_DATE_TIME.test(arrivalLocal) ||
				!originUic || !destinationUic || !serviceType ||
				!stringValue(serviceType.code) ||
				SNALLTAGET_RAIL_SERVICES[String(serviceType.code)] !== stringValue(serviceType.modality) ||
				stringValue(serviceType.name) !== 'Sn\u00e4llt\u00e5get' ||
				!Array.isArray(leg.salesRestrictions)) {
				throw new Error('Sn\u00e4llt\u00e5get lieferte eine unvollst\u00e4ndige Verbindung')
			}
			if (originUic !== route.from.uicCode || destinationUic !== route.to.uicCode ||
				departureLocal.slice(0, 10) !== isoDay || leg.salesRestrictions.length !== 0) continue
			const departure = sellerExplicitInstant(departureLocal)
			const arrival = sellerExplicitInstant(arrivalLocal)
			if (!departure || !arrival || Date.parse(arrival) <= Date.parse(departure)) {
				throw new Error('Sn\u00e4llt\u00e5get lieferte ung\u00fcltige Fahrzeiten')
			}
			candidates.push({ routeId, trainCategory: String(serviceType.code), trainNumber, departure, arrival, originUic, destinationUic })
		}
	}
	return candidates
}

const quoteRequest = (
	route: SnalltagetRoute,
	isoDay: string,
	options: FareOptions,
	candidate: SnalltagetCandidate,
): SellerQuoteRequest => ({
	origin: route.originIdentity,
	destination: route.destinationIdentity,
	isoDay,
	travelClass: 'second',
	travellers: [{ ...options.travellers[0]!, bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: { legs: [{
		mode: 'rail',
		origin: route.originIdentity,
		destination: route.destinationIdentity,
		departure: candidate.departure,
		arrival: candidate.arrival,
		trainCategory: candidate.trainCategory,
		trainNumber: candidate.trainNumber,
	}] },
})

const matchesLeg = (leg: Leg): boolean =>
	['STNIGHT', 'STTRAIN', 'DNZ'].includes(leg.category?.trim().toUpperCase() ?? '') ||
	/sn[a\u00e4]llt[a\u00e5]get/i.test(leg.operator ?? '')

const tripFrom = (
	route: SnalltagetRoute,
	candidate: SnalltagetCandidate,
	quote: SellerEuroApproximation,
	quoteId: string,
	fareName: string,
	bookingHref: string,
	itinerary: SellerItinerary,
): OperatorTrip => ({
	id: quoteId,
	providerId: SNALLTAGET_OPERATOR_ID,
	operator: 'Sn\u00e4llt\u00e5get',
	departure: candidate.departure,
	arrival: candidate.arrival,
	durationMs: Date.parse(candidate.arrival) - Date.parse(candidate.departure),
	price: quote.approximateEur,
	originalPrice: quote.original,
	priceApproximation: {
		source: quote.rate.source,
		observedOn: quote.rate.observedOn,
		unitsPerEuro: quote.rate.unitsPerEuro,
		cardOrIssuerFxFeesExcluded: quote.cardOrIssuerFxFeesExcluded,
	},
	changes: 0,
	departureStation: route.origin.name,
	arrivalStation: route.destination.name,
	departureStopId: candidate.originUic,
	arrivalStopId: candidate.destinationUic,
	className: fareName,
	itinerary,
	booking: { href: bookingHref, precision: 'fare' },
})

/** Create Sn\u00e4llt\u00e5get as an independently discoverable train operator. */
export const createSnalltagetOperator = (options: SnalltagetOperatorOptions): OperatorProvider => ({
	id: SNALLTAGET_OPERATOR_ID,
	name: 'Sn\u00e4llt\u00e5get',
	role: 'operator',
	surfaces: {
		dayList: options.resolveExactBooking !== null && options.resolveExactBooking !== undefined,
		calendar: true,
		background: true,
	},
	scanPolicy: { concurrency: 1, spacingMs: 1_000 },
	matchesLeg,
	serves (origin, destination) {
		const from = resolveSnalltagetOperatorStation(origin)
		const to = resolveSnalltagetOperatorStation(destination)
		if (!from || !to || !snalltagetPotentialPair(from.providerId, to.providerId)) return null
		return {
			providerId: SNALLTAGET_OPERATOR_ID,
			origin,
			destination,
			originIdentity: from.identity,
			destinationIdentity: to.identity,
			from,
			to,
		}
	},
	blocks: blocker,
	blockReason (_options, reason) {
		return reason === 'first-class'
			? 'Sn\u00e4llt\u00e5get kann hier nur einen vollst\u00e4ndigen Preis f\u00fcr einen Sitzplatz der 2. Klasse liefern.'
			: 'Sn\u00e4llt\u00e5get kann hier nur eine erwachsene Person ohne Fahrrad vollst\u00e4ndig bepreisen.'
	},
	async day (rawRoute, isoDay, fareOptions) {
		const resolveExactBooking = options.resolveExactBooking
		if (!resolveExactBooking) return []
		if (!isRoute(rawRoute) || blocker(fareOptions) !== null ||
			!snalltagetPairRunsOn(rawRoute.from.providerId, rawRoute.to.providerId, isoDay)) return []
		const token = await tokenRequest(options.transport)
		if (token.status !== 200) throw new Error(`Sn\u00e4llt\u00e5get token -> HTTP ${token.status}`)
		const accessToken = accessTokenFrom(token)
		const request = exactSearchRequest(rawRoute, isoDay)
		const search = await searchRequest(options.transport, request, accessToken)
		if (search.status !== 200) throw new Error(`Sn\u00e4llt\u00e5get -> HTTP ${search.status}`)
		const candidates = candidatesFrom(search.body, rawRoute, isoDay)
		if (candidates.length === 0) return []
		const replay: Transport = transportRequest => {
			if (transportRequest.url === SNALLTAGET_TOKEN_ENDPOINT) return Promise.resolve(token)
			if (transportRequest.url === SNALLTAGET_SEARCH_ENDPOINT) return Promise.resolve(search)
			return options.transport(transportRequest)
		}
		const seller = createSnalltagetSellerProvider({
			transport: replay,
			resolveStation: resolveSnalltagetOperatorRequestStation,
			resolveExactBooking,
		})
		const trips: OperatorTrip[] = []
		for (const candidate of candidates) {
			const result = await seller.quotes(quoteRequest(rawRoute, isoDay, fareOptions, candidate))
			if (result.kind === 'failure') throw new Error(`Sn\u00e4llt\u00e5get -> ${result.failure.code}`)
			for (const quote of result.quotes) {
				if (quote.total.currency !== 'SEK' || quote.booking.precision !== 'fare' ||
					quote.booking.href.trim().length === 0) continue
				const approximation = await options.rates.toApproximateEur(quote.total)
				if (!approximation) continue
				trips.push(tripFrom(
					rawRoute,
					candidate,
					approximation,
					quote.id,
					quote.fareName,
					quote.booking.href,
					quote.itinerary,
				))
			}
		}
		return trips
	},
	async scanDay (route, isoDay, fareOptions) {
		const scanner = createSnalltagetOperator({
			...options,
			resolveExactBooking: SCAN_BOOKING,
		})
		return (await scanner.day(route, isoDay, fareOptions)).map(trip => ({
			...trip,
			booking: undefined,
		}))
	},
	bookingLink (_route, _isoDay, _fareOptions, trip) {
		return trip?.providerId === SNALLTAGET_OPERATOR_ID && trip.booking
			? trip.booking
			: { href: '', precision: 'fare' }
	},
})
