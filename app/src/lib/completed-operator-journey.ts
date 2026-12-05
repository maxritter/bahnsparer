// End-to-end completion for a carrier trip sold outside DB.
//
// `OperatorTrip` remains the provider's own carrier leg. This module resolves
// its actual stops and, only when needed, adds a rail-only DB connection on
// either side. It never turns a known part price into an end-to-end total.

import type { DbApi } from './db-api.js'
import {
	operatorArrivalStop, operatorDepartureStop, operatorTripEndpointMatch,
	type OperatorStopIdentity, type OperatorTrip,
} from './operators.js'
import { runPool, type RequestPool } from './throttle.js'
import type { Connection, FareOptions, ProductKey, Station } from './types.js'

export const INDEPENDENT_TICKET_BUFFER_MINUTES = 30

/** Only rail products permitted before or after the operator leg. */
export const OPERATOR_CONNECTOR_PRODUCTS: ProductKey[] = ['REGIONAL', 'SBAHN', 'UBAHN']

const RAIL_STATION_PRODUCTS = new Set<string>([
	'ICE', 'EC_IC', 'IR', ...OPERATOR_CONNECTOR_PRODUCTS,
])

export type OperatorEndpointResolution =
	| { kind: 'exact', stop: OperatorStopIdentity, station: Station }
	| { kind: 'resolved', stop: OperatorStopIdentity, station: Station }
	| { kind: 'unresolved', stop: OperatorStopIdentity, station: null }

export interface OperatorStopResolver {
	resolve (stop: OperatorStopIdentity): Promise<Station | null>
}

export type OperatorConnectorFare =
	| { kind: 'paid', amount: number }
	| { kind: 'deutschland-ticket', amount: 0 }
	| { kind: 'partial', knownAmount: number | null }

export interface OperatorConnectorSegment {
	side: 'access' | 'egress'
	connection: Connection
	fare: OperatorConnectorFare
}

export type PartialOperatorJourneyReason =
	| 'departure-stop-unresolved'
	| 'arrival-stop-unresolved'
	| 'access-unavailable'
	| 'egress-unavailable'
	| 'access-search-failed'
	| 'egress-search-failed'
	| 'access-fare-partial'
	| 'egress-fare-partial'

export type CompletedOperatorFare =
	| {
		kind: 'complete'
		operatorPrice: number
		connectorPrice: number
		total: number
	}
	| {
		kind: 'partial'
		operatorPrice: number
		knownConnectorPrice: number
		total: null
		reasons: PartialOperatorJourneyReason[]
	}

/** One operator carrier leg plus every known rail-only connector. */
export interface CompletedOperatorJourney {
	id: string
	operatorTrip: OperatorTrip
	origin: Station
	destination: Station
	departureEndpoint: OperatorEndpointResolution
	arrivalEndpoint: OperatorEndpointResolution
	access: OperatorConnectorSegment | null
	egress: OperatorConnectorSegment | null
	/** Null until both requested endpoints are connected. */
	departure: string | null
	/** Null until both requested endpoints are connected. */
	arrival: string | null
	/** Full origin-to-destination time, including both 30-minute buffers. */
	durationMs: number | null
	/** Full changes, including transfers between independently booked tickets. */
	changes: number | null
	fare: CompletedOperatorFare
}

export interface CompleteOperatorJourneyInput {
	api: DbApi
	trip: OperatorTrip
	origin: Station
	destination: Station
	options: FareOptions
	ownsDeutschlandTicket: boolean
	/** Reuse one resolver to share its in-memory provider-stop cache. */
	resolver?: OperatorStopResolver
	/** The foreground DB pool, so these calls share its rate-limit budget. */
	pool?: RequestPool
}

const stationNameKey = (value: string): string => value
	.toLowerCase()
	.replace(/\u00e4/g, 'ae')
	.replace(/\u00f6/g, 'oe')
	.replace(/\u00fc/g, 'ue')
	.replace(/\u00df/g, 'ss')
	.normalize('NFKD')
	.replace(/[\u0300-\u036f]/g, '')
	.replace(/[^a-z0-9]+/g, ' ')
	.trim()
	.replace(/\s+/g, ' ')

const GENERIC_STATION_WORDS = new Set([
	'bf', 'bahnhof', 'central', 'flixtrain', 'station', 'train',
])

const stationTokens = (value: string): string[] => stationNameKey(value)
	.split(' ')
	.filter(token => token.length > 1 && !GENERIC_STATION_WORDS.has(token))

