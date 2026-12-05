import { sellerStationsMatch, type SellerItinerary, type SellerStationIdentity } from './seller-match.js'
import type { EcbRateProvider } from './seller-fx.js'
import { createAutomatedSellerBookingLink } from './seller-checkout-link.js'
import {
	createPkpSellerProvider, PKP_SELLER_ID, type PkpExactBookingResolver, type PkpStationRecord,
} from './seller-pkp.js'
import {
	isCompleteSellerFareQuote, sellerQuoteMatchesRequest, type SellerQuoteRequest,
} from './seller-quotes.js'
import { sellerExplicitInstant } from './seller-request.js'
import {
	pkpOperatorRouteServed, resolvePkpOperatorRequestStation,
	resolvePkpOperatorReturnedStation,
} from './operator-pkp-stations.js'
import { createRequestPool, type RequestPool } from './throttle.js'
import type { OperatorBlocker, OperatorProvider, OperatorRoute, OperatorTrip } from './operators.js'
import type { FareOptions, Station, Transport, TransportResponse } from './types.js'

export const PKP_OPERATOR_ID = PKP_SELLER_ID
export const PKP_OPERATOR_MAX_CANDIDATES = 8

const SCAN_HANDOFF_TOKEN = '0'.repeat(64)
const SCAN_BOOKING: PkpExactBookingResolver = async context => {
	const link = createAutomatedSellerBookingLink(
		PKP_SELLER_ID,
		context.request,
		context.proposalId,
		context.fareName,
		SCAN_HANDOFF_TOKEN,
	)
	return link ? { ...link, precision: 'fare', automation: 'same-origin-webview' } : null
}

const API_BASE = 'https://api-gateway.intercity.pl/server/public/endpoint/'
const JOURNEYS_ENDPOINT = `${API_BASE}Pociagi`
const BOOKING_ENDPOINT = 'https://ebilet.intercity.pl/polaczenia-miedzynarodowe'
const CLIENT_VERSION = '1.6.4_desktop'
const DEVICE_NUMBER = 956
const BOOKING_EXPIRY_SAFETY_MS = 30_000
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/

interface PkpOperatorRoute extends OperatorRoute {
	origin: Station
	destination: Station
	originIdentity: SellerStationIdentity
	destinationIdentity: SellerStationIdentity
	from: PkpStationRecord
	to: PkpStationRecord
}

interface PkpCandidate {
	id: string
	itinerary: SellerItinerary
	departure: string
	arrival: string
}

interface PkpOperatorTrip extends OperatorTrip {
	proposalExpiresAt: number
}

export interface PkpOperatorOptions {
	transport: Transport
	rates: EcbRateProvider
	resolveExactBooking?: PkpExactBookingResolver | null
	now?: () => number
	requestPool?: RequestPool
}

export type PkpOperatorProvider = OperatorProvider

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const integer = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

const stringArray = (value: unknown): readonly string[] | null =>
	Array.isArray(value) && value.every(item => typeof item === 'string')
		? value as string[]
		: null

const stationIdentity = (station: Station): SellerStationIdentity => {
	const extId = (station.extId || station.id).replace(/@p=.*$/, '').trim()
	const base: SellerStationIdentity = {
		identifiers: [
			`eva:${extId}`,
			`db:${extId}`,
		],
		displayName: station.name,
	}
	const resolved = resolvePkpOperatorRequestStation(base)
	return resolved ? {
		...base,
		identifiers: [...base.identifiers, `${PKP_SELLER_ID}:${resolved.uicCode}`],
	} : base
}

const isRoute = (route: OperatorRoute): route is PkpOperatorRoute => {
	const value = objectValue(route)
	return route.providerId === PKP_OPERATOR_ID && objectValue(value?.from) !== null &&
		objectValue(value?.to) !== null && objectValue(value?.originIdentity) !== null &&
		objectValue(value?.destinationIdentity) !== null
}

const isPkpTrip = (trip: OperatorTrip | undefined): trip is PkpOperatorTrip => {
	const expiry = objectValue(trip)?.proposalExpiresAt
	return trip?.providerId === PKP_OPERATOR_ID && typeof expiry === 'number' && Number.isFinite(expiry)
}

