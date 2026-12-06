import type { OperatorProvider } from './operators.js'
import type { Connection, FareInterval } from './types.js'

type PricedConnection = Connection & { price: number }
type PricedInterval = FareInterval & { price: number }

/** Whether DB names one of this provider's trains anywhere in the connection. */
export const connectionMatchesProvider = (
	connection: Connection,
	provider: OperatorProvider,
): boolean => provider.role !== 'journey-seller' && provider.matchesLeg !== undefined &&
	connection.legs.some(leg => provider.matchesLeg?.(leg) === true)

/** Whether the connection belongs to a provider the traveller switched off. */
export const connectionMatchesHiddenOperator = (
	connection: Connection,
	providers: readonly OperatorProvider[],
	hidden: readonly string[],
): boolean => hidden.length > 0 && providers.some(provider =>
	hidden.includes(provider.id) && connectionMatchesProvider(connection, provider))

const isPricedConnection = (connection: Connection): connection is PricedConnection =>
	typeof connection.price === 'number'

const isPricedInterval = (interval: FareInterval): interval is PricedInterval =>
	interval.price !== null

/** Complete fares win; partial ones only stand in when nothing is complete. */
const cheapestConnection = (connections: readonly Connection[]): PricedConnection | null => {
	const priced = connections.filter(isPricedConnection)
	const complete = priced.filter(connection => !connection.hasPartialPrice)
	const candidates = complete.length > 0 ? complete : priced
	let best: PricedConnection | null = null
	for (const connection of candidates) {
		if (best === null || connection.price < best.price) {
			best = connection
		}
	}
	return best
}

const rebuildInterval = (
	interval: FareInterval,
	providers: readonly OperatorProvider[],
	hidden: readonly string[],
): FareInterval => {
	const connections = interval.connections.filter(connection =>
		!connectionMatchesHiddenOperator(connection, providers, hidden))
	const best = cheapestConnection(connections)
	return {
		...interval,
		connections,
		price: best?.price ?? null,
		partial: best?.hasPartialPrice === true,
		isBest: false,
	}
}

const lowestPrice = (intervals: readonly PricedInterval[]): number | null => {
	let lowest: number | null = null
	for (const interval of intervals) {
		if (lowest === null || interval.price < lowest) {
			lowest = interval.price
		}
	}
	return lowest
}

/**
 * Removes DB-listed trains sold by a hidden provider and rebuilds each headline.
 *
 * DB can return FlixTrain inside its own fare response. A provider switch must
 * therefore filter both the provider adapter and those DB rows. Rebuilding the
 * interval headline is essential: leaving DB's original 9.99 EUR headline
 * behind after its Flix connection was removed would still let that hidden fare
 * price a calendar cell or a background watch.
 */
export const filterHiddenOperatorIntervals = (
	intervals: readonly FareInterval[],
	providers: readonly OperatorProvider[],
	hidden: readonly string[],
): FareInterval[] => {
	if (hidden.length === 0) {
		return [...intervals]
	}

	const rebuilt = intervals.map(interval => rebuildInterval(interval, providers, hidden))
	const priced = rebuilt.filter(isPricedInterval)
	const complete = priced.filter(interval => !interval.partial)
	const bestPrice = lowestPrice(complete.length > 0 ? complete : priced)
	const partialMayWin = complete.length === 0
	return rebuilt.map(interval => ({
		...interval,
		isBest: bestPrice !== null && interval.price === bestPrice &&
			(partialMayWin || !interval.partial),
	}))
}