const nameScore = (wanted: string, candidate: string): number => {
	if (stationNameKey(wanted) === stationNameKey(candidate)) return 2
	const wantedTokens = stationTokens(wanted)
	const candidateTokens = stationTokens(candidate)
	if (wantedTokens.length === 0 || candidateTokens.length === 0) return 0
	let overlap = 0
	for (const token of wantedTokens) {
		if (candidateTokens.includes(token)) overlap++
	}
	return overlap / Math.min(wantedTokens.length, candidateTokens.length)
}

const isRailStation = (station: Station): boolean =>
	station.id.startsWith('A=1@') ||
	station.products?.some(product => RAIL_STATION_PRODUCTS.has(product)) === true

const chooseStation = (stop: OperatorStopIdentity, candidates: Station[]): Station | null => {
	const ranked = candidates
		.filter(isRailStation)
		.map(station => ({ station, score: nameScore(stop.name, station.name) }))
		.filter(entry => entry.score >= 0.6)
		.sort((a, b) => b.score - a.score)
	if (ranked.length === 0) return null
	if (ranked.length > 1 && ranked[0].score === ranked[1].score &&
		ranked[0].station.extId !== ranked[1].station.extId) return null
	return ranked[0].station
}

/**
 * Resolve provider stop ids to DB stations, sharing settled and in-flight work.
 * Failed requests are not cached, so a transient DB problem remains retryable.
 */
export const createOperatorStopResolver = (api: DbApi): OperatorStopResolver => {
	const settled = new Map<string, Station | null>()
	const inFlight = new Map<string, Promise<Station | null>>()

	return {
		async resolve (stop): Promise<Station | null> {
			const key = `${stop.providerId}:${stop.stopId}`
			if (settled.has(key)) return settled.get(key) ?? null
			const pending = inFlight.get(key)
			if (pending !== undefined) return pending

			const request = api.locations(stop.name, { limit: 8 })
				.then(candidates => {
					const station = chooseStation(stop, candidates)
					settled.set(key, station)
					return station
				})
				.finally(() => { inFlight.delete(key) })
			inFlight.set(key, request)
			return request
		},
	}
}

const defaultResolvers = new WeakMap<DbApi, OperatorStopResolver>()

const resolverFor = (api: DbApi): OperatorStopResolver => {
	const existing = defaultResolvers.get(api)
	if (existing) return existing
	const resolver = createOperatorStopResolver(api)
	defaultResolvers.set(api, resolver)
	return resolver
}

const resolveEndpoint = async (
	match: 'exact' | 'unresolved',
	stop: OperatorStopIdentity,
	requested: Station,
	resolver: OperatorStopResolver,
): Promise<OperatorEndpointResolution> => {
	if (match === 'exact') return { kind: 'exact', stop, station: requested }
	if (!stop.stopId || !stop.name) return { kind: 'unresolved', stop, station: null }
	const station = await resolver.resolve(stop)
	return station
		? { kind: 'resolved', stop, station }
		: { kind: 'unresolved', stop, station: null }
}

const sameStation = (a: Station, b: Station): boolean =>
	a.extId.length > 0 && a.extId === b.extId

const shiftMinutes = (instant: string, minutes: number): string =>
	new Date(new Date(instant).getTime() + minutes * 60_000).toISOString()

const connectionInstant = (value: string): number => new Date(value).getTime()

const railOnly = (connection: Connection): boolean => connection.legs.length > 0 &&
	connection.legs.every(leg => leg.product === 'WALK' ||
		OPERATOR_CONNECTOR_PRODUCTS.includes(leg.product as ProductKey))

const connectorOptions = (
	options: FareOptions,
	arriveBy: boolean,
	ownsDeutschlandTicket: boolean,
): FareOptions => ({
	...options,
	firstClass: false,
	products: [...OPERATOR_CONNECTOR_PRODUCTS],
	deutschlandTicketOnly: ownsDeutschlandTicket,
	via: [],
	arriveBy,
})

interface ConnectorTask {
	side: 'access' | 'egress'
	run: () => Promise<Connection[]>
}

const connectorSegments = (
	side: 'access' | 'egress',
	connections: Connection[],
	boundary: number,
	ownsDeutschlandTicket: boolean,
): OperatorConnectorSegment[] => connections
	.filter(connection => !connection.cancelled && railOnly(connection))
	.filter(connection => side === 'access'
		? connectionInstant(connection.arrival) <= boundary
		: connectionInstant(connection.departure) >= boundary)
	.map(connection => ({
		side,
		connection,
		fare: ownsDeutschlandTicket
			? { kind: 'deutschland-ticket' as const, amount: 0 as const }
			: typeof connection.price === 'number' && !connection.hasPartialPrice
				? { kind: 'paid' as const, amount: connection.price }
				: {
					kind: 'partial' as const,
					knownAmount: typeof connection.price === 'number' ? connection.price : null,
				},
	}))

