import type { SellerStationIdentity } from './seller-match.js'
import type { SellerFareQuote, SellerQuoteProvider, SellerQuoteRequest } from './seller-quotes.js'
import {
	candidatesFrom, objectValue, type EuropeanSleeperCandidate,
} from './operator-european-sleeper-candidates.js'
import {
	createEuropeanSleeperSellerProvider, EUROPEAN_SLEEPER_SEARCH_ENDPOINT,
	type EuropeanSleeperExactBookingResolver,
} from './seller-european-sleeper.js'
import {
	europeanSleeperPassengerTypes, type EuropeanSleeperPassengerType,
} from './seller-european-sleeper-shared.js'
import {
	europeanSleeperPairRunsOn, europeanSleeperPotentialPair,
	resolveEuropeanSleeperOperatorRequestStation, resolveEuropeanSleeperOperatorStation,
	type ResolvedEuropeanSleeperOperatorStation,
} from './operator-european-sleeper-stations.js'
import type {
	OperatorBlocker, OperatorBookingLink, OperatorProvider, OperatorRoute, OperatorTrip,
} from './operators.js'
import type { FareOptions, Leg, Station, Transport, TransportResponse } from './types.js'

export const EUROPEAN_SLEEPER_OPERATOR_ID = 'european-sleeper'

const SCAN_BOOKING: EuropeanSleeperExactBookingResolver = async () => ({
	href: 'bahnsparer-scan://european-sleeper',
	precision: 'fare',
	automation: 'same-origin-webview',
})

const BOOKING_ORIGIN = 'https://booking.europeansleeper.eu'
const BROWSER_USER_AGENT =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
	'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

interface EuropeanSleeperRoute extends OperatorRoute {
	origin: Station
	destination: Station
	originIdentity: SellerStationIdentity
	destinationIdentity: SellerStationIdentity
	from: ResolvedEuropeanSleeperOperatorStation
	to: ResolvedEuropeanSleeperOperatorStation
}

export interface EuropeanSleeperOperatorOptions {
	transport: Transport
	resolveExactBooking?: EuropeanSleeperExactBookingResolver | null
}

const isRoute = (route: OperatorRoute): route is EuropeanSleeperRoute => {
	const record = objectValue(route)
	return route.providerId === EUROPEAN_SLEEPER_OPERATOR_ID &&
		record?.from !== undefined && record?.to !== undefined
}

const mappedPassengers = (options: FareOptions): EuropeanSleeperPassengerType[] | null =>
	europeanSleeperPassengerTypes(options.travellers, false)

const blocker = (options: FareOptions): OperatorBlocker | null => {
	if (options.firstClass) {
		return 'first-class'
	}
	return mappedPassengers(options) ? null : 'party'
}

const searchRequest = async (
	transport: Transport,
	route: EuropeanSleeperRoute,
	isoDay: string,
	passengerTypes: readonly EuropeanSleeperPassengerType[],
	bicycleCount: 0 | 1,
): Promise<TransportResponse> => transport({
	url: EUROPEAN_SLEEPER_SEARCH_ENDPOINT,
	method: 'POST',
	headers: {
		Accept: 'application/json',
		'Accept-Language': 'en-GB,en;q=0.9',
		'Content-Type': 'application/json',
		Origin: BOOKING_ORIGIN,
		Referer: `${BOOKING_ORIGIN}/`,
		'User-Agent': BROWSER_USER_AGENT,
	},
	body: JSON.stringify({
		fromLocationId: route.from.searchId,
		toLocationId: route.to.searchId,
		departureDate: isoDay,
		passengerTypes,
		bicycleCount,
		petsCount: 0,
	}),
})

const exactRequest = (
	route: EuropeanSleeperRoute,
	isoDay: string,
	options: FareOptions,
	candidate: EuropeanSleeperCandidate,
): SellerQuoteRequest => ({
	origin: route.originIdentity,
	destination: route.destinationIdentity,
	isoDay,
	travelClass: 'second',
	travellers: options.travellers.map(traveller => ({
		...traveller,
		bahncard: null,
		deutschlandTicket: false,
	})),
	bikeCarriage: options.bikeCarriage,
	itinerary: { legs: [{
		mode: 'rail',
		origin: route.originIdentity,
		destination: route.destinationIdentity,
		departure: candidate.departure,
		arrival: candidate.arrival,
		trainCategory: 'ES',
		trainNumber: candidate.trainNumber,
	}] },
})

const matchesLeg = (leg: Leg): boolean =>
	['ES', 'DRF'].includes(leg.category?.trim().toUpperCase() ?? '') ||
	/european sleeper/i.test(leg.operator ?? '')

const hasFareBooking = (quote: SellerFareQuote): boolean =>
	quote.total.currency === 'EUR' &&
	quote.booking.precision === 'fare' &&
	quote.booking.href.trim().length > 0

const tripFromQuote = (
	route: EuropeanSleeperRoute,
	candidate: EuropeanSleeperCandidate,
	quote: SellerFareQuote,
): OperatorTrip => ({
	id: quote.id,
	providerId: EUROPEAN_SLEEPER_OPERATOR_ID,
	operator: 'European Sleeper',
	departure: candidate.departure,
	arrival: candidate.arrival,
	durationMs: Date.parse(candidate.arrival) - Date.parse(candidate.departure),
	price: quote.total.amount,
	changes: 0,
	departureStation: route.origin.name,
	arrivalStation: route.destination.name,
	departureStopId: candidate.actualOriginId,
	arrivalStopId: candidate.actualDestinationId,
	className: quote.fareName,
	itinerary: quote.itinerary,
	booking: { href: quote.booking.href, precision: 'fare' },
})