const oneSupportedAdult = (options: FareOptions): boolean => {
	if (options.travellers.length !== 1) return false
	const traveller = options.travellers[0]
	return traveller?.type === 'ERWACHSENER' &&
		(traveller.age === undefined ||
			(Number.isInteger(traveller.age) && traveller.age >= 27 && traveller.age <= 64))
}

const blocker = (options: FareOptions): OperatorBlocker | null => {
	if (options.firstClass) return 'first-class'
	return oneSupportedAdult(options) && !options.bikeCarriage ? null : 'party'
}

const routeDayLink = (route: PkpOperatorRoute, isoDay: string): string =>
	`${BOOKING_ENDPOINT}?dwyj=${encodeURIComponent(isoDay)}` +
	`&swyj=${route.from.uicCode}&sprzy=${route.to.uicCode}` +
	'&time=00%3A00&przy=0&sprzez=&ticket100=1010&ticket50=&polbez=0'

const discoveryBody = (route: PkpOperatorRoute, isoDay: string): Record<string, unknown> => ({
	metoda: 'wyszukajPolaczenia',
	wersja: CLIENT_VERSION,
	url: routeDayLink(route, isoDay),
	dataWyjazdu: `${isoDay} 00:00:00`,
	dataPrzyjazdu: `${isoDay} 23:59:59`,
	stacjaWyjazdu: route.from.uicCode,
	stacjaPrzyjazdu: route.to.uicCode,
	czasNaPrzesiadkeMin: 5,
	stacjePrzez: [],
	polaczeniaBezposrednie: 0,
	polaczeniaNajszybsze: 0,
	liczbaPolaczen: 0,
	kategoriePociagow: [],
	kodyPrzewoznikow: [],
	rodzajeMiejsc: [],
	typyMiejsc: [],
	czasNaPrzesiadkeMax: 1440,
	liczbaPrzesiadekMax: 2,
	atrybutyHandlowe: [],
	braille: 0,
	urzadzenieNr: DEVICE_NUMBER,
})

const discoveryRequest = async (
	transport: Transport,
	route: PkpOperatorRoute,
	isoDay: string,
): Promise<TransportResponse> => transport({
	url: JOURNEYS_ENDPOINT,
	method: 'POST',
	headers: {
		Accept: 'application/json, text/plain, */*',
		'Content-Type': 'application/json',
	},
	body: JSON.stringify(discoveryBody(route, isoDay)),
})

const explicitLocalInstant = (value: unknown): string | null => {
	const local = stringValue(value)
	return local && LOCAL_DATE_TIME.test(local)
		? sellerExplicitInstant(local.replace(' ', 'T'))
		: null
}

const candidateFrom = (
	value: unknown,
	route: PkpOperatorRoute,
	isoDay: string,
): PkpCandidate | null => {
	const raw = objectValue(value)
	if (!raw || raw.dostepneWPrzedsprzedazy !== true || !Array.isArray(raw.pociagi) ||
		raw.pociagi.length === 0 || raw.pociagi.length > 3 || integer(raw.idPolaczenia) === null) return null
	const legs: SellerItinerary['legs'][number][] = []
	const signature: string[] = []
	for (const legValue of raw.pociagi) {
		const leg = objectValue(legValue)
		const originCode = integer(leg?.stacjaWyjazdu)
		const destinationCode = integer(leg?.stacjaPrzyjazdu)
		const trainNumber = integer(leg?.nrPociagu)
		const trainCategory = stringValue(leg?.kategoriaPociagu)
		const departure = explicitLocalInstant(leg?.dataWyjazdu)
		const arrival = explicitLocalInstant(leg?.dataPrzyjazdu)
		const remarks = stringArray(leg?.uwagi)
		if (originCode === null || destinationCode === null || trainNumber === null ||
			!trainCategory || !departure || !arrival || !remarks ||
			Date.parse(arrival) <= Date.parse(departure)) return null
		const origin = resolvePkpOperatorReturnedStation(originCode)
		const destination = resolvePkpOperatorReturnedStation(destinationCode)
		if (!origin || !destination) return null
		const previous = legs.at(-1)
		if (previous?.destination && !sellerStationsMatch(previous.destination, origin)) return null
		legs.push({
			mode: 'rail', origin, destination, departure, arrival,
			trainCategory, trainNumber: String(trainNumber),
		})
		signature.push(`${trainNumber}:${originCode}:${destinationCode}:${departure}`)
	}
	// The two ends are the stations this request named, so PKP's answer is for
	// them; only the stops in between are read back from its own numbering,
	// which is PKP-internal for Polish stations (Warszawa Centralna comes back
	// as 242). Requiring those to be DB stations is what limited this provider
	// to four stations.
	const firstLeg = legs[0]
	const lastLeg = legs.at(-1)
	if (firstLeg) firstLeg.origin = route.originIdentity
	if (lastLeg) lastLeg.destination = route.destinationIdentity
	const first = legs[0]
	const last = legs.at(-1)
	if (!first?.origin || !last?.destination || !first.departure || !last.arrival ||
		first.departure.slice(0, 10) !== isoDay ||
		explicitLocalInstant(raw.dataWyjazdu) !== first.departure ||
		explicitLocalInstant(raw.dataPrzyjazdu) !== last.arrival) return null
	return {
		id: `${integer(raw.idPolaczenia)}:${signature.join('|')}`,
		itinerary: { legs },
		departure: first.departure,
		arrival: last.arrival,
	}
}

