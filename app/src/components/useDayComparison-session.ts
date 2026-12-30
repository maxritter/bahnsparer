import type { Dispatch, SetStateAction } from 'react'
import { ALL_WEEKDAYS } from '../lib/calendar.js'
import type { ComparisonRange } from '../lib/day-view.js'
import type { FareCache } from '../lib/history.js'
import type { OperatorProvider, OperatorTrip } from '../lib/operators.js'
import type { CalendarCell, FareFilters, FareOptions, Station } from '../lib/types.js'
import type { DbApi } from '../lib/db-api.js'

export type ComparisonLeg = 'outbound' | 'inbound'
export interface ComparisonLoadStatus {
	busy: boolean
	done: number
	total: number
	error: string | null
	retryProviderDays?: string[]
}
export interface Direction { cells: CalendarCell[], messages: string[] }
export interface Query {
	id: number
	origin: Station
	destination: Station
	options: FareOptions
	outbound: { span: ComparisonRange, day?: string }
	inbound: { span: ComparisonRange, day?: string } | null
}
export interface Session {
	id: number | null
	weekdays: Record<ComparisonLeg, readonly number[]>
	ranges: Partial<Record<ComparisonLeg, ComparisonRange>>
	status: Partial<Record<ComparisonLeg, ComparisonLoadStatus>>
}
export const initial = (id: number | null): Session => ({
	id, weekdays: { outbound: ALL_WEEKDAYS, inbound: ALL_WEEKDAYS }, ranges: {}, status: {},
})

export interface DayComparisonInput {
	query: Query | null
	directions: Record<ComparisonLeg, Direction>
	setDirection: Record<ComparisonLeg, Dispatch<SetStateAction<Direction>>>
	api: DbApi
	operators: OperatorProvider[]
	filters: FareFilters
	cache: FareCache
	horizon: string | null
	applyCell: (cell: CalendarCell, firstClass: boolean) => CalendarCell
	onCache: (key: string, cells: CalendarCell[], at: number) => void
	onProvider: (leg: ComparisonLeg, day: string, trips: readonly OperatorTrip[], providerId?: string) => void
}

export interface RunningLoad { aborted: boolean, leg: ComparisonLeg, days: string[], id: number }

export type ComparisonRanges = Record<ComparisonLeg, ComparisonRange | undefined>

/** The hook's refs and setter that a load or a cancel reads and writes. */
export interface ComparisonRefs {
	latest: { current: DayComparisonInput }
	state: { current: { active: Session, ranges: ComparisonRanges } }
	running: { current: RunningLoad | null }
	setSession: Dispatch<SetStateAction<Session>>
}

/** A load that has started and not been aborted yet. */
export const isLoading = (running: RunningLoad | null): boolean => running !== null && !running.aborted

export const abortRunning = (running: { current: RunningLoad | null }): void => {
	if (running.current) {
		running.current.aborted = true
	}
}

export const withLegStatus = (current: Session, leg: ComparisonLeg, status: ComparisonLoadStatus): Session => ({
	...current,
	status: { ...current.status, [leg]: status },
})

/** Applies a patch to the requested days that are still marked pending. */
export const settlePending = (days: string[], patch: Partial<CalendarCell>) => (previous: Direction): Direction => ({
	...previous,
	cells: previous.cells.map(cell => (days.includes(cell.isoDay) && cell.pending ? { ...cell, ...patch } : cell)),
})

/** Stops the running load and releases its pending days, unless the search moved on meanwhile. */
export const cancelComparison = (refs: ComparisonRefs): void => {
	const request = refs.running.current
	if (!request) {
		return
	}
	request.aborted = true
	refs.running.current = null
	if (refs.latest.current.query?.id !== request.id) {
		return
	}
	refs.setSession(current => withLegStatus(current, request.leg, { busy: false, done: 0, total: 0, error: null }))
	refs.latest.current.setDirection[request.leg](settlePending(request.days, { pending: false }))
}

export interface LoadPlan {
	leg: ComparisonLeg
	input: DayComparisonInput
	query: Query
	range: ComparisonRange
	weekdays: readonly number[]
	today: string
	days: string[]
	providerDays: string[]
}

export interface LoadRun extends LoadPlan {
	refs: ComparisonRefs
	signal: RunningLoad
	from: Station
	to: Station
	now: number
	/** Still the running load of the current search. */
	valid: () => boolean
	patchStatus: (patch: Partial<ComparisonLoadStatus>) => void
	setDirection: Dispatch<SetStateAction<Direction>>
}
