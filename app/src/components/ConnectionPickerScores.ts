import { useMemo } from 'react'
import { legTransferProbabilities, scoreConnection, type ConnectionScore } from '../lib/score.js'
import type { Connection, FareInterval } from '../lib/types.js'
import { weakestLeg } from './ConnectionRow.js'
import { weakestTransfer } from './ConnectionPickerDays.js'
import { useScoreSource } from './TripPanels.js'

type ScoreSource = ReturnType<typeof useScoreSource>

export interface PickerScores {
	delays: ScoreSource['table']
	model: ScoreSource['model']
	fastest: number | undefined
	punctualOf: (connection: Connection) => ReturnType<typeof weakestLeg>
	scoreOf: (connection: Connection) => ConnectionScore | null
	scoreValueOf: (connection: Connection) => number | null
	transferValueOf: (connection: Connection) => number | null
}

/** Caches one value per connection, so comparators and predicates evaluate each once. */
const cachedPer = <T extends object | number | null>(compute: (connection: Connection) => T): ((connection: Connection) => T) => {
	const cache = new WeakMap<Connection, T>()
	return (connection: Connection): T => {
		const hit = cache.get(connection)
		if (hit !== undefined) {
			return hit
		}
		const value = compute(connection)
		cache.set(connection, value)
		return value
	}
}

/** The shortest positive duration on offer, or undefined on an empty day. */
const fastestOf = (intervals: FareInterval[]): number | undefined => {
	const durations = intervals
		.flatMap(interval => interval.connections)
		.map(connection => connection.durationMs)
		.filter(duration => duration > 0)
	return durations.length ? Math.min(...durations) : undefined
}

/** Reliability, punctuality and transfer figures for the opened day, each derived once. */
export const useConnectionScores = (intervals: FareInterval[], firstClass: boolean | undefined): PickerScores => {
	const { table: delays, model, arrivalWindowModel } = useScoreSource()

	// The shortest journey offered this day, which the comfort score's Reisezeit
	// term is measured against. Against the day's own best rather than against
	// the clock: four hours is a good Berlin-Muenchen and a terrible
	// Berlin-Potsdam, and only the day's list knows which this is.
	const fastest = useMemo(() => fastestOf(intervals), [intervals])

	// One lookup, shared by the filter, the sort and the rows, so the three can
	// never disagree about how punctual a connection is. It is `weakestLeg`
	// itself rather than a copy of it: the same figure used to be derived in two
	// places, and two derivations of one number drift.
	const punctualOf = useMemo(
		() => (connection: Connection) => weakestLeg(connection, delays),
		[delays],
	)

	// The scores, once per CONNECTION, not once per call. The score sort and the
	// minScore filter both call this inside comparators and predicates, so
	// without the cache one render evaluates the tree model O(n log n) times -
	// invisible on a laptop, a visible stall on an older phone. The WeakMap
	// lives inside the memo, so any change to the table, the model or the list
	// context drops the whole cache with the closure.
	const scoreOf = useMemo(
		() => {
			if (!delays || !model) {
				return (): ConnectionScore | null => null
			}
			return cachedPer(connection => scoreConnection(connection, delays, model, arrivalWindowModel ?? undefined))
		},
		[delays, model, arrivalWindowModel, firstClass, fastest],
	)

	const scoreValueOf = useMemo(
		() => (connection: Connection): number | null => scoreOf(connection)?.reliability ?? null,
		[scoreOf],
	)
	const transferValueOf = useMemo(
		() => {
			const transfer = delays && model
				? cachedPer(connection => weakestTransfer(legTransferProbabilities(connection.legs, delays, model)))
				: null
			return (connection: Connection): number | null => {
				if (connection.changes === 0) {
					return 1
				}
				return transfer ? transfer(connection) : null
			}
		},
		[delays, model],
	)

	return { delays, model, fastest, punctualOf, scoreOf, scoreValueOf, transferValueOf }
}
