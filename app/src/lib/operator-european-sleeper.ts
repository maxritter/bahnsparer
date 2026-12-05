import type { SellerStationIdentity } from './seller-match.js'
import type { SellerQuoteRequest } from './seller-quotes.js'
import { sellerExplicitInstant } from './seller-request.js'
import {
	createEuropeanSleeperSellerProvider, EUROPEAN_SLEEPER_SEARCH_ENDPOINT,
	type EuropeanSleeperExactBookingResolver,
} from './seller-european-sleeper.js'
import {
	europeanSleeperPairRunsOn, europeanSleeperPotentialPair,
	resolveEuropeanSleeperOperatorRequestStation, resolveEuropeanSleeperOperatorStation,
	type ResolvedEuropeanSleeperOperatorStation,
} from './operator-european-sleeper-stations.js'
import type { OperatorBlocker, OperatorProvider, OperatorRoute, OperatorTrip } from './operators.js'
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
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/

interface EuropeanSleeperRoute extends OperatorRoute {
	origin: Station
	destination: Station
	originIdentity: SellerStationIdentity
	destinationIdentity: SellerStationIdentity
	from: ResolvedEuropeanSleeperOperatorStation
	to: ResolvedEuropeanSleeperOperatorStation
}

interface EuropeanSleeperCandidate {
	routeId: string
	trainNumber: string
	departure: string
	arrival: string
	actualOriginId: string
	actualDestinationId: string
}

export interface EuropeanSleeperOperatorOptions {
	transport: Transport
	resolveExactBooking?: EuropeanSleeperExactBookingResolver | null
}

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const finiteNumber = (value: unknown): number | null =>
	typeof value === 'number' && Number.isFinite(value) ? value : null

const isRoute = (route: OperatorRoute): route is EuropeanSleeperRoute =>
	route.providerId === EUROPEAN_SLEEPER_OPERATOR_ID &&
	objectValue(route) !== null && objectValue(route)?.from !== undefined && objectValue(route)?.to !== undefined

const oneSupportedAdult = (options: FareOptions): boolean => {
	if (options.travellers.length !== 1) return false
	const traveller = options.travellers[0]
	return traveller?.type === 'ERWACHSENER' &&
		(traveller.age === undefined ||
			(Number.isInteger(traveller.age) && traveller.age >= 12 && traveller.age <= 99))
}

const blocker = (options: FareOptions): OperatorBlocker | null => {
	if (options.firstClass) return 'first-class'
	return oneSupportedAdult(options) && !options.bikeCarriage ? null : 'party'
}

const actualLocation = (
	trip: Record<string, unknown>,
	key: 'alternativeFromId' | 'alternativeToId',
	fallback: string,
): string => stringValue(objectValue(trip.detourInfo)?.[key]) ?? fallback

const candidatesFrom = (
	body: string,
	route: EuropeanSleeperRoute,
	isoDay: string,
): EuropeanSleeperCandidate[] => {
	let data: unknown
	try {
		data = JSON.parse(body) as unknown
	} catch {
		throw new Error('European Sleeper lieferte keine lesbare Verbindungsliste')
	}
	const root = objectValue(data)
	if (!root || !Array.isArray(root.routeSearchResults)) {
		throw new Error('European Sleeper lieferte keine vollst\u00e4ndige Verbindungsliste')
	}
	const candidates: EuropeanSleeperCandidate[] = []
	for (const groupValue of root.routeSearchResults) {
		const group = objectValue(groupValue)
		if (!group || !Array.isArray(group.searchResultOutward) ||
			!Array.isArray(group.searchResultReturn)) {
			throw new Error('European Sleeper lieferte eine unvollst\u00e4ndige Verbindungsliste')
		}
		for (const resultValue of group.searchResultOutward) {
			const result = objectValue(resultValue)
			if (!result) throw new Error('European Sleeper lieferte eine ung\u00fcltige Verbindung')
			if (result.trip === null) continue
			const trip = objectValue(result.trip)
			const routeId = stringValue(result.routeId)
			const departure = stringValue(result.departureDateTime)
			const trainNumber = trip && stringValue(trip.trainNumber)
			const travelDate = trip && stringValue(trip.travelDate)
			const arrival = trip && stringValue(trip.arrivalTime)
			const fromLocationId = trip && stringValue(trip.fromLocationId)
			const toLocationId = trip && stringValue(trip.toLocationId)
			if (!trip || !routeId || !departure || !LOCAL_DATE_TIME.test(departure) ||
				!trainNumber || !travelDate || !arrival || !LOCAL_DATE_TIME.test(arrival) ||
				!fromLocationId || !toLocationId || typeof trip.bookable !== 'boolean' ||
				!Array.isArray(trip.passengerTypes) || trip.passengerTypes.length !== 1 ||
				trip.passengerTypes[0] !== 72 || finiteNumber(trip.bicycleCount) !== 0) {
				throw new Error('European Sleeper lieferte eine unvollst\u00e4ndige Verbindung')
			}
			const actualOriginId = actualLocation(trip, 'alternativeFromId', fromLocationId)
			const actualDestinationId = actualLocation(trip, 'alternativeToId', toLocationId)
			if (trip.bookable !== true || travelDate !== isoDay ||
				fromLocationId !== route.from.searchId || toLocationId !== route.to.searchId ||
				!route.from.actualIds.includes(actualOriginId) ||
				!route.to.actualIds.includes(actualDestinationId)) continue
			const explicitDeparture = sellerExplicitInstant(departure)
			const explicitArrival = sellerExplicitInstant(arrival)
			if (!explicitDeparture || !explicitArrival ||
				Date.parse(explicitArrival) <= Date.parse(explicitDeparture)) {
				throw new Error('European Sleeper lieferte ung\u00fcltige Fahrzeiten')
			}
			candidates.push({
				routeId,
				trainNumber,
				departure: explicitDeparture,
				arrival: explicitArrival,
				actualOriginId,
				actualDestinationId,
			})
		}
	}
	return candidates
}