const candidatesFrom = (
	body: string,
	route: PkpOperatorRoute,
	isoDay: string,
): PkpCandidate[] => {
	let data: unknown
	try {
		data = JSON.parse(body) as unknown
	} catch {
		throw new Error('PKP Intercity lieferte keine lesbare Verbindungsliste')
	}
	const root = objectValue(data)
	if (!root || !Array.isArray(root.polaczenia) || !Array.isArray(root.bledy)) {
		throw new Error('PKP Intercity lieferte keine vollst\u00e4ndige Verbindungsliste')
	}
	if (root.bledy.length > 0) throw new Error('PKP Intercity lieferte einen Fahrplanfehler')
	const candidates = root.polaczenia
		.map(value => candidateFrom(value, route, isoDay))
		.filter((value): value is PkpCandidate => value !== null)
		.sort((left, right) => Date.parse(left.departure) - Date.parse(right.departure))
	const unique = new Map(candidates.map(candidate => [candidate.id, candidate]))
	return [...unique.values()].slice(0, PKP_OPERATOR_MAX_CANDIDATES)
}

const quoteRequest = (
	route: PkpOperatorRoute,
	isoDay: string,
	options: FareOptions,
	candidate: PkpCandidate,
): SellerQuoteRequest => ({
	origin: route.originIdentity,
	destination: route.destinationIdentity,
	isoDay,
	travelClass: 'second',
	travellers: [{ ...options.travellers[0]!, bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: candidate.itinerary,
})

/** Create PKP Intercity as an opened-day-only independent journey seller. */
export const createPkpOperator = (options: PkpOperatorOptions): PkpOperatorProvider => {
	const now = options.now ?? Date.now
	const requestPool = options.requestPool ?? createRequestPool({
		concurrency: 2,
		spacingMs: 450,
		maxSpacingMs: 8_000,
		retries: 0,
		burst: 12,
		refillPerMinute: 10,
	})
	const transport: Transport = request => requestPool.run(() => options.transport(request))

	return {
		id: PKP_OPERATOR_ID,
		name: 'PKP Intercity',
		role: 'journey-seller',
		surfaces: {
			dayList: options.resolveExactBooking !== null && options.resolveExactBooking !== undefined,
			calendar: true,
			background: true,
		},
		scanPolicy: { concurrency: 1, spacingMs: 1_000 },
		serves (origin, destination) {
			const originIdentity = stationIdentity(origin)
			const destinationIdentity = stationIdentity(destination)
			const from = resolvePkpOperatorRequestStation(originIdentity)
			const to = resolvePkpOperatorRequestStation(destinationIdentity)
			if (!from || !to || !pkpOperatorRouteServed(from, to)) return null
			return {
				providerId: PKP_OPERATOR_ID,
				origin,
				destination,
				originIdentity,
				destinationIdentity,
				from,
				to,
			}
		},
		blocks: blocker,
		blockReason (_options, reason) {
			return reason === 'first-class'
				? 'PKP Intercity kann hier nur einen vollst\u00e4ndigen Preis f\u00fcr die 2. Klasse liefern.'
				: 'PKP Intercity kann hier nur eine erwachsene Person ohne Fahrrad vollst\u00e4ndig bepreisen.'
		},
		async day (rawRoute, isoDay, fareOptions) {
			const resolveExactBooking = options.resolveExactBooking
			if (!resolveExactBooking) return []
			if (!isRoute(rawRoute) || blocker(fareOptions) !== null ||
				!/^(?:19|20)\d{2}-\d{2}-\d{2}$/.test(isoDay)) return []
			const search = await discoveryRequest(transport, rawRoute, isoDay)
			if (search.status !== 200) throw new Error(`PKP Intercity -> HTTP ${search.status}`)
			const candidates = candidatesFrom(search.body, rawRoute, isoDay)
			if (candidates.length === 0) return []
			const expiryByQuoteId = new Map<string, number>()
			const seller = createPkpSellerProvider({
				transport: request => request.url === JOURNEYS_ENDPOINT
					? Promise.resolve(search)
					: transport(request),
				resolveRequestStation: resolvePkpOperatorRequestStation,
				resolveReturnedStation: resolvePkpOperatorReturnedStation,
				trustRequestedEndpoints: true,
				now,
				resolveExactBooking: async context => {
					if (context.proposalExpiresAt <= now() + BOOKING_EXPIRY_SAFETY_MS) return null
					const booking = await resolveExactBooking(context)
					if (booking) expiryByQuoteId.set(`${PKP_SELLER_ID}-${context.proposalId}`, context.proposalExpiresAt)
					return booking
				},
			})
			const results = await Promise.all(candidates.map(async candidate => {
				const request = quoteRequest(rawRoute, isoDay, fareOptions, candidate)
				const result = await seller.quotes(request)
				if (result.kind === 'failure') return {
					failure: result.failure.code,
					trips: [] as PkpOperatorTrip[],
				}
				const trips: PkpOperatorTrip[] = []
				for (const quote of result.quotes) {
					const expiry = expiryByQuoteId.get(quote.id)
					if (quote.total.currency !== 'PLN' || quote.booking.precision !== 'fare' ||
						!isCompleteSellerFareQuote(quote) || !sellerQuoteMatchesRequest(quote, request) ||
						!expiry || expiry <= now() + BOOKING_EXPIRY_SAFETY_MS) continue
					const approximation = await options.rates.toApproximateEur(quote.total)
					if (!approximation || expiry <= now() + BOOKING_EXPIRY_SAFETY_MS) continue
					trips.push({
						id: quote.id,
						providerId: PKP_OPERATOR_ID,
						operator: 'PKP Intercity',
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
						changes: candidate.itinerary.legs.length - 1,
						departureStation: rawRoute.origin.name,
						arrivalStation: rawRoute.destination.name,
						departureStopId: String(rawRoute.from.uicCode),
						arrivalStopId: String(rawRoute.to.uicCode),
						className: quote.fareName,
						booking: { href: quote.booking.href, precision: 'fare' },
						itinerary: candidate.itinerary,
						proposalExpiresAt: expiry,
					})
				}
				return { failure: null, trips }
			}))
			if (results.every(result => result.failure !== null)) {
				throw new Error(`PKP Intercity -> ${results[0]?.failure ?? 'incomplete-response'}`)
			}
			return results.flatMap(result => result.trips)
				.sort((left, right) => Date.parse(left.departure) - Date.parse(right.departure))
		},
		async scanDay (route, isoDay, fareOptions) {
			const scanner = createPkpOperator({ ...options, resolveExactBooking: SCAN_BOOKING })
			return (await scanner.day(route, isoDay, fareOptions)).map(trip => ({
				...trip,
				booking: undefined,
			}))
		},
		bookingLink (_route, _isoDay, _fareOptions, trip) {
			return isPkpTrip(trip) && trip.booking &&
				trip.proposalExpiresAt > now() + BOOKING_EXPIRY_SAFETY_MS
				? trip.booking
				: { href: '', precision: 'fare' }
		},
	}
}
