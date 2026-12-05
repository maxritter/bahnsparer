import type { DbApi } from './db-api.js'
import { LONG_DISTANCE_PRODUCTS, type Connection, type DayFares, type FareOffer, type FareOptions, type FareFilters, type Transport } from './types.js'
import { filterConnections } from './filters.js'

/** Only regional first-class quotes can be supplements to a separate ticket. */
export const needsFirstClassFare = (connection: Connection): boolean =>
	connection.firstClass !== false && !connection.hasPartialPrice &&
	!connection.legs.some(leg => LONG_DISTANCE_PRODUCTS.some(product => product === leg.product))

export const FIRST_CLASS_DAY_REQUESTS = 2
export const FIRST_CLASS_BACKGROUND_REQUESTS = 2
const QUOTE_TTL_MS = 5 * 60_000
const MAX_QUOTES = 128
const quotes = new WeakMap<DbApi, Map<string, { at: number, value: Promise<FareOffer[]> }>>()
const transportQuotes = new WeakMap<Transport, Map<string, { at: number, value: Promise<FareOffer[]> }>>()

/** Foreground clients using the same transport share already checked tariffs. */
export const shareFareLadderCache = (api: DbApi, transport: Transport): void => {
	const cache = transportQuotes.get(transport) ?? new Map()
	transportQuotes.set(transport, cache)
	quotes.set(api, cache)
}

const quoteKey = (token: string, at: string, options: FareOptions): string =>
	JSON.stringify([token, at, options])

/** An explicit retry must reach the provider even after an empty cached quote. */
export const invalidateFareLadder = (api: DbApi, token: string, at: string, options: FareOptions): void => {
	quotes.get(api)?.delete(quoteKey(token, at, options))
}

/** Reuse existing proof without spending a request-pool token on a cache hit. */
export const peekFareLadder = (api: DbApi, token: string, at: string, options: FareOptions): Promise<FareOffer[]> | null => {
	const quote = quotes.get(api)?.get(quoteKey(token, at, options))
	const age = quote ? Date.now() - quote.at : null
	return age !== null && age >= 0 && age < QUOTE_TTL_MS ? quote!.value : null
}

/** Per client, party, class and exact journey; failed quotes can be retried. */
export const cachedFareLadder = (
	api: DbApi, token: string, at: string, options: FareOptions,
	request: DbApi['fareLadder'] = api.fareLadder,
): Promise<FareOffer[]> => {
	const cache = quotes.get(api) ?? new Map()
	quotes.set(api, cache)
	const key = quoteKey(token, at, options)
	const previous = cache.get(key)
	const age = previous ? Date.now() - previous.at : null
	if (age !== null && age >= 0 && age < QUOTE_TTL_MS) return previous!.value
	const value = request(token, at, options).catch(error => {
		if (cache.get(key)?.value === value) cache.delete(key)
		throw error
	})
	cache.delete(key)
	cache.set(key, { at: Date.now(), value })
	while (cache.size > MAX_QUOTES) cache.delete(cache.keys().next().value!)
	return value
}

const usableOffers = (offers: FareOffer[], firstClass: boolean, hasCard: boolean): FareOffer[] =>
	offers.filter(offer => offer.firstClass === firstClass && !offer.partial && !offer.isBahnCardOffer &&
		(hasCard || offer.bahncardSaving === null) && Number.isFinite(offer.price) && offer.price >= 0)

const lowestOfferPrice = (offers: FareOffer[]): number | null =>
	offers.reduce<number | null>((best, offer) => (best === null ? offer.price : Math.min(best, offer.price)), null)

const lowestUpgradeOffer = (offers: FareOffer[]): FareOffer | null =>
	offers.reduce<FareOffer | null>((best, offer) => (!best || offer.price < best.price ? offer : best), null)

const connectionIdentity = (connection: Connection): string => JSON.stringify([
	connection.refreshToken, connection.departure, connection.arrival, connection.price,
])

const resolveVerifiedPrice = async (
	connection: Connection,
	offers: FareOffer[],
	hasCard: boolean,
	hasDeutschlandTicket: boolean,
	query: (connection: Connection, firstClass: boolean) => Promise<FareOffer[] | null>,
): Promise<{ complete: number | null, quotedPrice: number | null }> => {
	const fares = usableOffers(offers, true, hasCard)
	let complete = lowestOfferPrice(fares.filter(offer => !offer.requiresSecondClassTicket))
	let quotedPrice = complete ?? connection.price
	const upgrade = lowestUpgradeOffer(fares.filter(offer => offer.requiresSecondClassTicket))
	if (!upgrade || hasDeutschlandTicket) {
		return { complete, quotedPrice }
	}

	// Existing travel passes need confirmed coverage, which the ordinary
	// day quote cannot establish. The opened-day D-Ticket path owns that.
	const included = usableOffers(offers, false, hasCard).filter(offer => !offer.requiresSecondClassTicket)
	const baseOffers = included.length ? included : usableOffers(await query(connection, false) ?? [], false, hasCard)
	const base = lowestOfferPrice(baseOffers.filter(offer => !offer.requiresSecondClassTicket))
	if (base === null) {
		return { complete, quotedPrice }
	}

	const total = Math.round((upgrade.price + base) * 100) / 100
	if (complete === null || total < complete) {
		complete = total
		quotedPrice = upgrade.price
	}
	return { complete, quotedPrice }
}

