import type { OperatorTrip } from './operators.js'
import type { Connection, ProductKey, Station } from './types.js'
import {
	OPERATOR_CONNECTOR_PRODUCTS, type OperatorEndpointResolution,
} from './completed-operator-journey-stops.js'
import type {
	CompletedOperatorFare, CompletedOperatorJourney, OperatorConnectorFare, OperatorConnectorSegment,
	PartialOperatorJourneyReason,
} from './completed-operator-journey-types.js'

// Candidate chains for one operator leg: connector fares, partial reasons and
// the cheapest/fastest selection. A partial part price never becomes a total.

export const connectionInstant = (value: string): number => new Date(value).getTime()

const railOnly = (connection: Connection): boolean => connection.legs.length > 0 &&
	connection.legs.every(leg => leg.product === 'WALK' ||
		OPERATOR_CONNECTOR_PRODUCTS.includes(leg.product as ProductKey))

export type ConnectorSide = 'access' | 'egress'

export const SIDE_REASONS: Record<ConnectorSide, {
	failed: PartialOperatorJourneyReason
	unavailable: PartialOperatorJourneyReason
	farePartial: PartialOperatorJourneyReason
}> = {
	access: { failed: 'access-search-failed', unavailable: 'access-unavailable', farePartial: 'access-fare-partial' },
	egress: { failed: 'egress-search-failed', unavailable: 'egress-unavailable', farePartial: 'egress-fare-partial' },
}

const connectorFare = (connection: Connection, ownsDeutschlandTicket: boolean): OperatorConnectorFare => {
	if (ownsDeutschlandTicket) {
		return { kind: 'deutschland-ticket', amount: 0 }
	}
	if (typeof connection.price === 'number' && !connection.hasPartialPrice) {
		return { kind: 'paid', amount: connection.price }
	}
	return {
		kind: 'partial',
		knownAmount: typeof connection.price === 'number' ? connection.price : null,
	}
}

/** Access must arrive before the buffered departure; egress must leave after the buffered arrival. */
const fitsBoundary = (side: ConnectorSide, connection: Connection, boundary: number): boolean => side === 'access'
	? connectionInstant(connection.arrival) <= boundary
	: connectionInstant(connection.departure) >= boundary

export const connectorSegments = (
	side: ConnectorSide,
	connections: Connection[],
	boundary: number,
	ownsDeutschlandTicket: boolean,
): OperatorConnectorSegment[] => connections
	.filter(connection => !connection.cancelled && railOnly(connection))
	.filter(connection => fitsBoundary(side, connection, boundary))
	.map(connection => ({
		side,
		connection,
		fare: connectorFare(connection, ownsDeutschlandTicket),
	}))

const uniqueReasons = (reasons: PartialOperatorJourneyReason[]): PartialOperatorJourneyReason[] =>
	[...new Set(reasons)]

const connectorKnownPrice = (segment: OperatorConnectorSegment | null): number => {
	if (!segment) {
		return 0
	}
	if (segment.fare.kind === 'partial') {
		return segment.fare.knownAmount ?? 0
	}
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

export interface CandidateInput {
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
}

const candidateReasons = ({ access, egress, baseReasons }: CandidateInput): PartialOperatorJourneyReason[] => {
	const reasons = [...baseReasons]
	if (access?.fare.kind === 'partial') {
		reasons.push(SIDE_REASONS.access.farePartial)
	}
	if (egress?.fare.kind === 'partial') {
		reasons.push(SIDE_REASONS.egress.farePartial)
	}
	return reasons
}

const candidateFare = (
	trip: OperatorTrip, knownConnectorPrice: number, complete: boolean, reasons: PartialOperatorJourneyReason[],
): CompletedOperatorFare => {
	if (complete) {
		return {
			kind: 'complete',
			operatorPrice: trip.price,
			connectorPrice: Number(knownConnectorPrice.toFixed(2)),
			total: Number((trip.price + knownConnectorPrice).toFixed(2)),
		}
	}
	return {
		kind: 'partial',
		operatorPrice: trip.price,
		knownConnectorPrice: Number(knownConnectorPrice.toFixed(2)),
		total: null,
		reasons: uniqueReasons(reasons),
	}
}

const durationBetween = (departure: string | null, arrival: string | null): number | null =>
	departure && arrival ? connectionInstant(arrival) - connectionInstant(departure) : null

/** Every independently booked connector adds its own changes plus one boundary change. */
const connectorChanges = (segment: OperatorConnectorSegment | null): number =>
	segment ? segment.connection.changes + 1 : 0

export const buildCandidate = (input: CandidateInput): CompletedOperatorJourney => {
	const { trip, access, egress } = input
	const reasons = candidateReasons(input)
	const missingAccess = input.needsAccess && access === null
	const missingEgress = input.needsEgress && egress === null
	const complete = !missingAccess && !missingEgress && reasons.length === 0
	const knownConnectorPrice = connectorKnownPrice(access) + connectorKnownPrice(egress)
	const departure = missingAccess ? null : access?.connection.departure ?? trip.departure
	const arrival = missingEgress ? null : egress?.connection.arrival ?? trip.arrival

	return {
		id: candidateId(trip, access, egress),
		operatorTrip: trip,
		origin: input.origin,
		destination: input.destination,
		departureEndpoint: input.departureEndpoint,
		arrivalEndpoint: input.arrivalEndpoint,
		access,
		egress,
		departure,
		arrival,
		durationMs: durationBetween(departure, arrival),
		changes: complete ? trip.changes + connectorChanges(access) + connectorChanges(egress) : null,
		fare: candidateFare(trip, knownConnectorPrice, complete, reasons),
	}
}

type CompleteCandidate = CompletedOperatorJourney & {
	fare: Extract<CompletedOperatorFare, { kind: 'complete' }>
	durationMs: number
}

const isCompleteCandidate = (journey: CompletedOperatorJourney): journey is CompleteCandidate =>
	journey.fare.kind === 'complete' && journey.durationMs !== null

const durationOrLast = (journey: CompletedOperatorJourney): number =>
	journey.durationMs ?? Number.POSITIVE_INFINITY

/** Keep only the cheapest and fastest non-dominated complete chains. */
export const selectCompletedOperatorJourneys = (
	journeys: CompletedOperatorJourney[],
): CompletedOperatorJourney[] => {
	const complete = journeys.filter(isCompleteCandidate)
	if (complete.length === 0) {
		if (journeys.length === 0) {
			return []
		}
		return [[...journeys].sort((a, b) => durationOrLast(a) - durationOrLast(b))[0]]
	}

	const cheapest = [...complete].sort((a, b) =>
		(a.fare.total - b.fare.total) || (a.durationMs - b.durationMs))[0]
	const fastest = [...complete].sort((a, b) =>
		(a.durationMs - b.durationMs) || (a.fare.total - b.fare.total))[0]
	return cheapest.id === fastest.id ? [cheapest] : [cheapest, fastest]
}
