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

const positiveMoney = (value: number): boolean => Number.isFinite(value) && value > 0

const validInstant = (value: string): boolean =>
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) && Number.isFinite(Date.parse(value))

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

const assertPriceEvidence = (value: OperatorDiscoveryPriceEvidence): void => {
	if (!positiveMoney(value.eur)) throw new Error('Invalid price provenance: euro amount')
	if (value.kind === 'exact-eur') {
		if (value.original !== null || value.ecb !== null) {
			throw new Error('Invalid price provenance: exact EUR must not include conversion evidence')
		}
		return
	}
	if (value.kind !== 'ecb-approximation' || !value.original || !value.ecb ||
		value.original.currency === 'EUR' || !positiveMoney(value.original.amount) ||
		!/^[A-Z]{3}$/.test(value.original.currency) || value.ecb.source !== 'ECB' ||
		!/^\d{4}-\d{2}-\d{2}$/.test(value.ecb.observedOn) ||
		!positiveMoney(value.ecb.unitsPerEuro) || value.ecb.cardOrIssuerFxFeesExcluded !== true) {
		throw new Error('Invalid price provenance: ECB approximation')
	}
}

const assertObservation = (observation: OperatorDiscoveryObservation, providerId: string): void => {
	if (!observation.id || observation.providerId !== providerId || !observation.corridor ||
		!/^\d{4}-\d{2}-\d{2}$/.test(observation.isoDay) ||
		!['discovered', 'unavailable', 'error'].includes(observation.result) ||
		![observation.transportRequestCount, observation.browserSessionCount,
			observation.handoffPreparationCount].every(value => Number.isSafeInteger(value) && value >= 0)) {
		throw new Error('Invalid discovery observation')
	}
	if (observation.result === 'discovered' && (observation.trips.length === 0 || observation.error !== null)) {
		throw new Error('Invalid discovery observation result')
	}
	if (observation.result === 'unavailable' && (observation.trips.length !== 0 || observation.error !== null)) {
		throw new Error('Invalid discovery observation result')
	}
	if (observation.result === 'error' && (observation.trips.length !== 0 || !observation.error)) {
		throw new Error('Invalid discovery observation result')
	}
	if (new Set(observation.trips.map(trip => trip.id)).size !== observation.trips.length) {
		throw new Error('Duplicate trip evidence')
	}
	for (const trip of observation.trips) {
		if (!trip.id || !trip.operator || !validInstant(trip.departure) || !validInstant(trip.arrival) ||
			Date.parse(trip.arrival) <= Date.parse(trip.departure) ||
			trip.durationMs !== Date.parse(trip.arrival) - Date.parse(trip.departure) ||
			!Number.isSafeInteger(trip.changes) || trip.changes < 0 ||
			typeof trip.exactFareHandoff !== 'boolean') {
			throw new Error('Invalid discovery trip')
		}
		assertPriceEvidence(trip.price)
	}
}

/** Reject incomplete, internally inconsistent or purchase-side benchmark artifacts. */
export function assertOperatorDiscoveryArtifact (
	value: unknown,
): asserts value is OperatorDiscoveryArtifact {
	const root = objectValue(value)
	if (!root || root.schemaVersion !== 1 || root.benchmark !== 'independent-provider-discovery' ||
		typeof root.collectedAt !== 'string' || !validInstant(root.collectedAt) ||
		typeof root.completed !== 'boolean' || typeof root.providerId !== 'string' || !root.providerId ||
		typeof root.providerName !== 'string' || !root.providerName ||
		!['operator', 'journey-seller'].includes(String(root.providerRole)) ||
		!Number.isSafeInteger(root.target) || (root.target as number) < 1 ||
		typeof root.configPath !== 'string' || typeof root.configSha256 !== 'string' ||
		!/^[a-f0-9]{64}$/.test(root.configSha256) ||
		typeof root.coverageLimitation !== 'string' || !root.coverageLimitation ||
		!Array.isArray(root.observations)) {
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
	if (artifact.safety?.readOnly !== true || artifact.safety.cartOrderPaymentCalls !== 0 ||
		artifact.safety.bookingPagesOpened !== 0) {
		throw new Error('Benchmark must remain read-only')
	}
	for (const observation of artifact.observations) assertObservation(observation, artifact.providerId)
	const summary = summarizeOperatorDiscovery(artifact.observations)
	if (JSON.stringify(summary) !== JSON.stringify(artifact.summary)) {
		throw new Error('Artifact summary does not match observations')
	}
	const transportRequests = artifact.observations.reduce((sum, row) => sum + row.transportRequestCount, 0)
	const browserSessions = artifact.observations.reduce((sum, row) => sum + row.browserSessionCount, 0)
	const handoffPreparations = artifact.observations.reduce((sum, row) => sum + row.handoffPreparationCount, 0)
	const hostRequests = Object.values(artifact.requestCounts.byHostAndMethod)
		.reduce((sum, count) => sum + count, 0)
	if (artifact.requestCounts.totalTransport !== transportRequests ||
		hostRequests !== artifact.requestCounts.totalTransport ||
		artifact.requestCounts.browserSessions !== browserSessions ||
		artifact.requestCounts.handoffPreparations !== handoffPreparations ||
		Object.values(artifact.requestCounts.byHostAndMethod)
			.some(count => !Number.isSafeInteger(count) || count < 1)) {
		throw new Error('Artifact request counts do not match observations')
	}
}
