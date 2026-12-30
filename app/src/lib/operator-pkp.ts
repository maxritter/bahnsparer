import type { SellerStationIdentity } from './seller-match.js'
import type { EcbRateProvider } from './seller-fx.js'
import { createAutomatedSellerBookingLink } from './seller-checkout-link.js'
import {
	createPkpSellerProvider, PKP_SELLER_ID, type PkpExactBookingResolver, type PkpStationRecord,
} from './seller-pkp.js'
import type { SellerQuoteProvider } from './seller-quotes.js'
import {
	pkpOperatorRouteServed, resolvePkpOperatorRequestStation,
	resolvePkpOperatorReturnedStation,
} from './operator-pkp-stations.js'
import { candidatesFrom, objectValue } from './operator-pkp-candidates.js'
import { sellerOperatorRoute, type SellerOperatorStations } from './operator-pkp-mav-route.js'
import {
	bookableUntil, candidateResult, type PkpDayContext, type PkpOperatorRoute,
	type PkpOperatorTrip, type PkpQuoteSearch,
} from './operator-pkp-quotes.js'
import { createRequestPool, type RequestPool } from './throttle.js'
import type {
	OperatorBlocker, OperatorBookingLink, OperatorProvider, OperatorRoute, OperatorTrip,
} from './operators.js'
import type { FareOptions, Station, Transport, TransportResponse } from './types.js'

export const PKP_OPERATOR_ID = PKP_SELLER_ID
export { PKP_OPERATOR_MAX_CANDIDATES } from './operator-pkp-candidates.js'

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

export interface PkpOperatorOptions {
	transport: Transport
	rates: EcbRateProvider
	resolveExactBooking?: PkpExactBookingResolver | null
	now?: () => number
	requestPool?: RequestPool
}

export type PkpOperatorProvider = OperatorProvider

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
	const stations = objectValue(value?.from) !== null && objectValue(value?.to) !== null
	const identities = objectValue(value?.originIdentity) !== null &&
		objectValue(value?.destinationIdentity) !== null
	return route.providerId === PKP_OPERATOR_ID && stations && identities
}

const isPkpTrip = (trip: OperatorTrip | undefined): trip is PkpOperatorTrip => {
	const expiry = objectValue(trip)?.proposalExpiresAt
	return trip?.providerId === PKP_OPERATOR_ID && typeof expiry === 'number' && Number.isFinite(expiry)
}

const supportedAdultAge = (age: number | undefined): boolean =>
	age === undefined || (Number.isInteger(age) && age >= 27 && age <= 64)

const oneSupportedAdult = (options: FareOptions): boolean => {
	if (options.travellers.length !== 1) {
		return false
	}
	const traveller = options.travellers[0]
	return traveller?.type === 'ERWACHSENER' && supportedAdultAge(traveller.age)
}

