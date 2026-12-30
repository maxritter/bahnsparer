import type { DbApi } from './db-api.js'
import { isGermanBahnCard } from './fare-bahncard.js'
import { LONG_DISTANCE_PRODUCTS, type Connection, type DayFares, type FareOptions, type FareFilters } from './types.js'
import { filterConnections } from './filters.js'
import { hasFlixLeg, withoutUnconfirmedFlixPrice } from './flix-db-fares.js'
import { createFareQuery, type FareQuery, type QueryControls } from './first-class-fares-query.js'
import { lowestNumber, resolveVerifiedPrice } from './first-class-fares-offers.js'

export { shareFareLadderCache, invalidateFareLadder, peekFareLadder, cachedFareLadder } from './first-class-fares-quotes.js'

const LONG_DISTANCE_PRODUCT_SET: ReadonlySet<string> = new Set(LONG_DISTANCE_PRODUCTS)

/** Only regional first-class quotes can be supplements to a separate ticket. */
export const needsFirstClassFare = (connection: Connection): boolean =>
	connection.firstClass !== false && !connection.hasPartialPrice &&
	!hasFlixLeg(connection) &&
	!connection.legs.some(leg => LONG_DISTANCE_PRODUCT_SET.has(leg.product))

export const FIRST_CLASS_DAY_REQUESTS = 2
export const FIRST_CLASS_BACKGROUND_REQUESTS = 2

type Interval = DayFares['intervals'][number]
type PricedConnection = Connection & { price: number }

const connectionIdentity = (connection: Connection): string => JSON.stringify([
	connection.refreshToken, connection.departure, connection.arrival, connection.price,
])

const isPricedConnection = (connection: Connection): connection is PricedConnection =>
	typeof connection.price === 'number'

const uncheckedConnection = (connection: Connection): Connection => ({
	...connection, price: null, fareQuotedPrice: connection.price ?? undefined, firstClassFareChecked: true,
})

const verifiedConnection = (connection: Connection, verified: Map<string, Connection>): Connection => {
	if (hasFlixLeg(connection)) {
		return withoutUnconfirmedFlixPrice(connection)
	}
	if (connection.firstClass === false) {
		return { ...connection, price: null, firstClassFareChecked: true }
	}
	if (!needsFirstClassFare(connection)) {
		return { ...connection, firstClassFareChecked: true }
	}
	return verified.get(connectionIdentity(connection)) ?? uncheckedConnection(connection)
}

const applyVerifiedInterval = (interval: Interval, verified: Map<string, Connection>): Interval => {
	const connections = interval.connections.map(connection => verifiedConnection(connection, verified))
	const prices = connections
		.filter(isPricedConnection)
		.filter(connection => !connection.hasPartialPrice)
		.map(connection => connection.price)
	return { ...interval, connections, price: lowestNumber(prices), partial: false, isBest: false }
}

type VerifyControls = {
	maxRequests?: number
	active?: () => boolean
	budget?: { remaining: number }
	schedule?: <T>(request: () => Promise<T>) => Promise<T>
	pace?: () => Promise<void>
	filters?: FareFilters
}

const queryControls = (controls: VerifyControls): QueryControls => ({
	active: controls.active ?? (() => true),
	budget: controls.budget ?? { remaining: controls.maxRequests ?? FIRST_CLASS_DAY_REQUESTS },
	schedule: controls.schedule,
	pace: controls.pace,
})

const pendingConnections = (day: DayFares, filters: FareFilters | undefined): PricedConnection[] => {
	const candidates = filters
		? filterConnections(day.intervals, filters, true)
		: day.intervals.flatMap(interval => interval.connections)
	return candidates
		.filter(isPricedConnection)
		.filter(connection => needsFirstClassFare(connection) && !connection.cancelled)
		.sort((left, right) => left.price - right.price)
}

const verifyConnections = async (
	connections: PricedConnection[], options: FareOptions, query: FareQuery,
): Promise<Map<string, Connection>> => {
	const hasCard = options.travellers.some(traveller => isGermanBahnCard(traveller.bahncard))
	const hasDeutschlandTicket = options.travellers.some(traveller => traveller.deutschlandTicket === true)
	const allowChildOnly = options.travellers.length > 0 &&
		options.travellers.every(traveller => traveller.type === 'KIND' || traveller.type === 'KLEINKIND')
	const verified = new Map<string, Connection>()
	for (const connection of connections) {
		const key = connectionIdentity(connection)
		if (verified.has(key)) {
			continue
		}
		const unknown = uncheckedConnection(connection)
		verified.set(key, unknown)
		const offers = await query(connection, true)
		if (!offers) {
			continue
		}
		const { complete, quotedPrice } = await resolveVerifiedPrice(
			connection.price, offers, hasCard, hasDeutschlandTicket, () => query(connection, false),
			{ allowChildOnly },
		)
		if (complete !== null) {
			verified.set(key, { ...unknown, price: complete, fareQuotedPrice: quotedPrice ?? undefined })
		}
	}
	return verified
}

const hasAnyPrice = (day: DayFares): boolean => day.intervals.some(interval =>
	interval.price !== null || interval.connections.some(connection => connection.price !== null))

/**
 * Never compare an unconfirmed regional supplement as a whole ticket. The
 * bounded recon pass runs inside the caller's existing day-pool slot, without
 * recursively acquiring it. Unchecked journeys stay present with no price.
 */
export const verifyFirstClassDay = async (
	api: DbApi, day: DayFares, options: FareOptions, controls: VerifyControls = {},
): Promise<DayFares> => {
	if (!options.firstClass || options.deutschlandTicketOnly) {
		return day
	}
	const query = createFareQuery(api, options, queryControls(controls))
	const verified = await verifyConnections(pendingConnections(day, controls.filters), options, query)
	const intervals = day.intervals.map(interval => applyVerifiedInterval(interval, verified))
	const best = lowestNumber(intervals.flatMap(interval => (interval.price === null ? [] : [interval.price])))
	return {
		...day,
		firstClassFareChecked: true,
		fareUnavailable: best === null && hasAnyPrice(day),
		intervals: intervals.map(interval => ({ ...interval, isBest: best !== null && interval.price === best })),
	}
}
