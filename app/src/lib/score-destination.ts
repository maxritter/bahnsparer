// Statements about the destination and the trains, beside the reliability
// figure (`score.ts`): arrival lateness and notable cancellation rates.

import type { DelayRecord, DelayTable } from './delay-table.js'
import { arrivalWindowQuantiles, type ArrivalWindowModel } from './score-arrival-models.js'
import { weekendFlag } from './score-trees.js'
import type { ConnectionScore } from './score.js'
import type { Leg } from './types.js'

/** Cancellation rates are stated from this share upward - see `ConnectionScore.cancellations`. */
export const NOTABLE_CANCELLATION_PERCENT = 17

export const minutesBetween = (from: string, to: string): number =>
	(new Date(to).getTime() - new Date(from).getTime()) / 60_000

/** Trains cancelled notably often, at the higher of their two leg-end rates, each named once. */
export const notableCancellations = (legs: Leg[], table: DelayTable): ConnectionScore['cancellations'] => {
	const cancellations: ConnectionScore['cancellations'] = []
	for (const one of legs) {
		const exactRates = [table.lookup(one, 'from'), table.lookup(one, 'to')]
			.filter((record): record is DelayRecord => record?.basis === 'train')
			.map(record => record.cancelledPercent)
		const percent = exactRates.length > 0 ? Math.max(...exactRates) : 0
		if (percent >= NOTABLE_CANCELLATION_PERCENT
			&& !cancellations.some(existing => existing.line === one.line)) {
			cancellations.push({ line: one.line, percent })
		}
	}
	return cancellations
}

type DestinationLateness = Pick<ConnectionScore, 'lateness' | 'arrivalP90Minutes'>

/** The table's own p90, when it spreads at least the punctuality line over the median. */
const tableArrivalP90 = (destination: DelayRecord, punctualUnderMinutes: number): number | null =>
	destination.arrivalP90Minutes - destination.arrivalMedianMinutes >= punctualUnderMinutes
		? destination.arrivalP90Minutes
		: null

export const destinationLateness = (
	last: Leg, table: DelayTable, arrivalWindowModel?: ArrivalWindowModel,
): DestinationLateness => {
	// Lateness is read at the destination and is INDEPENDENT of the score above:
	// a journey whose changes cannot be measured still has a known arrival, so a
	// null reliability does not blank the minutes figure. The two are separate
	// answers to separate questions and fail separately.
	const lateness = table.lateness(last, 'to')
	const destination = table.lookup(last, 'to')
	// The window guard and the spread line are both stated on the interface.
	if (!destination || lateness?.window !== 'season') {
		return { lateness, arrivalP90Minutes: null }
	}
	if (!arrivalWindowModel) {
		return { lateness, arrivalP90Minutes: tableArrivalP90(destination, table.punctualUnderMinutes) }
	}
	const arrival = new Date(last.arrival)
	const { p50, p90 } = arrivalWindowQuantiles(arrivalWindowModel, {
		arrivalPunctual: destination.arrivalPunctualPercent,
		arrivalP90: destination.arrivalP90Minutes,
		cancelled: destination.cancelledPercent,
		hourOfDay: arrival.getHours(),
		isWeekend: weekendFlag(arrival),
		arrivalMedian: destination.arrivalMedianMinutes,
		plannedDuration: minutesBetween(last.departure, last.arrival),
	})
	return {
		lateness: { ...lateness, minutes: Math.round(p50) },
		arrivalP90Minutes: p90 - p50 >= table.punctualUnderMinutes ? Math.round(p90) : null,
	}
}
