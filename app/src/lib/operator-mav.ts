import type { SellerStationIdentity } from './seller-match.js'
import { createAutomatedSellerBookingLink } from './seller-checkout-link.js'
import {
	createMavSellerProvider, MAV_OFFER_ENDPOINT, MAV_SELLER_ID,
	type MavExactBookingResolver, type MavStationRecord,
} from './seller-mav.js'
import {
	mavOperatorRouteServed, resolveMavOperatorStation,
} from './operator-mav-stations.js'
import { dbStationIdentity } from './provider-network.js'
import { searchRequest } from './operator-mav-request.js'
import { candidatesFrom } from './operator-mav-candidates.js'
import { objectValue } from './operator-mav-segments.js'
import { pricedTrips, type MavOperatorRoute } from './operator-mav-quotes.js'
import { sellerOperatorRoute, type SellerOperatorStations } from './operator-pkp-mav-route.js'
import type {
	OperatorBlocker, OperatorBookingLink, OperatorProvider, OperatorRoute, OperatorTrip,
} from './operators.js'
import type { FareOptions, Station, Transport } from './types.js'

export const MAV_OPERATOR_ID = MAV_SELLER_ID

const SCAN_HANDOFF_TOKEN = '0'.repeat(64)
const SCAN_BOOKING: MavExactBookingResolver = async context => {
	const link = createAutomatedSellerBookingLink(
		MAV_SELLER_ID,
		context.request,
		context.fareId,
		'scan-only',
		SCAN_HANDOFF_TOKEN,
	)
	return link ? { ...link, precision: 'fare', automation: 'same-origin-webview' } : null
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** Dependencies for M\u00c1V's independently discoverable journeys. */
export interface MavOperatorOptions {
	transport: Transport
	resolveExactBooking?: MavExactBookingResolver | null
	randomUuid?: () => string
}

const stationIdentity = (station: Station): SellerStationIdentity => {
	const base = dbStationIdentity(station)
	const resolved = resolveMavOperatorStation(base)
	return resolved ? {
		...base,
		identifiers: [...base.identifiers, `${MAV_SELLER_ID}:${resolved.code}`],
	} : base
}

const isRoute = (route: OperatorRoute): route is MavOperatorRoute => {
	const record = objectValue(route)
	return route.providerId === MAV_OPERATOR_ID && record?.from !== undefined && record?.to !== undefined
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

const defaultRandomUuid = (): string => {
	try {
		return globalThis.crypto.randomUUID()
	} catch {
		return ''
	}
}

const SESSION_FAILURE = 'M\u00c1V konnte keine sichere Buchungssitzung vorbereiten'

const sessionIdFor = (options: MavOperatorOptions): string => {
	let sessionId: string
	try {
		sessionId = (options.randomUuid ?? defaultRandomUuid)()
	} catch {
		throw new Error(SESSION_FAILURE)
	}
	if (!UUID_V4.test(sessionId)) {
		throw new Error(SESSION_FAILURE)
	}
	return sessionId
}

const dayTrips = async (
	options: MavOperatorOptions,
	resolveExactBooking: MavExactBookingResolver,
	route: MavOperatorRoute,
	isoDay: string,
	fareOptions: FareOptions,
): Promise<OperatorTrip[]> => {
	const sessionId = sessionIdFor(options)
	const search = await searchRequest(options.transport, route, isoDay, sessionId)
	if (search.status !== 200) {
		throw new Error(`M\u00c1V -> HTTP ${search.status}`)
	}
	const candidates = candidatesFrom(search.body, route, isoDay, fareOptions)
	if (candidates.length === 0) {
		return []
	}
	const replay: Transport = request => request.url === MAV_OFFER_ENDPOINT
		? Promise.resolve(search)
		: options.transport(request)
	const seller = createMavSellerProvider({
		transport: replay,
		resolveStation: resolveMavOperatorStation,
		resolveExactBooking,
		randomUuid: () => sessionId,
	})
	return pricedTrips(seller, route, candidates)
}

const MAV_STATIONS: SellerOperatorStations<MavStationRecord> = {
	identity: stationIdentity,
	resolve: resolveMavOperatorStation,
	served: mavOperatorRouteServed,
}

const mavRoute = (origin: Station, destination: Station): MavOperatorRoute | null =>
	sellerOperatorRoute(MAV_OPERATOR_ID, MAV_STATIONS, origin, destination)

const blockReason = (_options: FareOptions, reason: OperatorBlocker): string =>
	reason === 'first-class'
		? 'M\u00c1V kann hier derzeit nur Fahrkarten der 2. Klasse vollst\u00e4ndig bepreisen.'
		: 'M\u00c1V kann hier derzeit eine erwachsene Person ohne Fahrrad vollst\u00e4ndig bepreisen.'

const bookingLink = (
	_route: OperatorRoute,
	_isoDay: string,
	_fareOptions: FareOptions,
	trip?: OperatorTrip,
): OperatorBookingLink =>
	trip?.providerId === MAV_OPERATOR_ID && trip.booking
		? trip.booking
		: { href: '', precision: 'fare' }

/** Create M\u00c1V as an independently discoverable international train provider. */
export const createMavOperator = (options: MavOperatorOptions): OperatorProvider => ({
	id: MAV_OPERATOR_ID,
	name: 'M\u00c1V',
	role: 'journey-seller',
	products: ['EC_IC', 'IR'],
	surfaces: {
		dayList: options.resolveExactBooking !== null && options.resolveExactBooking !== undefined,
		calendar: true,
		background: true,
	},
	scanPolicy: { concurrency: 1, spacingMs: 1000 },
	serves: mavRoute,
	blocks: blocker,
	blockReason,
	async day (rawRoute, isoDay, fareOptions) {
		const resolveExactBooking = options.resolveExactBooking
		if (!resolveExactBooking || !isRoute(rawRoute) || blocker(fareOptions) !== null) {
			return []
		}
		return dayTrips(options, resolveExactBooking, rawRoute, isoDay, fareOptions)
	},
	async scanDay (route, isoDay, fareOptions) {
		const scanner = createMavOperator({ ...options, resolveExactBooking: SCAN_BOOKING })
		return (await scanner.day(route, isoDay, fareOptions)).map(trip => ({
			...trip,
			booking: undefined,
		}))
	},
	bookingLink,
})
