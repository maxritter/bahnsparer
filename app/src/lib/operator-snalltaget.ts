import type { EcbRateProvider, SellerEuroApproximation } from './seller-fx.js'
import type { SellerStationIdentity } from './seller-match.js'
import type { SellerFareQuote, SellerQuoteProvider, SellerQuoteRequest } from './seller-quotes.js'
import {
	createSnalltagetSellerProvider, SNALLTAGET_SEARCH_ENDPOINT, SNALLTAGET_TOKEN_ENDPOINT,
	type SnalltagetExactBookingResolver, type SnalltagetSearchRequest,
} from './seller-snalltaget.js'
import {
	MAX_SNALLTAGET_PASSENGERS, supportedSnalltagetAdultAge,
} from './seller-snalltaget-request.js'
import {
	accessTokenFrom, candidatesFrom, objectValue, SNALLTAGET_NAME,
	type SnalltagetCandidate,
} from './operator-snalltaget-parse.js'
import {
	resolveSnalltagetOperatorRequestStation, resolveSnalltagetOperatorStation,
	snalltagetPairRunsOn, snalltagetPotentialPair,
	type ResolvedSnalltagetOperatorStation,
} from './operator-snalltaget-stations.js'
import type {
	OperatorBlocker, OperatorBookingLink, OperatorProvider, OperatorRoute, OperatorTrip,
} from './operators.js'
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
interface SnalltagetRoute extends OperatorRoute {
	origin: Station
	destination: Station
	originIdentity: SellerStationIdentity
	destinationIdentity: SellerStationIdentity
	from: ResolvedSnalltagetOperatorStation
	to: ResolvedSnalltagetOperatorStation
}

export interface SnalltagetOperatorOptions {
	transport: Transport
	rates: EcbRateProvider
	resolveExactBooking?: SnalltagetExactBookingResolver | null
}

const isRoute = (route: OperatorRoute): route is SnalltagetRoute => {
	const value = objectValue(route)
	return route.providerId === SNALLTAGET_OPERATOR_ID &&
		value?.from !== undefined && value.to !== undefined
}

const supportedAdults = (options: FareOptions): boolean =>
	options.travellers.length >= 1 &&
	options.travellers.length <= MAX_SNALLTAGET_PASSENGERS &&
	options.travellers.every(traveller =>
		traveller.type === 'ERWACHSENER' && supportedSnalltagetAdultAge(traveller.age))

const blocker = (options: FareOptions): OperatorBlocker | null =>
	supportedAdults(options) && !options.bikeCarriage ? null : 'party'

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

