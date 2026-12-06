import {
	assertObservation,
	positiveMoney,
	readOnlySafety,
	requestCountsMatch,
	validArtifactConfig,
	validArtifactIdentity,
} from './operator-discovery-benchmark-lib-checks.js'

export type OperatorDiscoveryResult = 'discovered' | 'unavailable' | 'error'
export type OperatorDiscoveryPriceKind = 'exact-eur' | 'ecb-approximation'

export interface OperatorDiscoveryOriginalPrice {
	amount: number
	currency: string
}

export interface OperatorDiscoveryEcbEvidence {
	source: 'ECB'
	observedOn: string
	unitsPerEuro: number
	cardOrIssuerFxFeesExcluded: true
}

export interface OperatorDiscoveryPriceEvidence {
	eur: number
	kind: OperatorDiscoveryPriceKind
	original: OperatorDiscoveryOriginalPrice | null
	ecb: OperatorDiscoveryEcbEvidence | null
}

export interface OperatorDiscoveryTripEvidence {
	id: string
	operator: string
	departure: string
	arrival: string
	durationMs: number
	changes: number
	fareName: string | null
	price: OperatorDiscoveryPriceEvidence
	exactFareHandoff: boolean
}

export interface OperatorDiscoveryObservation {
	id: string
	providerId: string
	corridor: string
	isoDay: string
	result: OperatorDiscoveryResult
	transportRequestCount: number
	browserSessionCount: number
	handoffPreparationCount: number
	error: string | null
	trips: OperatorDiscoveryTripEvidence[]
}

export interface OperatorDiscoverySummary {
	attempts: number
	observationsWithTrips: number
	unavailable: number
	failures: number
	independentlyDiscoveredTrips: number
	completePricedTrips: number
	exactFareHandoffTrips: number
	currencies: Record<string, number>
}

export interface OperatorDiscoveryArtifact {
	schemaVersion: 1
	benchmark: 'independent-provider-discovery'
	collectedAt: string
	completed: boolean
	providerId: string
	providerName: string
	providerRole: 'operator' | 'journey-seller'
	target: number
	configPath: string
	configSha256: string
	coverageLimitation: string
	safety: {
		readOnly: true
		cartOrderPaymentCalls: number
		bookingPagesOpened: number
	}
	requestCounts: {
		totalTransport: number
		browserSessions: number
		handoffPreparations: number
		byHostAndMethod: Record<string, number>
	}
	summary: OperatorDiscoverySummary
	observations: OperatorDiscoveryObservation[]
}

export interface OperatorDiscoveryAggregate extends OperatorDiscoverySummary {
	providers: number
	providersWithTrips: number
}

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const sortedRecord = (record: Record<string, number>): Record<string, number> =>
	Object.fromEntries(Object.entries(record).sort(([left], [right]) => left.localeCompare(right)))

/** Summarize bounded provider discovery observations without treating failures as no service. */
export const summarizeOperatorDiscovery = (
	observations: readonly OperatorDiscoveryObservation[],
): OperatorDiscoverySummary => {
	const trips = observations.flatMap(observation => observation.trips)
	const currencies: Record<string, number> = {}
	for (const trip of trips) {
		const currency = trip.price.original?.currency ?? 'EUR'
		currencies[currency] = (currencies[currency] ?? 0) + 1
	}
	return {
		attempts: observations.length,
		observationsWithTrips: observations.filter(row => row.result === 'discovered').length,
		unavailable: observations.filter(row => row.result === 'unavailable').length,
		failures: observations.filter(row => row.result === 'error').length,
		independentlyDiscoveredTrips: trips.length,
		completePricedTrips: trips.filter(trip => positiveMoney(trip.price.eur)).length,
		exactFareHandoffTrips: trips.filter(trip => trip.exactFareHandoff).length,
		currencies: sortedRecord(currencies),
	}
}

/** Aggregate already validated provider artifacts for one benchmark run. */
export const aggregateOperatorDiscovery = (
	artifacts: readonly OperatorDiscoveryArtifact[],
): OperatorDiscoveryAggregate => {
	const currencies: Record<string, number> = {}
	for (const artifact of artifacts) {
		for (const [currency, count] of Object.entries(artifact.summary.currencies)) {
			currencies[currency] = (currencies[currency] ?? 0) + count
		}
	}
	const total = (key: keyof Omit<OperatorDiscoverySummary, 'currencies'>): number =>
		artifacts.reduce((sum, artifact) => sum + artifact.summary[key], 0)
	return {
		providers: artifacts.length,
		providersWithTrips: artifacts.filter(artifact => artifact.summary.observationsWithTrips > 0).length,
		attempts: total('attempts'),
		observationsWithTrips: total('observationsWithTrips'),
		unavailable: total('unavailable'),
		failures: total('failures'),
		independentlyDiscoveredTrips: total('independentlyDiscoveredTrips'),
		completePricedTrips: total('completePricedTrips'),
		exactFareHandoffTrips: total('exactFareHandoffTrips'),
		currencies: sortedRecord(currencies),
	}
}

/** Reject incomplete, internally inconsistent or purchase-side benchmark artifacts. */
export function assertOperatorDiscoveryArtifact (
	value: unknown,
): asserts value is OperatorDiscoveryArtifact {
	const root = objectValue(value)
	if (!root || !validArtifactIdentity(root) || !validArtifactConfig(root)) {
		throw new Error('Invalid operator discovery artifact')
	}
	const artifact = value as OperatorDiscoveryArtifact
	if (artifact.completed && artifact.observations.length !== artifact.target) {
		throw new Error('Completed artifact does not match target')
	}
	if (artifact.observations.length > artifact.target ||
		new Set(artifact.observations.map(row => row.id)).size !== artifact.observations.length) {
		throw new Error('Invalid observation target or duplicate id')
	}
	if (!readOnlySafety(artifact)) {
		throw new Error('Benchmark must remain read-only')
	}
	for (const observation of artifact.observations) {
		assertObservation(observation, artifact.providerId)
	}
	const summary = summarizeOperatorDiscovery(artifact.observations)
	if (JSON.stringify(summary) !== JSON.stringify(artifact.summary)) {
		throw new Error('Artifact summary does not match observations')
	}
	if (!requestCountsMatch(artifact)) {
		throw new Error('Artifact request counts do not match observations')
	}
}
