import type { DbApi } from './db-api.js'
import type { LaterPages } from './journey-pages.js'
import { berlinOffsetMs, todayInBerlin } from './calendar.js'
import type { Connection, DayFares, FareInterval, FareOptions, FareFilters } from './types.js'
import { FIRST_CLASS_DAY_REQUESTS, verifyFirstClassDay } from './first-class-fares.js'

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

const intervalOf = (connections: Connection[], from: string, isoDay: string): FareInterval => {
	const complete = connections.filter(connection =>
		typeof connection.price === 'number' && !connection.hasPartialPrice)
	const priced = complete.length > 0
		? complete
		: connections.filter(connection => typeof connection.price === 'number')
	const best = priced.reduce<Connection | null>((found, connection) =>
		found === null || (connection.price as number) < (found.price as number) ? connection : found,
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
	from: string,
	to: string,
	isoDay: string,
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
	if (isoDay > today) return verify(await api.bestPriceForDay(from, to, isoDay, options))

	const requestAt = options.arriveBy ? `${isoDay}T23:59:00` : berlinDateTime(now)
	const todayOf = (found: Connection[]): DayFares => {
		const connections = remainingConnections(found, isoDay, now)
		return {
			isoDay,
			fromNow: true,
			intervals: connections.length > 0 ? [intervalOf(connections, requestAt, isoDay)] : [],
			messages: connections.length > 0 ? [] : ['Heute keine buchbare Verbindung mehr.'],
			lastBookableDay: null,
		}
	}
	// Arrive-by searches back from midnight; there is no later page to follow.
	if (options.arriveBy || laterPages === 0 || !onPartial) {
		return verify(todayOf(await api.journeysAt(from, to, requestAt, options)))
	}
	// The day answers with its first hour, like before; the later pages keep
	// arriving through `onPartial`. Waiting for all of them held a fixed-date
	// search for today back about 20 s (Pixel 7a, 2026-09-29).
	return new Promise<DayFares>((resolve, reject) => {
		let answered = false
		let latest: Connection[] = []
		let verification = Promise.resolve()
		const deliver = (day: DayFares): void => {
			if (options.firstClass) {
				verification = verification.then(async () => {
					if (active && !active()) {
						if (!answered) reject(new Error('aborted'))
						return
					}
					const checked = await verify(day, answered)
					if (active && !active()) {
						if (!answered) reject(new Error('aborted'))
						return
					}
					if (answered) onPartial(checked)
					else { answered = true; resolve(checked) }
				}).catch(reject)
				return
			}
			if (answered) {
				onPartial(day)
				return
			}
			answered = true
			resolve(day)
		}
		api.journeysAt(from, to, requestAt, options, {
			laterPages,
			schedule,
			active,
			onPage: found => {
				latest = found
				// Marked as still loading; the final answer below clears it.
				const partial = todayOf(found)
				if (partial.intervals.length > 0) deliver({ ...partial, laterPending: true })
			},
		}).then(found => deliver(todayOf(found)), error => {
			if (!answered) reject(error)
			else deliver(todayOf(latest))
		})
	})
}
