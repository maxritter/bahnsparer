import type { OperatorTrip } from './operators.js'
import type { Connection, Station } from './types.js'
import type { OperatorEndpointResolution } from './completed-operator-journey-stops.js'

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