const searchableDay = (route: OperatorRoute, isoDay: string, fareOptions: FareOptions): route is EuropeanSleeperRoute =>
	isRoute(route) && blocker(fareOptions) === null &&
	europeanSleeperPairRunsOn(route.from.providerId, route.to.providerId, isoDay)

const searchCandidates = async (
	transport: Transport,
	route: EuropeanSleeperRoute,
	isoDay: string,
	passengerTypes: readonly EuropeanSleeperPassengerType[],
	bicycleCount: 0 | 1,
): Promise<{ search: TransportResponse, candidates: EuropeanSleeperCandidate[] }> => {
	const search = await searchRequest(transport, route, isoDay, passengerTypes, bicycleCount)
	if (search.status !== 200) {
		throw new Error(`European Sleeper -> HTTP ${search.status}`)
	}
	return {
		search,
		candidates: candidatesFrom(search.body, route, isoDay, { passengerTypes, bicycleCount }),
	}
}

const candidateTrips = async (
	seller: SellerQuoteProvider,
	route: EuropeanSleeperRoute,
	isoDay: string,
	fareOptions: FareOptions,
	candidate: EuropeanSleeperCandidate,
): Promise<OperatorTrip[]> => {
	const result = await seller.quotes(exactRequest(route, isoDay, fareOptions, candidate))
	if (result.kind === 'failure') {
		throw new Error(`European Sleeper -> ${result.failure.code}`)
	}
	return result.quotes
		.filter(hasFareBooking)
		.map(quote => tripFromQuote(route, candidate, quote))
}

const quotedTrips = async (
	transport: Transport,
	resolveExactBooking: EuropeanSleeperExactBookingResolver,
	route: EuropeanSleeperRoute,
	isoDay: string,
	fareOptions: FareOptions,
): Promise<OperatorTrip[]> => {
	const passengerTypes = mappedPassengers(fareOptions)
	if (!passengerTypes) {
		return []
	}
	const bicycleCount: 0 | 1 = fareOptions.bikeCarriage ? 1 : 0
	const { search, candidates } = await searchCandidates(
		transport, route, isoDay, passengerTypes, bicycleCount,
	)
	if (candidates.length === 0) {
		return []
	}
	const replay: Transport = request => request.url === EUROPEAN_SLEEPER_SEARCH_ENDPOINT
		? Promise.resolve(search)
		: transport(request)
	const seller = createEuropeanSleeperSellerProvider({
		transport: replay,
		resolveStation: resolveEuropeanSleeperOperatorRequestStation,
		resolveExactBooking,
	})
	const trips: OperatorTrip[] = []
	for (const candidate of candidates) {
		trips.push(...await candidateTrips(seller, route, isoDay, fareOptions, candidate))
	}
	return trips
}

const routeBetween = (origin: Station, destination: Station): EuropeanSleeperRoute | null => {
	const from = resolveEuropeanSleeperOperatorStation(origin)
	const to = resolveEuropeanSleeperOperatorStation(destination)
	if (!from || !to || !europeanSleeperPotentialPair(from.providerId, to.providerId)) {
		return null
	}
	return {
		providerId: EUROPEAN_SLEEPER_OPERATOR_ID,
		origin,
		destination,
		originIdentity: from.identity,
		destinationIdentity: to.identity,
		from,
		to,
	}
}

const blockReason = (options: FareOptions, reason: OperatorBlocker): string => {
	if (reason === 'first-class') {
		return 'European Sleeper bietet hier keinen vollst\u00e4ndigen 1.-Klasse-Vergleich.'
	}
	if (options.travellers.some(traveller => traveller.type === 'KIND' && traveller.age === undefined)) {
		return 'F\u00fcr Kinder fehlt eine genaue Altersangabe (European Sleeper: 4 bis 11 Jahre).'
	}
	return 'Diese Reisegruppe kann bei European Sleeper nicht vollst\u00e4ndig bepreist werden.'
}

const bookingLink = (
	_route: OperatorRoute,
	_isoDay: string,
	_fareOptions: FareOptions,
	trip?: OperatorTrip,
): OperatorBookingLink =>
	trip?.providerId === EUROPEAN_SLEEPER_OPERATOR_ID && trip.booking
		? trip.booking
		: { href: '', precision: 'fare' }

/** Create European Sleeper as an independently discoverable train operator. */
export const createEuropeanSleeperOperator = (
	options: EuropeanSleeperOperatorOptions,
): OperatorProvider => ({
	id: EUROPEAN_SLEEPER_OPERATOR_ID,
	name: 'European Sleeper',
	role: 'operator',
	products: ['EC_IC', 'IR'],
	surfaces: {
		dayList: options.resolveExactBooking !== null && options.resolveExactBooking !== undefined,
		calendar: true,
		background: true,
	},
	scanPolicy: { concurrency: 1, spacingMs: 500 },
	matchesLeg,
	serves: routeBetween,
	blocks: blocker,
	blockReason,
	async day (rawRoute, isoDay, fareOptions) {
		const resolveExactBooking = options.resolveExactBooking
		if (!resolveExactBooking || !searchableDay(rawRoute, isoDay, fareOptions)) {
			return []
		}
		return quotedTrips(options.transport, resolveExactBooking, rawRoute, isoDay, fareOptions)
	},
	async scanDay (route, isoDay, fareOptions) {
		const scanner = createEuropeanSleeperOperator({
			...options,
			resolveExactBooking: SCAN_BOOKING,
		})
		return (await scanner.day(route, isoDay, fareOptions)).map(trip => ({
			...trip,
			booking: undefined,
		}))
	},
	bookingLink,
})
