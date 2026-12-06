import type {
	OperatorDiscoveryArtifact,
	OperatorDiscoveryEcbEvidence,
	OperatorDiscoveryObservation,
	OperatorDiscoveryOriginalPrice,
	OperatorDiscoveryPriceEvidence,
	OperatorDiscoveryTripEvidence,
} from './operator-discovery-benchmark-lib.js'

export const positiveMoney = (value: number): boolean => Number.isFinite(value) && value > 0

export const validInstant = (value: string): boolean =>
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) && Number.isFinite(Date.parse(value))

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
const OBSERVATION_RESULTS: ReadonlySet<string> = new Set(['discovered', 'unavailable', 'error'])
const PROVIDER_ROLES: ReadonlySet<string> = new Set(['operator', 'journey-seller'])

const isCount = (value: number): boolean => Number.isSafeInteger(value) && value >= 0

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0)

const validOriginalPrice = (original: OperatorDiscoveryOriginalPrice | null): boolean => {
	if (!original || original.currency === 'EUR') {
		return false
	}
	return positiveMoney(original.amount) && /^[A-Z]{3}$/.test(original.currency)
}

const validEcbEvidence = (ecb: OperatorDiscoveryEcbEvidence | null): boolean => {
	if (!ecb || ecb.source !== 'ECB') {
		return false
	}
	return ISO_DAY.test(ecb.observedOn) &&
		positiveMoney(ecb.unitsPerEuro) &&
		ecb.cardOrIssuerFxFeesExcluded === true
}

const assertPriceEvidence = (value: OperatorDiscoveryPriceEvidence): void => {
	if (!positiveMoney(value.eur)) {
		throw new Error('Invalid price provenance: euro amount')
	}
	if (value.kind === 'exact-eur') {
		if (value.original !== null || value.ecb !== null) {
			throw new Error('Invalid price provenance: exact EUR must not include conversion evidence')
		}
		return
	}
	const validApproximation = value.kind === 'ecb-approximation' &&
		validOriginalPrice(value.original) &&
		validEcbEvidence(value.ecb)
	if (!validApproximation) {
		throw new Error('Invalid price provenance: ECB approximation')
	}
}

const validObservationHeader = (observation: OperatorDiscoveryObservation, providerId: string): boolean => {
	if (!observation.id || observation.providerId !== providerId || !observation.corridor) {
		return false
	}
	const counts = [
		observation.transportRequestCount,
		observation.browserSessionCount,
		observation.handoffPreparationCount,
	]
	return ISO_DAY.test(observation.isoDay) &&
		OBSERVATION_RESULTS.has(observation.result) &&
		counts.every(isCount)
}

/** Discovered rows need trips, unavailable rows none, and only error rows carry an error. */
const consistentObservationResult = (observation: OperatorDiscoveryObservation): boolean => {
	const hasTrips = observation.trips.length !== 0
	switch (observation.result) {
		case 'discovered':
			return hasTrips && observation.error === null
		case 'unavailable':
			return !hasTrips && observation.error === null
		default:
			return !hasTrips && Boolean(observation.error)
	}
}

const validTripTiming = (trip: OperatorDiscoveryTripEvidence): boolean => {
	if (!validInstant(trip.departure) || !validInstant(trip.arrival)) {
		return false
	}
	const departure = Date.parse(trip.departure)
	const arrival = Date.parse(trip.arrival)
	return arrival > departure && trip.durationMs === arrival - departure
}

const tripIdentity = (trip: OperatorDiscoveryTripEvidence): boolean => Boolean(trip.id && trip.operator)

const validTrip = (trip: OperatorDiscoveryTripEvidence): boolean =>
	tripIdentity(trip) &&
	validTripTiming(trip) &&
	isCount(trip.changes) &&
	typeof trip.exactFareHandoff === 'boolean'

export const assertObservation = (observation: OperatorDiscoveryObservation, providerId: string): void => {
	if (!validObservationHeader(observation, providerId)) {
		throw new Error('Invalid discovery observation')
	}
	if (!consistentObservationResult(observation)) {
		throw new Error('Invalid discovery observation result')
	}
	if (new Set(observation.trips.map(trip => trip.id)).size !== observation.trips.length) {
		throw new Error('Duplicate trip evidence')
	}
	for (const trip of observation.trips) {
		if (!validTrip(trip)) {
			throw new Error('Invalid discovery trip')
		}
		assertPriceEvidence(trip.price)
	}
}

const nonEmptyString = (value: unknown): boolean => typeof value === 'string' && value !== ''

const instantString = (value: unknown): boolean => typeof value === 'string' && validInstant(value)

const sha256Hex = (value: unknown): boolean => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

const positiveInteger = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 1

const benchmarkKind = (root: Record<string, unknown>): boolean =>
	root.schemaVersion === 1 && root.benchmark === 'independent-provider-discovery'

const providerIdentity = (root: Record<string, unknown>): boolean =>
	nonEmptyString(root.providerId) &&
	nonEmptyString(root.providerName) &&
	PROVIDER_ROLES.has(String(root.providerRole))

export const validArtifactIdentity = (root: Record<string, unknown>): boolean =>
	benchmarkKind(root) &&
	instantString(root.collectedAt) &&
	typeof root.completed === 'boolean' &&
	providerIdentity(root)

const configProvenance = (root: Record<string, unknown>): boolean =>
	typeof root.configPath === 'string' && sha256Hex(root.configSha256)

export const validArtifactConfig = (root: Record<string, unknown>): boolean =>
	positiveInteger(root.target) &&
	configProvenance(root) &&
	nonEmptyString(root.coverageLimitation) &&
	Array.isArray(root.observations)

export const readOnlySafety = (artifact: OperatorDiscoveryArtifact): boolean =>
	artifact.safety?.readOnly === true &&
	artifact.safety.cartOrderPaymentCalls === 0 &&
	artifact.safety.bookingPagesOpened === 0

const observationTotal = (
	artifact: OperatorDiscoveryArtifact,
	key: 'transportRequestCount' | 'browserSessionCount' | 'handoffPreparationCount',
): number => sum(artifact.observations.map(row => row[key]))

export const requestCountsMatch = (artifact: OperatorDiscoveryArtifact): boolean => {
	const { requestCounts } = artifact
	const hostCounts = Object.values(requestCounts.byHostAndMethod)
	const totalsMatch = requestCounts.totalTransport === observationTotal(artifact, 'transportRequestCount') &&
		sum(hostCounts) === requestCounts.totalTransport
	const sessionsMatch = requestCounts.browserSessions === observationTotal(artifact, 'browserSessionCount') &&
		requestCounts.handoffPreparations === observationTotal(artifact, 'handoffPreparationCount')
	return totalsMatch && sessionsMatch && hostCounts.every(positiveInteger)
}
