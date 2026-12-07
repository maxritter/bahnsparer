import type { Connection, FareInterval, Leg } from './types.js'

const FLIX_TRAIN_CODE = /\bflx(?:train)?\b/i

export const isFlixLeg = (leg: Leg): boolean =>
	FLIX_TRAIN_CODE.test(leg.line) || FLIX_TRAIN_CODE.test(leg.category ?? '') || /flix/i.test(leg.operator ?? '')

export const hasFlixLeg = (connection: Connection): boolean => connection.legs.some(isFlixLeg)

/** DB timetable prices do not say what each ticket covers or whether it can be sold. */
export const withoutUnconfirmedFlixPrice = (connection: Connection): Connection =>
	connection.price !== null && hasFlixLeg(connection)
		? { ...connection, price: null, fareQuotedPrice: connection.price }
		: connection

export const withoutUnconfirmedFlixHeadlines = (intervals: FareInterval[]): FareInterval[] => {
	if (!intervals.some(interval => interval.connections.some(hasFlixLeg))) {
		return intervals
	}
	const eligible = intervals.map(interval => {
		if (!interval.connections.some(hasFlixLeg)) {
			return interval
		}
		const connections = interval.connections.map(withoutUnconfirmedFlixPrice)
		const complete = connections.reduce<number | null>((best, row) =>
			row.cancelled || row.hasPartialPrice || row.price === null
				? best : best === null ? row.price : Math.min(best, row.price), null)
		return { ...interval, connections, price: complete, partial: false }
	})
	const preferred = eligible.filter(interval => !interval.partial && interval.price !== null)
	const best = Math.min(...(preferred.length > 0 ? preferred : eligible).map(i => i.price ?? Infinity))
	return eligible.map(interval => ({
		...interval,
		isBest: interval.price === best && (preferred.length === 0 || !interval.partial),
	}))
}
