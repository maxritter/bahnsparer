import type { ComparisonRange } from '../lib/day-view.js'
import type { OperatorTrip } from '../lib/operators.js'
import type { CalendarCell, Station } from '../lib/types.js'

export type LegKey = 'outbound' | 'inbound'

/** One direction as the flow sees it: its route, its grid, its messages. */
export interface FlowLeg {
	key: LegKey
	origin: Station
	destination: Station
	cells: CalendarCell[]
	/** DB's own explanations for this direction, which differ per leg. */
	messages: string[]
	/** The travel day this leg was about, for a "Fester Termin" search. */
	namedDay?: string
	/** Days that already carry a watch of their own on this leg's route. */
	watchedDays: Set<string>
	/**
	 * The same leg to or from the SECOND station the traveller named.
	 *
	 * Absent for the overwhelming majority of searches. Present, the day's list
	 * spends one request on it and offers its cheapest connection as one row -
	 * the calendar is deliberately NOT scanned twice (bahnsparer-db-api.md).
	 */
	alternative?: { origin: Station, destination: Station }
	/**
	 * The cheapest complete independently discovered fare for each day, but
	 * only when it beats DB or DB has no complete fare.
	 */
	operatorFares?: Record<string, OperatorTrip>
	/** Search-local day comparison state; absent for old/fixed-date callers. */
	range?: ComparisonRange
	weekdays?: readonly number[]
}

/** What one flow step asks: a travel day, its trains, or the final overview. */
export interface FlowStepRef {
	kind: 'day' | 'zug' | 'summary'
	legIndex: number
}

/**
 * The step list for a search: unanswered Tag questions, Zug per leg, summary.
 *
 * Exported so the app can map the compact rail onto the flow's finer leg steps.
 * The rail shows "Tag" once when at least one leg still has a day question.
 */
export const flowStepsOf = (legCount: number, namedDays: readonly boolean[] = []): FlowStepRef[] => [
	...Array.from({ length: legCount }, (_, index) => [
		...(namedDays[index] ? [] : [{ kind: 'day' as const, legIndex: index }]),
		{ kind: 'zug' as const, legIndex: index },
	]).flat(),
	{ kind: 'summary' as const, legIndex: legCount - 1 },
]

const STAGE_OF_KIND: Record<FlowStepRef['kind'], 1 | 2 | 3> = { day: 1, zug: 2, summary: 3 }

/** The rail stage (1 Tag, 2 Zug, 3 Buchen) a flow step belongs to. */
export const stageOfStep = (ref: FlowStepRef): 1 | 2 | 3 => STAGE_OF_KIND[ref.kind]