const blocker = (options: FareOptions): OperatorBlocker | null => {
	if (options.firstClass) {
		return 'first-class'
	}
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

const ISO_DAY = /^(?:19|20)\d{2}-\d{2}-\d{2}$/

const pkpSeller = (
	context: PkpDayContext,
	search: TransportResponse,
	resolveExactBooking: PkpExactBookingResolver,
	expiryByQuoteId: Map<string, number>,
): SellerQuoteProvider => createPkpSellerProvider({
	transport: request => request.url === JOURNEYS_ENDPOINT
		? Promise.resolve(search)
		: context.transport(request),
	resolveRequestStation: resolvePkpOperatorRequestStation,
	resolveReturnedStation: resolvePkpOperatorReturnedStation,
	trustRequestedEndpoints: true,
	now: context.now,
	resolveExactBooking: async bookingContext => {
		if (!bookableUntil(context.now, bookingContext.proposalExpiresAt)) {
			return null
		}
		const booking = await resolveExactBooking(bookingContext)
		if (booking) {
			expiryByQuoteId.set(`${PKP_SELLER_ID}-${bookingContext.proposalId}`, bookingContext.proposalExpiresAt)
		}
		return booking
	},
})

const byDeparture = (left: OperatorTrip, right: OperatorTrip): number =>
	Date.parse(left.departure) - Date.parse(right.departure)

const dayTrips = async (
	context: PkpDayContext,
	resolveExactBooking: PkpExactBookingResolver,
	route: PkpOperatorRoute,
	isoDay: string,
	fareOptions: FareOptions,
): Promise<PkpOperatorTrip[]> => {
	const search = await discoveryRequest(context.transport, route, isoDay)
	if (search.status !== 200) {
		throw new Error(`PKP Intercity -> HTTP ${search.status}`)
	}
	const candidates = candidatesFrom(search.body, route, isoDay)
	if (candidates.length === 0) {
		return []
	}
	const expiryByQuoteId = new Map<string, number>()
	const quoteSearch: PkpQuoteSearch = {
		context,
		seller: pkpSeller(context, search, resolveExactBooking, expiryByQuoteId),
		expiryByQuoteId,
		route,
		isoDay,
		fareOptions,
	}
	const results = await Promise.all(candidates.map(candidate => candidateResult(quoteSearch, candidate)))
	if (results.every(result => result.failure !== null)) {
		throw new Error(`PKP Intercity -> ${results[0]?.failure ?? 'incomplete-response'}`)
	}
	return results.flatMap(result => result.trips).sort(byDeparture)
}

const searchableDay = (
	route: OperatorRoute,
	isoDay: string,
	fareOptions: FareOptions,
): route is PkpOperatorRoute =>
	isRoute(route) && blocker(fareOptions) === null && ISO_DAY.test(isoDay)

const PKP_STATIONS: SellerOperatorStations<PkpStationRecord> = {
	identity: stationIdentity,
	resolve: resolvePkpOperatorRequestStation,
	served: pkpOperatorRouteServed,
}

const pkpRoute = (origin: Station, destination: Station): PkpOperatorRoute | null =>
	sellerOperatorRoute(PKP_OPERATOR_ID, PKP_STATIONS, origin, destination)

const blockReason = (_options: FareOptions, reason: OperatorBlocker): string =>
	reason === 'first-class'
		? 'PKP Intercity kann hier nur einen vollst\u00e4ndigen Preis f\u00fcr die 2. Klasse liefern.'
		: 'PKP Intercity kann hier nur eine erwachsene Person ohne Fahrrad vollst\u00e4ndig bepreisen.'

const tripBooking = (now: () => number, trip: OperatorTrip | undefined): OperatorBookingLink =>
	isPkpTrip(trip) && trip.booking && bookableUntil(now, trip.proposalExpiresAt)
		? trip.booking
		: { href: '', precision: 'fare' }

/** Create PKP Intercity as an opened-day-only independent journey seller. */
export const createPkpOperator = (options: PkpOperatorOptions): PkpOperatorProvider => {
	const now = options.now ?? Date.now
	const requestPool = options.requestPool ?? createRequestPool({
		concurrency: 2,
		spacingMs: 450,
		maxSpacingMs: 8000,
		retries: 0,
		burst: 12,
		refillPerMinute: 10,
	})
	const context: PkpDayContext = {
		transport: request => requestPool.run(() => options.transport(request)),
		rates: options.rates,
		now,
	}

	return {
		id: PKP_OPERATOR_ID,
		name: 'PKP Intercity',
		role: 'journey-seller',
		products: ['EC_IC', 'IR'],
		surfaces: {
			dayList: options.resolveExactBooking !== null && options.resolveExactBooking !== undefined,
			calendar: true,
			background: true,
		},
		scanPolicy: { concurrency: 1, spacingMs: 1000 },
		serves: pkpRoute,
		blocks: blocker,
		blockReason,
		async day (rawRoute, isoDay, fareOptions) {
			const resolveExactBooking = options.resolveExactBooking
			if (!resolveExactBooking || !searchableDay(rawRoute, isoDay, fareOptions)) {
				return []
			}
			return dayTrips(context, resolveExactBooking, rawRoute, isoDay, fareOptions)
		},
		async scanDay (route, isoDay, fareOptions) {
			const scanner = createPkpOperator({ ...options, resolveExactBooking: SCAN_BOOKING })
			return (await scanner.day(route, isoDay, fareOptions)).map(trip => ({
				...trip,
				booking: undefined,
			}))
		},
		bookingLink (_route, _isoDay, _fareOptions, trip) {
			return tripBooking(now, trip)
		},
	}
}
