import type { DbApi } from './db-api.js'
import type { OperatorStopIdentity } from './operators.js'
import type { ProductKey, Station } from './types.js'

// Provider stop to DB station resolution for completed operator journeys.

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

const stationNameKey = (value: string): string => value
	.toLowerCase()
	.replaceAll('\u00e4', 'ae')
	.replaceAll('\u00f6', 'oe')
	.replaceAll('\u00fc', 'ue')
	.replaceAll('\u00df', 'ss')
	.normalize('NFKD')
	.replaceAll(/[\u0300-\u036f]/g, '')
	.replaceAll(/[^a-z0-9]+/g, ' ')
	.trim()
	.replaceAll(/\s+/g, ' ')

const GENERIC_STATION_WORDS = new Set([
	'bf', 'bahnhof', 'central', 'flixtrain', 'station', 'train',
])

const stationTokens = (value: string): string[] => stationNameKey(value)
	.split(' ')
	.filter(token => token.length > 1 && !GENERIC_STATION_WORDS.has(token))

const nameScore = (wanted: string, candidate: string): number => {
	if (stationNameKey(wanted) === stationNameKey(candidate)) {
		return 2
	}
	const wantedTokens = stationTokens(wanted)
	const candidateTokens = stationTokens(candidate)
	if (wantedTokens.length === 0 || candidateTokens.length === 0) {
		return 0
	}
	let overlap = 0
	for (const token of wantedTokens) {
		if (candidateTokens.includes(token)) {
			overlap++
		}
	}
	return overlap / Math.min(wantedTokens.length, candidateTokens.length)
}

const isRailStation = (station: Station): boolean =>
	station.id.startsWith('A=1@') ||
	station.products?.some(product => RAIL_STATION_PRODUCTS.has(product)) === true

interface RankedStation {
	station: Station
	score: number
}

/** Two different stations with the same best score leave the stop unresolved. */
const isAmbiguousTie = (best: RankedStation, runnerUp: RankedStation | undefined): boolean =>
	runnerUp?.score === best.score && runnerUp.station.extId !== best.station.extId

const chooseStation = (stop: OperatorStopIdentity, candidates: Station[]): Station | null => {
	const ranked = candidates
		.filter(isRailStation)
		.map(station => ({ station, score: nameScore(stop.name, station.name) }))
		.filter(entry => entry.score >= 0.6)
		.sort((a, b) => b.score - a.score)
	const [best, runnerUp] = ranked
	if (!best || isAmbiguousTie(best, runnerUp)) {
		return null
	}
	return best.station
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
			if (settled.has(key)) {
				return settled.get(key) ?? null
			}
			const pending = inFlight.get(key)
			if (pending !== undefined) {
				return pending
			}

			const request = api.locations(stop.name, { limit: 8 })
				.then(candidates => {
					const station = chooseStation(stop, candidates)
					settled.set(key, station)
					return station
				})
				.finally(() => {
					inFlight.delete(key)
				})
			inFlight.set(key, request)
			return request
		},
	}
}

const defaultResolvers = new WeakMap<DbApi, OperatorStopResolver>()

export const resolverFor = (api: DbApi): OperatorStopResolver => {
	const existing = defaultResolvers.get(api)
	if (existing) {
		return existing
	}
	const resolver = createOperatorStopResolver(api)
	defaultResolvers.set(api, resolver)
	return resolver
}

export const resolveEndpoint = async (
	match: 'exact' | 'unresolved',
	stop: OperatorStopIdentity,
	requested: Station,
	resolver: OperatorStopResolver,
): Promise<OperatorEndpointResolution> => {
	if (match === 'exact') {
		return { kind: 'exact', stop, station: requested }
	}
	if (!stop.stopId || !stop.name) {
		return { kind: 'unresolved', stop, station: null }
	}
	const station = await resolver.resolve(stop)
	return station
		? { kind: 'resolved', stop, station }
		: { kind: 'unresolved', stop, station: null }
}