const searchRequest = async (
	transport: Transport,
	route: EuropeanSleeperRoute,
	isoDay: string,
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
		passengerTypes: [72],
		bicycleCount: 0,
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
	travellers: [{ ...options.travellers[0]!, bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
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

/** Create European Sleeper as an independently discoverable train operator. */
export const createEuropeanSleeperOperator = (
	options: EuropeanSleeperOperatorOptions,
): OperatorProvider => ({
	id: EUROPEAN_SLEEPER_OPERATOR_ID,
	name: 'European Sleeper',
	role: 'operator',
	surfaces: {
		dayList: options.resolveExactBooking !== null && options.resolveExactBooking !== undefined,
		calendar: true,
		background: true,
	},
	scanPolicy: { concurrency: 1, spacingMs: 500 },
	matchesLeg,
	serves (origin, destination) {
		const from = resolveEuropeanSleeperOperatorStation(origin)
		const to = resolveEuropeanSleeperOperatorStation(destination)
		if (!from || !to || !europeanSleeperPotentialPair(from.providerId, to.providerId)) return null
		return {
			providerId: EUROPEAN_SLEEPER_OPERATOR_ID,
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
			? 'European Sleeper kann hier nur einen vollst\u00e4ndigen Preis f\u00fcr einen Sitzplatz der 2. Klasse liefern.'
			: 'European Sleeper kann hier nur eine erwachsene Person ohne Fahrrad vollst\u00e4ndig bepreisen.'
	},
	async day (rawRoute, isoDay, fareOptions) {
		const resolveExactBooking = options.resolveExactBooking
		if (!resolveExactBooking) return []
		if (!isRoute(rawRoute) || blocker(fareOptions) !== null ||
			!europeanSleeperPairRunsOn(rawRoute.from.providerId, rawRoute.to.providerId, isoDay)) return []
		const search = await searchRequest(options.transport, rawRoute, isoDay)
		if (search.status !== 200) throw new Error(`European Sleeper -> HTTP ${search.status}`)
		const candidates = candidatesFrom(search.body, rawRoute, isoDay)
		if (candidates.length === 0) return []
		const replay: Transport = request => request.url === EUROPEAN_SLEEPER_SEARCH_ENDPOINT
			? Promise.resolve(search)
			: options.transport(request)
		const seller = createEuropeanSleeperSellerProvider({
			transport: replay,
			resolveStation: resolveEuropeanSleeperOperatorRequestStation,
			resolveExactBooking,
		})
		const trips: OperatorTrip[] = []
		for (const candidate of candidates) {
			const result = await seller.quotes(exactRequest(rawRoute, isoDay, fareOptions, candidate))
			if (result.kind === 'failure') {
				throw new Error(`European Sleeper -> ${result.failure.code}`)
			}
			for (const quote of result.quotes) {
				if (quote.total.currency !== 'EUR' || quote.booking.precision !== 'fare' ||
					quote.booking.href.trim().length === 0) continue
				trips.push({
					id: quote.id,
					providerId: EUROPEAN_SLEEPER_OPERATOR_ID,
					operator: 'European Sleeper',
					departure: candidate.departure,
					arrival: candidate.arrival,
					durationMs: Date.parse(candidate.arrival) - Date.parse(candidate.departure),
					price: quote.total.amount,
					changes: 0,
					departureStation: rawRoute.origin.name,
					arrivalStation: rawRoute.destination.name,
					departureStopId: candidate.actualOriginId,
					arrivalStopId: candidate.actualDestinationId,
					className: quote.fareName,
					itinerary: quote.itinerary,
					booking: { href: quote.booking.href, precision: 'fare' },
				})
			}
		}
		return trips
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
	bookingLink (_route, _isoDay, _fareOptions, trip) {
		return trip?.providerId === EUROPEAN_SLEEPER_OPERATOR_ID && trip.booking
			? trip.booking
			: { href: '', precision: 'fare' }
	},
})