const applyVerifiedInterval = (
	interval: DayFares['intervals'][number],
	verified: Map<string, Connection>,
): DayFares['intervals'][number] => {
	const connections = interval.connections.map(connection => {
		if (connection.firstClass === false) return { ...connection, price: null, firstClassFareChecked: true }
		if (!needsFirstClassFare(connection)) return { ...connection, firstClassFareChecked: true }
		return verified.get(connectionIdentity(connection)) ?? {
			...connection, price: null, fareQuotedPrice: connection.price ?? undefined, firstClassFareChecked: true,
		}
	})
	const priced = connections.filter(connection => typeof connection.price === 'number' && !connection.hasPartialPrice)
	const price = priced.reduce<number | null>((best, connection) =>
		best === null ? connection.price : Math.min(best, connection.price as number), null)
	return { ...interval, connections, price, partial: false, isBest: false }
}

/**
 * Never compare an unconfirmed regional supplement as a whole ticket. The
 * bounded recon pass runs inside the caller's existing day-pool slot, without
 * recursively acquiring it. Unchecked journeys stay present with no price.
 */
export const verifyFirstClassDay = async (
	api: DbApi, day: DayFares, options: FareOptions,
	{ maxRequests = FIRST_CLASS_DAY_REQUESTS, active = () => true, budget = { remaining: maxRequests }, schedule, pace, filters }: {
		maxRequests?: number
		active?: () => boolean
		budget?: { remaining: number }
		schedule?: <T>(request: () => Promise<T>) => Promise<T>
		pace?: () => Promise<void>
		filters?: FareFilters
	} = {},
): Promise<DayFares> => {
	if (!options.firstClass || options.deutschlandTicketOnly) return day
	const hasCard = options.travellers.some(traveller => traveller.bahncard !== null)
	const hasDeutschlandTicket = options.travellers.some(traveller => traveller.deutschlandTicket === true)
	const query = async (connection: Connection, firstClass: boolean): Promise<FareOffer[] | null> => {
		if (!connection.refreshToken || !active()) return null
		const config = { ...options, firstClass, deutschlandTicketOnly: false }
		const key = quoteKey(connection.refreshToken, connection.departure, config)
		const cached = quotes.get(api)?.get(key)
		const age = cached ? Date.now() - cached.at : null
		const fresh = age !== null && age >= 0 && age < QUOTE_TTL_MS
		if (!fresh) {
			if (budget.remaining <= 0) return null
			budget.remaining--
		}
		try {
			const request = () => cachedFareLadder(api, connection.refreshToken as string, connection.departure, config)
			if (!fresh) {
				if (schedule) return await schedule(request)
				if (pace) await pace()
				if (!active()) return null
			}
			return await request()
		}
		catch (error) {
			if (error instanceof Error && error.name === 'RateLimitError') throw error
			return null
		}
	}
	const pending = (filters ? filterConnections(day.intervals, filters, true) : day.intervals.flatMap(interval => interval.connections))
		.filter(connection => needsFirstClassFare(connection) && connection.price !== null && !connection.cancelled)
		.sort((left, right) => (left.price as number) - (right.price as number))
	const verified = new Map<string, Connection>()
	for (const connection of pending) {
		const key = connectionIdentity(connection)
		if (verified.has(key)) continue
		const unknown: Connection = {
			...connection, price: null, fareQuotedPrice: connection.price ?? undefined,
			firstClassFareChecked: true,
		}
		verified.set(key, unknown)
		const offers = await query(connection, true)
		if (!offers) continue
		const { complete, quotedPrice } = await resolveVerifiedPrice(
			connection, offers, hasCard, hasDeutschlandTicket, query,
		)
		if (complete !== null) verified.set(key, { ...unknown, price: complete, fareQuotedPrice: quotedPrice ?? undefined })
	}
	const intervals = day.intervals.map(interval => applyVerifiedInterval(interval, verified))
	const best = intervals.reduce<number | null>((low, interval) => interval.price === null
		? low : low === null ? interval.price : Math.min(low, interval.price), null)
	return {
		...day,
		firstClassFareChecked: true,
		fareUnavailable: best === null && day.intervals.some(interval =>
			interval.price !== null || interval.connections.some(connection => connection.price !== null)),
		intervals: intervals.map(interval => ({ ...interval, isBest: best !== null && interval.price === best })),
	}
}