const exactSearchRequest = (
	route: SnalltagetRoute,
	isoDay: string,
	passengerCount: number,
): SnalltagetSearchRequest => ({
	origin: route.from.searchValue,
	destination: route.to.searchValue,
	departure: isoDay,
	oppositedate: null,
	passengers: Array.from({ length: passengerCount }, () => ({ type: 'AD' as const })),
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

const quoteRequest = (
	route: SnalltagetRoute,
	isoDay: string,
	options: FareOptions,
	candidate: SnalltagetCandidate,
): SellerQuoteRequest => ({
	origin: route.originIdentity,
	destination: route.destinationIdentity,
	isoDay,
	travelClass: options.firstClass ? 'first' : 'second',
	travellers: options.travellers.map(traveller => ({
		...traveller,
		bahncard: null,
		deutschlandTicket: false,
	})),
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

type SnalltagetQuote = Pick<SellerFareQuote, 'id' | 'fareName' | 'itinerary'> & {
	booking: { href: string }
}

const tripFrom = (
	route: SnalltagetRoute,
	candidate: SnalltagetCandidate,
	approximation: SellerEuroApproximation,
	quote: SnalltagetQuote,
): OperatorTrip => ({
	id: quote.id,
	providerId: SNALLTAGET_OPERATOR_ID,
	operator: SNALLTAGET_NAME,
	departure: candidate.departure,
	arrival: candidate.arrival,
	durationMs: Date.parse(candidate.arrival) - Date.parse(candidate.departure),
	price: approximation.approximateEur,
	originalPrice: approximation.original,
	priceApproximation: {
		source: approximation.rate.source,
		observedOn: approximation.rate.observedOn,
		unitsPerEuro: approximation.rate.unitsPerEuro,
		cardOrIssuerFxFeesExcluded: approximation.cardOrIssuerFxFeesExcluded,
	},
	changes: 0,
	departureStation: route.origin.name,
	arrivalStation: route.destination.name,
	departureStopId: candidate.originUic,
	arrivalStopId: candidate.destinationUic,
	className: quote.fareName,
	itinerary: quote.itinerary,
	booking: { href: quote.booking.href, precision: 'fare' },
})

/** The day may be searched: a Sn\u00e4llt\u00e5get route, a priceable party and a running train. */
const searchable = (
	route: OperatorRoute,
	isoDay: string,
	fareOptions: FareOptions,
): route is SnalltagetRoute =>
	isRoute(route) && blocker(fareOptions) === null &&
	snalltagetPairRunsOn(route.from.providerId, route.to.providerId, isoDay)

interface SnalltagetSearch {
	token: TransportResponse
	search: TransportResponse
	candidates: SnalltagetCandidate[]
}

const searchDay = async (
	transport: Transport,
	route: SnalltagetRoute,
	isoDay: string,
	passengerCount: number,
): Promise<SnalltagetSearch> => {
	const token = await tokenRequest(transport)
	if (token.status !== 200) {
		throw new Error(`${SNALLTAGET_NAME} token -> HTTP ${token.status}`)
	}
	const accessToken = accessTokenFrom(token)
	const search = await searchRequest(
		transport, exactSearchRequest(route, isoDay, passengerCount), accessToken,
	)
	if (search.status !== 200) {
		throw new Error(`${SNALLTAGET_NAME} -> HTTP ${search.status}`)
	}
	return { token, search, candidates: candidatesFrom(search.body, route, isoDay) }
}

/** Answers the seller's token and search requests from the day search already made. */
const replayTransport = (transport: Transport, searched: SnalltagetSearch): Transport => request => {
	if (request.url === SNALLTAGET_TOKEN_ENDPOINT) {
		return Promise.resolve(searched.token)
	}
	if (request.url === SNALLTAGET_SEARCH_ENDPOINT) {
		return Promise.resolve(searched.search)
	}
	return transport(request)
}

interface SnalltagetDay {
	route: SnalltagetRoute
	isoDay: string
	fareOptions: FareOptions
	rates: EcbRateProvider
	seller: SellerQuoteProvider
}

const bookableSekQuote = (quote: SellerFareQuote): boolean =>
	quote.total.currency === 'SEK' && quote.booking.precision === 'fare' &&
	quote.booking.href.trim().length > 0

const candidateTrips = async (
	day: SnalltagetDay,
	candidate: SnalltagetCandidate,
): Promise<OperatorTrip[]> => {
	const result = await day.seller.quotes(quoteRequest(day.route, day.isoDay, day.fareOptions, candidate))
	if (result.kind === 'failure') {
		throw new Error(`${SNALLTAGET_NAME} -> ${result.failure.code}`)
	}
	const trips: OperatorTrip[] = []
	for (const quote of result.quotes.filter(bookableSekQuote)) {
		const approximation = await day.rates.toApproximateEur(quote.total)
		if (approximation) {
			trips.push(tripFrom(day.route, candidate, approximation, quote))
		}
	}
	return trips
}

const dayTrips = async (
	options: SnalltagetOperatorOptions,
	resolveExactBooking: SnalltagetExactBookingResolver,
	route: SnalltagetRoute,
	isoDay: string,
	fareOptions: FareOptions,
): Promise<OperatorTrip[]> => {
	const searched = await searchDay(options.transport, route, isoDay, fareOptions.travellers.length)
	if (searched.candidates.length === 0) {
		return []
	}
	const seller = createSnalltagetSellerProvider({
		transport: replayTransport(options.transport, searched),
		resolveStation: resolveSnalltagetOperatorRequestStation,
		resolveExactBooking,
	})
	const day: SnalltagetDay = { route, isoDay, fareOptions, rates: options.rates, seller }
	const trips: OperatorTrip[] = []
	for (const candidate of searched.candidates) {
		trips.push(...await candidateTrips(day, candidate))
	}
	return trips
}

const routeOf = (
	origin: Station,
	destination: Station,
	from: ResolvedSnalltagetOperatorStation,
	to: ResolvedSnalltagetOperatorStation,
): SnalltagetRoute => ({
	providerId: SNALLTAGET_OPERATOR_ID,
	origin,
	destination,
	originIdentity: from.identity,
	destinationIdentity: to.identity,
	from,
	to,
})

const servedRoute = (origin: Station, destination: Station): SnalltagetRoute | null => {
	const from = resolveSnalltagetOperatorStation(origin)
	const to = resolveSnalltagetOperatorStation(destination)
	return from && to && snalltagetPotentialPair(from.providerId, to.providerId)
		? routeOf(origin, destination, from, to)
		: null
}

/** Scan prices carry no one-use checkout. */
const withoutBooking = (trips: OperatorTrip[]): OperatorTrip[] =>
	trips.map(trip => ({ ...trip, booking: undefined }))

const preparedBooking = (trip: OperatorTrip | undefined): OperatorBookingLink =>
	trip?.providerId === SNALLTAGET_OPERATOR_ID && trip.booking
		? trip.booking
		: { href: '', precision: 'fare' }

/** Create Sn\u00e4llt\u00e5get as an independently discoverable train operator. */
export const createSnalltagetOperator = (options: SnalltagetOperatorOptions): OperatorProvider => ({
	id: SNALLTAGET_OPERATOR_ID,
	name: SNALLTAGET_NAME,
	role: 'operator',
	products: ['EC_IC', 'IR'],
	surfaces: { dayList: Boolean(options.resolveExactBooking), calendar: true, background: true },
	scanPolicy: { concurrency: 1, spacingMs: 1000 },
	matchesLeg,
	serves: servedRoute,
	blocks: blocker,
	blockReason () {
		return 'Sn\u00e4llt\u00e5get kann hier nur Erwachsene (26 bis 64 Jahre) ohne Fahrrad vollst\u00e4ndig bepreisen.'
	},
	async day (rawRoute, isoDay, fareOptions) {
		const resolveExactBooking = options.resolveExactBooking
		if (!resolveExactBooking || !searchable(rawRoute, isoDay, fareOptions)) {
			return []
		}
		return dayTrips(options, resolveExactBooking, rawRoute, isoDay, fareOptions)
	},
	async scanDay (route, isoDay, fareOptions) {
		const scanner = createSnalltagetOperator({ ...options, resolveExactBooking: SCAN_BOOKING })
		return withoutBooking(await scanner.day(route, isoDay, fareOptions))
	},
	bookingLink: (_route, _isoDay, _fareOptions, trip) => preparedBooking(trip),
})
