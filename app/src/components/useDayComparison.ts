import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { ALL_WEEKDAYS, daysBetween, scanCalendar, todayInBerlin, weekdayIndex } from '../lib/calendar.js'
import { comparisonExtensions, missingComparisonDays, prepareComparisonCells, type ComparisonRange } from '../lib/day-view.js'
import { cacheKey, CACHE_MINUTES, readCache, type FareCache } from '../lib/history.js'
import { activeOperators, scanOperatorDays } from '../lib/operator-registry.js'
import { operatorTripEndpointMatch, type OperatorProvider, type OperatorTrip } from '../lib/operators.js'
import { foregroundPool } from '../lib/throttle.js'
import { hasActiveFilters, hasDeutschlandTicket, type CalendarCell, type FareFilters, type FareOptions, type Station } from '../lib/types.js'
import type { DbApi } from '../lib/db-api.js'

export type ComparisonLeg = 'outbound' | 'inbound'
export interface ComparisonLoadStatus {
	busy: boolean
	done: number
	total: number
	error: string | null
	retryProviderDays?: string[]
}
interface Direction { cells: CalendarCell[], messages: string[] }
interface Query {
	id: number
	origin: Station
	destination: Station
	options: FareOptions
	outbound: { span: ComparisonRange, day?: string }
	inbound: { span: ComparisonRange, day?: string } | null
}
interface Session {
	id: number | null
	weekdays: Record<ComparisonLeg, readonly number[]>
	ranges: Partial<Record<ComparisonLeg, ComparisonRange>>
	status: Partial<Record<ComparisonLeg, ComparisonLoadStatus>>
}
const initial = (id: number | null): Session => ({
	id, weekdays: { outbound: ALL_WEEKDAYS, inbound: ALL_WEEKDAYS }, ranges: {}, status: {},
})

