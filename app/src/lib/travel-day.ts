import type { DbApi } from './db-api.js'
import type { LaterPages } from './journey-pages.js'
import { berlinOffsetMs, todayInBerlin } from './calendar.js'
import type { Connection, DayFares, FareInterval, FareOptions, FareFilters } from './types.js'
import { FIRST_CLASS_DAY_REQUESTS, verifyFirstClassDay } from './first-class-fares.js'
import { streamToday } from './travel-day-stream.js'

const berlinDateTime = (now: Date): string =>
	new Date(now.getTime() + berlinOffsetMs(now)).toISOString().slice(0, 19)

const berlinDayOf = (instant: string): string => {
	const parsed = new Date(instant)
	return Number.isNaN(parsed.getTime()) ? instant.slice(0, 10) : todayInBerlin(parsed)
}

const remainingConnections = (connections: Connection[], isoDay: string, now: Date): Connection[] =>
	connections.filter(connection => {
		const departure = Date.parse(connection.departure)
		return berlinDayOf(connection.departure) === isoDay &&
			Number.isFinite(departure) && departure >= now.getTime() && !connection.cancelled
	})

type PricedConnection = Connection & { price: number }

const hasPrice = (connection: Connection): connection is PricedConnection => typeof connection.price === 'number'

const intervalOf = (connections: Connection[], from: string, isoDay: string): FareInterval => {
	const withPrice = connections.filter(hasPrice)
	const complete = withPrice.filter(connection => !connection.hasPartialPrice)
	const priced = complete.length > 0 ? complete : withPrice
	const best = priced.reduce<PricedConnection | null>((found, connection) =>
		found === null || connection.price < found.price ? connection : found,
		null,
	)
	return {
		from,
		to: `${isoDay}T23:59:59`,
		price: best?.price ?? null,
		isBest: true,
		partial: best?.hasPartialPrice === true,
		connections,
	}
}

const todayFares = (connections: Connection[], requestAt: string, isoDay: string): DayFares => ({
	isoDay,
	fromNow: true,
	intervals: connections.length > 0 ? [intervalOf(connections, requestAt, isoDay)] : [],
	messages: connections.length > 0 ? [] : ['Heute keine buchbare Verbindung mehr.'],
	lastBookableDay: null,
})

/**
 * Later `fahrplan` pages an opened TODAY may spend: about twelve hours of
 * departures. The day's whole-day endpoint answers "Preisauskunft nicht
 * moeglich" for today, so this is the only way to list its afternoon.
 */
export const TODAY_LATER_PAGES = 12

/**
 * Price one travel day through the endpoint that can answer it.
 *
 * `laterPages` only affects today. The Background Runner leaves it at 0: a
 * watch keeps its one request per day. `onPartial` receives today as it grows,
 * page by page, before the final answer.
 */
export const fareForTravelDay = async (
	api: DbApi,
	{ from, to, isoDay }: { from: string, to: string, isoDay: string },
	options: FareOptions,
	now: Date = new Date(),
	{ laterPages = 0, onPartial, schedule, active, maxFareRequests, paceFareRequest, filters }: Pick<LaterPages, 'laterPages' | 'schedule' | 'active'> & {
		onPartial?: (day: DayFares) => void
		maxFareRequests?: number
		paceFareRequest?: () => Promise<void>
		filters?: FareFilters
	} = {},
): Promise<DayFares> => {
	const today = todayInBerlin(now)
	if (isoDay < today) {
		return { isoDay, intervals: [], messages: [], lastBookableDay: null }
	}
	const budget = { remaining: maxFareRequests ?? FIRST_CLASS_DAY_REQUESTS }
	const verify = (day: DayFares, afterInitial = false): Promise<DayFares> => verifyFirstClassDay(api, day, options, {
		maxRequests: maxFareRequests, active, budget, schedule: afterInitial ? schedule : undefined,
		pace: afterInitial ? undefined : paceFareRequest, filters,
	})
	if (isoDay > today) {
		return verify(await api.bestPriceForDay(from, to, isoDay, options))
	}

	const requestAt = options.arriveBy ? `${isoDay}T23:59:00` : berlinDateTime(now)
	const todayOf = (found: Connection[]): DayFares => todayFares(remainingConnections(found, isoDay, now), requestAt, isoDay)
	// Arrive-by searches back from midnight; there is no later page to follow.
	if (options.arriveBy || laterPages === 0 || !onPartial) {
		return verify(todayOf(await api.journeysAt(from, to, requestAt, options)))
	}
	return streamToday({
		api, from, to, requestAt, options, laterPages, schedule, active, onPartial, verify, todayOf,
	})
}
