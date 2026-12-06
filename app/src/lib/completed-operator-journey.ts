// End-to-end completion for a carrier trip sold outside DB.
//
// `OperatorTrip` remains the provider's own carrier leg. This module resolves
// its actual stops and, only when needed, adds a rail-only DB connection on
// either side. It never turns a known part price into an end-to-end total.

import type { DbApi } from './db-api.js'
import {
	operatorArrivalStop, operatorDepartureStop, operatorTripEndpointMatch, type OperatorTrip,
} from './operators.js'
import { runPool, type PoolResult, type RequestPool } from './throttle.js'
import type { Connection, FareOptions, Station } from './types.js'
import {
	OPERATOR_CONNECTOR_PRODUCTS, resolveEndpoint, resolverFor,
	type OperatorEndpointResolution, type OperatorStopResolver,
} from './completed-operator-journey-stops.js'
import {
	buildCandidate, connectionInstant, connectorSegments, selectCompletedOperatorJourneys, SIDE_REASONS,
	type ConnectorSide,
} from './completed-operator-journey-candidates.js'
import type {
	CompletedOperatorJourney, OperatorConnectorSegment, PartialOperatorJourneyReason,
} from './completed-operator-journey-types.js'

export {
	createOperatorStopResolver, OPERATOR_CONNECTOR_PRODUCTS,
	type OperatorEndpointResolution, type OperatorStopResolver,
} from './completed-operator-journey-stops.js'
export { selectCompletedOperatorJourneys } from './completed-operator-journey-candidates.js'
export type {
	CompletedOperatorFare, CompletedOperatorJourney, OperatorConnectorFare, OperatorConnectorSegment,
	PartialOperatorJourneyReason,
} from './completed-operator-journey-types.js'

export const INDEPENDENT_TICKET_BUFFER_MINUTES = 30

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

const sameStation = (a: Station, b: Station): boolean =>
	a.extId.length > 0 && a.extId === b.extId

const shiftMinutes = (instant: string, minutes: number): string =>
	new Date(new Date(instant).getTime() + minutes * 60_000).toISOString()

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

/** The resolved operator stop a rail connector must reach, or null when none is needed or possible. */
const connectorStation = (endpoint: OperatorEndpointResolution, requested: Station): Station | null => {
	if (endpoint.kind === 'unresolved' || sameStation(endpoint.station, requested)) {
		return null
	}
	return endpoint.station
}

const endpointReasons = (
	departureEndpoint: OperatorEndpointResolution,
	arrivalEndpoint: OperatorEndpointResolution,
): PartialOperatorJourneyReason[] => {
	const reasons: PartialOperatorJourneyReason[] = []
	if (departureEndpoint.kind === 'unresolved') {
		reasons.push('departure-stop-unresolved')
	}
	if (arrivalEndpoint.kind === 'unresolved') {
		reasons.push('arrival-stop-unresolved')
	}
	return reasons
}

interface ConnectorTask {
	side: ConnectorSide
	run: () => Promise<Connection[]>
}

interface ConnectorSearch {
	api: DbApi
	trip: OperatorTrip
	origin: Station
	destination: Station
	options: FareOptions
	ownsDeutschlandTicket: boolean
	accessStation: Station | null
	egressStation: Station | null
}

const connectorTasks = (search: ConnectorSearch): ConnectorTask[] => {
	const { api, trip, origin, destination, options, ownsDeutschlandTicket, accessStation, egressStation } = search
	const tasks: ConnectorTask[] = []
	if (accessStation) {
		tasks.push({
			side: 'access',
			run: () => api.journeysAt(
				origin.id,
				accessStation.id,
				shiftMinutes(trip.departure, -INDEPENDENT_TICKET_BUFFER_MINUTES),
				connectorOptions(options, true, ownsDeutschlandTicket),
			),
		})
	}
	if (egressStation) {
		tasks.push({
			side: 'egress',
			run: () => api.journeysAt(
				egressStation.id,
				destination.id,
				shiftMinutes(trip.arrival, INDEPENDENT_TICKET_BUFFER_MINUTES),
				connectorOptions(options, false, ownsDeutschlandTicket),
			),
		})
	}
	return tasks
}

interface ConnectorResults {
	segments: Record<ConnectorSide, OperatorConnectorSegment[]>
	reasons: PartialOperatorJourneyReason[]
}

const collectConnectors = (
	tasks: ConnectorTask[],
	outcomes: Array<PoolResult<Connection[]>>,
	boundaries: Record<ConnectorSide, number>,
	ownsDeutschlandTicket: boolean,
): ConnectorResults => {
	const results: ConnectorResults = { segments: { access: [], egress: [] }, reasons: [] }
	for (const [index, task] of tasks.entries()) {
		const outcome = outcomes[index]
		if (!outcome.ok) {
			results.reasons.push(SIDE_REASONS[task.side].failed)
			continue
		}
		const segments = connectorSegments(task.side, outcome.value, boundaries[task.side], ownsDeutschlandTicket)
		if (segments.length === 0) {
			results.reasons.push(SIDE_REASONS[task.side].unavailable)
		}
		results.segments[task.side] = segments
	}
	return results
}

/** Without a needed connector the operator leg alone still forms one partial candidate. */
const connectorChoices = (
	needed: boolean,
	segments: OperatorConnectorSegment[],
): Array<OperatorConnectorSegment | null> => needed && segments.length > 0 ? segments : [null]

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

	const accessStation = connectorStation(departureEndpoint, origin)
	const egressStation = connectorStation(arrivalEndpoint, destination)
	const needsAccess = accessStation !== null
	const needsEgress = egressStation !== null
	const tasks = connectorTasks({
		api, trip, origin, destination, options, ownsDeutschlandTicket, accessStation, egressStation,
	})
	const outcomes = await runPool(tasks.map(task => task.run), {
		concurrency: 2,
		spacingMs: 450,
		pool,
	})
	const connectors = collectConnectors(tasks, outcomes, {
		access: connectionInstant(trip.departure) - INDEPENDENT_TICKET_BUFFER_MINUTES * 60_000,
		egress: connectionInstant(trip.arrival) + INDEPENDENT_TICKET_BUFFER_MINUTES * 60_000,
	}, ownsDeutschlandTicket)
	const baseReasons = [...endpointReasons(departureEndpoint, arrivalEndpoint), ...connectors.reasons]

	const candidates: CompletedOperatorJourney[] = []
	for (const access of connectorChoices(needsAccess, connectors.segments.access)) {
		for (const egress of connectorChoices(needsEgress, connectors.segments.egress)) {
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