const uniqueReasons = (reasons: PartialOperatorJourneyReason[]): PartialOperatorJourneyReason[] =>
	[...new Set(reasons)]

const connectorKnownPrice = (segment: OperatorConnectorSegment | null): number => {
	if (!segment) return 0
	if (segment.fare.kind === 'partial') return segment.fare.knownAmount ?? 0
	return segment.fare.amount
}

const candidateId = (
	trip: OperatorTrip,
	access: OperatorConnectorSegment | null,
	egress: OperatorConnectorSegment | null,
): string => [
	trip.providerId, trip.id,
	access?.connection.departure ?? '', access?.connection.arrival ?? '',
	egress?.connection.departure ?? '', egress?.connection.arrival ?? '',
].join(':')

const buildCandidate = ({
	trip, origin, destination, departureEndpoint, arrivalEndpoint,
	access, egress, needsAccess, needsEgress, baseReasons,
}: {
	trip: OperatorTrip
	origin: Station
	destination: Station
	departureEndpoint: OperatorEndpointResolution
	arrivalEndpoint: OperatorEndpointResolution
	access: OperatorConnectorSegment | null
	egress: OperatorConnectorSegment | null
	needsAccess: boolean
	needsEgress: boolean
	baseReasons: PartialOperatorJourneyReason[]
}): CompletedOperatorJourney => {
	const reasons = [...baseReasons]
	if (access?.fare.kind === 'partial') reasons.push('access-fare-partial')
	if (egress?.fare.kind === 'partial') reasons.push('egress-fare-partial')
	const missingAccess = needsAccess && access === null
	const missingEgress = needsEgress && egress === null
	const complete = !missingAccess && !missingEgress && reasons.length === 0
	const knownConnectorPrice = connectorKnownPrice(access) + connectorKnownPrice(egress)
	const departure = missingAccess ? null : access?.connection.departure ?? trip.departure
	const arrival = missingEgress ? null : egress?.connection.arrival ?? trip.arrival
	const durationMs = departure && arrival
		? connectionInstant(arrival) - connectionInstant(departure)
		: null
	const connectorChanges = (access?.connection.changes ?? 0) + (egress?.connection.changes ?? 0)
	const boundaryChanges = (access ? 1 : 0) + (egress ? 1 : 0)

	return {
		id: candidateId(trip, access, egress),
		operatorTrip: trip,
		origin,
		destination,
		departureEndpoint,
		arrivalEndpoint,
		access,
		egress,
		departure,
		arrival,
		durationMs,
		changes: complete ? trip.changes + connectorChanges + boundaryChanges : null,
		fare: complete
			? {
				kind: 'complete',
				operatorPrice: trip.price,
				connectorPrice: Number(knownConnectorPrice.toFixed(2)),
				total: Number((trip.price + knownConnectorPrice).toFixed(2)),
			}
			: {
				kind: 'partial',
				operatorPrice: trip.price,
				knownConnectorPrice: Number(knownConnectorPrice.toFixed(2)),
				total: null,
				reasons: uniqueReasons(reasons),
			},
	}
}

/** Keep only the cheapest and fastest non-dominated complete chains. */
export const selectCompletedOperatorJourneys = (
	journeys: CompletedOperatorJourney[],
): CompletedOperatorJourney[] => {
	const complete = journeys.filter((journey): journey is CompletedOperatorJourney & {
		fare: Extract<CompletedOperatorFare, { kind: 'complete' }>
		durationMs: number
	} => journey.fare.kind === 'complete' && journey.durationMs !== null)
	if (complete.length === 0) {
		if (journeys.length === 0) return []
		return [[...journeys].sort((a, b) =>
			(a.durationMs ?? Number.POSITIVE_INFINITY) - (b.durationMs ?? Number.POSITIVE_INFINITY))[0]]
	}

	const cheapest = [...complete].sort((a, b) =>
		(a.fare.total - b.fare.total) || (a.durationMs - b.durationMs))[0]
	const fastest = [...complete].sort((a, b) =>
		(a.durationMs - b.durationMs) || (a.fare.total - b.fare.total))[0]
	return cheapest.id === fastest.id ? [cheapest] : [cheapest, fastest]
}

