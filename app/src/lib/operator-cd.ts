import { resolveCdOperatorRoute } from './operator-cd-stations.js'
import { pricedDay } from './operator-cd-discovery.js'
import { byDeparture, CD_NAME, quotedTrip, scannedTrip, type CdOperatorRoute } from './operator-cd-trips.js'
import { CD_OPERATOR_ID, objectValue, validDay } from './operator-cd-values.js'
import type { EcbRateProvider } from './seller-fx.js'
import type { CdExactBookingResolver, CdFareEvidenceResolver } from './seller-cd-types.js'
import { createRequestPool, type RequestPool } from './throttle.js'
import type { OperatorBlocker, OperatorProvider, OperatorRoute, OperatorTrip } from './operators.js'
import type { FareOptions, Transport } from './types.js'

export { CD_OPERATOR_ID } from './operator-cd-values.js'
export { CD_OPERATOR_DAY_ANCHOR_HOURS, CD_OPERATOR_MAX_CANDIDATES } from './operator-cd-discovery.js'

/** Dependencies for read-only discovery, fare proof, conversion and handoff. */
export interface CdOperatorOptions {
	transport: Transport
	rates: EcbRateProvider
	resolveFareEvidence?: CdFareEvidenceResolver | null
	resolveExactBooking?: CdExactBookingResolver | null
	requestPool?: RequestPool
}

export type CdOperatorProvider = OperatorProvider

const isRoute = (route: OperatorRoute): route is CdOperatorRoute => {
	const value = objectValue(route)
	const cd = objectValue(value?.cd)
	const partsPresent = [value?.origin, value?.destination, cd?.origin, cd?.destination]
		.every(part => objectValue(part) !== null)
	return route.providerId === CD_OPERATOR_ID && partsPresent && Array.isArray(cd?.stations)
}

const oneSupportedAdult = (options: FareOptions): boolean =>
	options.travellers.length === 1 && options.travellers[0]?.type === 'ERWACHSENER'

const blocker = (options: FareOptions): OperatorBlocker | null => {
	if (options.firstClass) {
		return 'first-class'
	}
	return oneSupportedAdult(options) && !options.bikeCarriage ? null : 'party'
}

/** Whether CD may be asked about this route, party and day at all. */
const askable = (route: OperatorRoute, isoDay: string, fareOptions: FareOptions): route is CdOperatorRoute =>
	isRoute(route) && blocker(fareOptions) === null && validDay(isoDay)

/** Each candidate in turn, keeping the trips that resolve. */
const tripsFrom = async <T>(
	candidates: readonly T[],
	toTrip: (candidate: T) => Promise<OperatorTrip | null>,
): Promise<OperatorTrip[]> => {
	const trips: OperatorTrip[] = []
	for (const candidate of candidates) {
		const trip = await toTrip(candidate)
		if (trip) {
			trips.push(trip)
		}
	}
	return byDeparture(trips)
}

const openedDayTrips = async (
	options: CdOperatorOptions,
	transport: Transport,
	rawRoute: OperatorRoute,
	isoDay: string,
	fareOptions: FareOptions,
): Promise<OperatorTrip[]> => {
	const { resolveFareEvidence, resolveExactBooking } = options
	if (!resolveFareEvidence || !resolveExactBooking || !askable(rawRoute, isoDay, fareOptions)) {
		return []
	}
	const { sessionId, candidates } = await pricedDay(transport, rawRoute.cd, isoDay)
	const resolvers = { rates: options.rates, resolveFareEvidence, resolveExactBooking }
	const query = { route: rawRoute, isoDay, fareOptions, sessionId }
	return tripsFrom(candidates, candidate => quotedTrip(resolvers, query, candidate))
}

const scannedDayTrips = async (
	options: CdOperatorOptions,
	transport: Transport,
	rawRoute: OperatorRoute,
	isoDay: string,
	fareOptions: FareOptions,
): Promise<OperatorTrip[]> => {
	if (!askable(rawRoute, isoDay, fareOptions)) {
		return []
	}
	const { candidates } = await pricedDay(transport, rawRoute.cd, isoDay)
	return tripsFrom(candidates, candidate => scannedTrip(options.rates, rawRoute, candidate))
}

/** Create \u010cD as a measured, opened-day-only journey seller. */
export const createCdOperator = (options: CdOperatorOptions): CdOperatorProvider => {
	const requestPool = options.requestPool ?? createRequestPool({
		concurrency: 2,
		spacingMs: 450,
		maxSpacingMs: 8000,
		retries: 0,
		burst: 12,
		refillPerMinute: 10,
	})
	const transport: Transport = request => requestPool.run(() => options.transport(request))
	return {
		id: CD_OPERATOR_ID,
		name: CD_NAME,
		role: 'journey-seller',
		products: ['EC_IC', 'IR'],
		surfaces: {
			dayList: Boolean(options.resolveFareEvidence) && Boolean(options.resolveExactBooking),
			calendar: true,
			background: true,
		},
		scanPolicy: { concurrency: 1, spacingMs: 2000 },
		serves (origin, destination) {
			const cd = resolveCdOperatorRoute(origin, destination)
			return cd ? { providerId: CD_OPERATOR_ID, origin, destination, cd } : null
		},
		blocks: blocker,
		blockReason (_options, reason) {
			return reason === 'first-class'
				? '\u010cD kann hier derzeit nur Fahrkarten der 2. Klasse vollst\u00e4ndig bepreisen.'
				: '\u010cD kann hier derzeit eine erwachsene Person ohne Fahrrad vollst\u00e4ndig bepreisen.'
		},
		day: (rawRoute, isoDay, fareOptions) => openedDayTrips(options, transport, rawRoute, isoDay, fareOptions),
		scanDay: (rawRoute, isoDay, fareOptions) => scannedDayTrips(options, transport, rawRoute, isoDay, fareOptions),
		bookingLink (_route, _isoDay, _fareOptions, trip) {
			return trip?.providerId === CD_OPERATOR_ID && trip.booking
				? trip.booking
				: { href: '', precision: 'fare' }
		},
	}
}