/** Search-local additions; no setting, initial search input or background budget is changed. */
export const useDayComparison = (props: {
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
	onProvider: (leg: ComparisonLeg, day: string, trip: OperatorTrip) => void
}) => {
	const [session, setSession] = useState<Session>(() => initial(props.query?.id ?? null))
	const latest = useRef(props)
	latest.current = props
	const running = useRef<{ aborted: boolean, leg: ComparisonLeg, days: string[], id: number } | null>(null)
	const id = props.query?.id ?? null
	const active = session.id === id ? session : initial(id)
	useEffect(() => {
		if (running.current) running.current.aborted = true
		setSession(initial(id))
		return () => { if (running.current) running.current.aborted = true }
	}, [id])
	const ranges = useMemo(() => ({
		outbound: active.ranges.outbound ?? props.query?.outbound.span,
		inbound: active.ranges.inbound ?? props.query?.inbound?.span,
	}), [active.ranges, props.query])
	const stateRef = useRef({ active, ranges })
	stateRef.current = { active, ranges }
	const cancel = useCallback(() => {
		const request = running.current
		if (!request) return
		request.aborted = true
		running.current = null
		if (latest.current.query?.id !== request.id) return
		setSession(current => ({ ...current, status: { ...current.status,
			[request.leg]: { busy: false, done: 0, total: 0, error: null },
		} }))
		latest.current.setDirection[request.leg](previous => ({ ...previous, cells: previous.cells.map(cell =>
			request.days.includes(cell.isoDay) && cell.pending ? { ...cell, pending: false } : cell) }))
	}, [])
	const setWeekdays = useCallback((leg: ComparisonLeg, weekdays: readonly number[]) => {
		const clean = ALL_WEEKDAYS.filter(day => weekdays.includes(day))
		if (clean.length === 0 || (running.current && !running.current.aborted)) return
		setSession(current => ({ ...current, weekdays: { ...current.weekdays, [leg]: clean } }))
	}, [])
	const load = useCallback(async (leg: ComparisonLeg, until: string, minDay?: string): Promise<void> => {
		const input = latest.current
		const query = input.query
		const currentRange = stateRef.current.ranges[leg]
		if (!query || !currentRange || query[leg]?.day || (running.current && !running.current.aborted)) return
		const choices = comparisonExtensions(currentRange, input.horizon)
		if (until !== currentRange.until && !choices.some(choice => choice.until === until)) return
		const range = { ...currentRange, until }
		const weekdays = stateRef.current.active.weekdays[leg]
		const today = todayInBerlin()
		const days = missingComparisonDays(input.directions[leg].cells, range, weekdays, today, input.horizon, minDay)
		const providerDays = [...new Set([...days, ...(stateRef.current.active.status[leg]?.retryProviderDays ?? [])])]
		const signal = { aborted: false, leg, days, id: query.id }
		running.current = signal
		const valid = (): boolean => !signal.aborted && latest.current.query?.id === query.id
		const patchStatus = (patch: Partial<ComparisonLoadStatus>): void => {
			if (!valid()) return
			setSession(current => ({ ...current, status: { ...current.status,
				[leg]: { busy: false, done: 0, total: days.length, error: null, ...current.status[leg], ...patch },
			} }))
		}
		setSession(current => ({ ...current, ranges: { ...current.ranges, [leg]: range }, status: {
			...current.status, [leg]: { busy: true, done: 0, total: days.length, error: null },
		} }))
		input.setDirection[leg](previous => ({ ...previous,
			cells: prepareComparisonCells(previous.cells, range, today).map(cell => days.includes(cell.isoDay)
				? { ...cell, pending: true, failed: false } : cell),
		}))
		const from = leg === 'outbound' ? query.origin : query.destination
		const to = leg === 'outbound' ? query.destination : query.origin
		const now = Date.now()
		try {
			const key = cacheKey(from.id, to.id, query.options)
			const result = await scanCalendar(input.api, {
				from: from.id, to: to.id, options: query.options, filters: input.filters,
				startDay: range.from, untilDay: range.until,
				weeks: Math.ceil((weekdayIndex(range.from) + daysBetween(range.from, range.until) + 1) / 7),
				onlyDays: days, weekdays, signal, pool: foregroundPool(), concurrency: 2,
				now: new Date(now), cached: readCache(input.cache, key, now, CACHE_MINUTES,
					hasActiveFilters(input.filters) || input.filters.hiddenOperators.length > 0),
				onCell: cell => {
					if (!valid() || !days.includes(cell.isoDay)) return
					input.setDirection[leg](previous => ({ ...previous, cells: previous.cells.map(old => old.isoDay === cell.isoDay
						? latest.current.applyCell(cell, query.options.firstClass) : old) }))
				},
				onProgress: (done, total) => patchStatus({ done, total }),
			})
			if (!valid()) return
			const returned = new Map(result.cells.filter(cell => days.includes(cell.isoDay)).map(cell => [cell.isoDay, cell]))
			input.setDirection[leg](previous => ({
				cells: previous.cells.map(cell => returned.has(cell.isoDay)
					? latest.current.applyCell(returned.get(cell.isoDay)!, query.options.firstClass) : cell),
				messages: [...new Set([...previous.messages, ...result.messages])],
			}))
			input.onCache(key, result.cells.filter(cell => days.includes(cell.isoDay)), now)
			if (result.errors.length) patchStatus({ error: 'Einige Tagespreise konnten nicht geladen werden.' })
			if (!hasDeutschlandTicket(query.options.travellers) && providerDays.length > 0) {
				const providers = activeOperators(input.operators, from, to, query.options, input.filters.hiddenOperators, 'calendar')
				const failedDays = new Set<string>()
				try {
					await scanOperatorDays(providers, providerDays, query.options, { signal,
						accept: trip => operatorTripEndpointMatch(trip, from, to).comparable,
						onFailure: day => { if (valid()) failedDays.add(day) },
						onDay: (day, trip) => {
							if (!valid()) return
							const db = returned.get(day) ?? input.directions[leg].cells.find(cell => cell.isoDay === day)
							if (typeof db?.price === 'number' && !db.partial && db.price <= trip.price) return
							input.onProvider(leg, day, trip)
						},
					})
					if (failedDays.size) patchStatus({ error: 'Einige Preise weiterer Bahnen konnten nicht geladen werden.', retryProviderDays: [...failedDays] })
				} catch {
					if (valid()) patchStatus({ error: 'Einige Preise weiterer Bahnen konnten nicht geladen werden.', retryProviderDays: providerDays })
				}
			}
		} catch {
			if (valid()) {
				input.setDirection[leg](previous => ({ ...previous, cells: previous.cells.map(cell =>
					days.includes(cell.isoDay) && cell.pending ? { ...cell, pending: false, failed: true } : cell) }))
				patchStatus({ error: 'Die Tagespreise konnten nicht geladen werden.' })
			}
		} finally {
			patchStatus({ busy: false })
			if (running.current === signal) running.current = null
		}
	}, [])
	return { ranges, weekdays: active.weekdays, status: active.status, setWeekdays, load, cancel,
		busy: Object.values(active.status).some(status => status.busy) }
}