/**
 * Complete one carrier leg with at most one DB fare search on either side.
 *
 * A Deutschlandticket owner gets zero-euro connectors only from DB's explicit
 * `nurDeutschlandTicketVerbindungen` result. If that query cannot confirm a
 * connector, the result stays partial rather than guessing coverage or price.
 */
export const completeOperatorJourney = async ({
	api, trip, origin, destination, options, ownsDeutschlandTicket,
	resolver = resolverFor(api), pool,
}: CompleteOperatorJourneyInput): Promise<CompletedOperatorJourney[]> => {
	const match = operatorTripEndpointMatch(trip, origin, destination)
	const departureStop = operatorDepartureStop(trip)
	const arrivalStop = operatorArrivalStop(trip)
	const [departureEndpoint, arrivalEndpoint] = await Promise.all([
		resolveEndpoint(match.departure, departureStop, origin, resolver),
		resolveEndpoint(match.arrival, arrivalStop, destination, resolver),
	])

	const needsAccess = departureEndpoint.kind !== 'unresolved' &&
		!sameStation(departureEndpoint.station, origin)
	const needsEgress = arrivalEndpoint.kind !== 'unresolved' &&
		!sameStation(arrivalEndpoint.station, destination)
	const baseReasons: PartialOperatorJourneyReason[] = []
	if (departureEndpoint.kind === 'unresolved') baseReasons.push('departure-stop-unresolved')
	if (arrivalEndpoint.kind === 'unresolved') baseReasons.push('arrival-stop-unresolved')

	const departureBoundary = connectionInstant(trip.departure) -
		INDEPENDENT_TICKET_BUFFER_MINUTES * 60_000
	const arrivalBoundary = connectionInstant(trip.arrival) +
		INDEPENDENT_TICKET_BUFFER_MINUTES * 60_000
	const tasks: ConnectorTask[] = []
	if (needsAccess) {
		tasks.push({
			side: 'access',
			run: () => api.journeysAt(
				origin.id,
				departureEndpoint.station.id,
				shiftMinutes(trip.departure, -INDEPENDENT_TICKET_BUFFER_MINUTES),
				connectorOptions(options, true, ownsDeutschlandTicket),
			),
		})
	}
	if (needsEgress) {
		tasks.push({
			side: 'egress',
			run: () => api.journeysAt(
				arrivalEndpoint.station.id,
				destination.id,
				shiftMinutes(trip.arrival, INDEPENDENT_TICKET_BUFFER_MINUTES),
				connectorOptions(options, false, ownsDeutschlandTicket),
			),
		})
	}

	const outcomes = await runPool(tasks.map(task => task.run), {
		concurrency: 2,
		spacingMs: 450,
		pool,
	})
	let accessSegments: OperatorConnectorSegment[] = []
	let egressSegments: OperatorConnectorSegment[] = []
	for (let index = 0; index < tasks.length; index++) {
		const task = tasks[index]
		const outcome = outcomes[index]
		if (!outcome.ok) {
			baseReasons.push(task.side === 'access' ? 'access-search-failed' : 'egress-search-failed')
			continue
		}
		const segments = connectorSegments(
			task.side,
			outcome.value,
			task.side === 'access' ? departureBoundary : arrivalBoundary,
			ownsDeutschlandTicket,
		)
		if (segments.length === 0) {
			baseReasons.push(task.side === 'access' ? 'access-unavailable' : 'egress-unavailable')
		}
		if (task.side === 'access') accessSegments = segments
		else egressSegments = segments
	}

	const accessChoices: Array<OperatorConnectorSegment | null> = needsAccess
		? (accessSegments.length > 0 ? accessSegments : [null])
		: [null]
	const egressChoices: Array<OperatorConnectorSegment | null> = needsEgress
		? (egressSegments.length > 0 ? egressSegments : [null])
		: [null]
	const candidates: CompletedOperatorJourney[] = []
	for (const access of accessChoices) {
		for (const egress of egressChoices) {
			candidates.push(buildCandidate({
				trip,
				origin,
				destination,
				departureEndpoint,
				arrivalEndpoint,
				access,
				egress,
				needsAccess: needsAccess || departureEndpoint.kind === 'unresolved',
				needsEgress: needsEgress || arrivalEndpoint.kind === 'unresolved',
				baseReasons,
			}))
		}
	}
	return selectCompletedOperatorJourneys(candidates)
}
