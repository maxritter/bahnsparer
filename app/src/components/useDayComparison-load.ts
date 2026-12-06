import { daysBetween, scanCalendar, todayInBerlin, weekdayIndex, type ScanResult } from '../lib/calendar.js'
import { comparisonExtensions, missingComparisonDays, prepareComparisonCells, type ComparisonRange } from '../lib/day-view.js'
import { cacheKey, CACHE_MINUTES, readCache } from '../lib/history.js'
import { foregroundPool } from '../lib/throttle.js'
import { hasActiveFilters, type CalendarCell, type FareFilters } from '../lib/types.js'
import { scanProviderDays } from './useDayComparison-providers.js'
import {
	isLoading,
	settlePending,
	withLegStatus,
	type ComparisonLeg,
	type ComparisonLoadStatus,
	type ComparisonRefs,
	type Direction,
	type LoadPlan,
	type LoadRun,
	type RunningLoad,
} from './useDayComparison-session.js'

/** The extension is the current end or one of the offered ones. */
const offersUntil = (range: ComparisonRange, until: string, horizon: string | null): boolean =>
	until === range.until || comparisonExtensions(range, horizon).some(choice => choice.until === until)

const planLoad = (refs: ComparisonRefs, leg: ComparisonLeg, until: string, minDay?: string): LoadPlan | null => {
	const input = refs.latest.current
	const query = input.query
	const currentRange = refs.state.current.ranges[leg]
	if (!query || !currentRange || query[leg]?.day || isLoading(refs.running.current)) {
		return null
	}
	if (!offersUntil(currentRange, until, input.horizon)) {
		return null
	}
	const range = { ...currentRange, until }
	const { active } = refs.state.current
	const weekdays = active.weekdays[leg]
	const today = todayInBerlin()
	const days = missingComparisonDays(input.directions[leg].cells, range, weekdays, { today, horizon: input.horizon, minDay })
	const providerDays = [...new Set([...days, ...(active.status[leg]?.retryProviderDays ?? [])])]
	return { leg, input, query, range, weekdays, today, days, providerDays }
}

const startRun = (refs: ComparisonRefs, plan: LoadPlan): LoadRun => {
	const { leg, query, days, input } = plan
	const signal: RunningLoad = { aborted: false, leg, days, id: query.id }
	refs.running.current = signal
	const valid = (): boolean => !signal.aborted && refs.latest.current.query?.id === query.id
	const patchStatus = (patch: Partial<ComparisonLoadStatus>): void => {
		if (!valid()) {
			return
		}
		refs.setSession(current => withLegStatus(current, leg, {
			busy: false, done: 0, total: days.length, error: null, ...current.status[leg], ...patch,
		}))
	}
	const outbound = leg === 'outbound'
	return {
		...plan,
		refs,
		signal,
		from: outbound ? query.origin : query.destination,
		to: outbound ? query.destination : query.origin,
		now: Date.now(),
		valid,
		patchStatus,
		setDirection: input.setDirection[leg],
	}
}

/** Shows the extended range and marks every day about to be asked as pending. */
const markPending = (refs: ComparisonRefs, plan: LoadPlan): void => {
	const { leg, range, days, today } = plan
	refs.setSession(current => withLegStatus(
		{ ...current, ranges: { ...current.ranges, [leg]: range } },
		leg,
		{ busy: true, done: 0, total: days.length, error: null },
	))
	plan.input.setDirection[leg](previous => ({
		...previous,
		cells: prepareComparisonCells(previous.cells, range, today).map(cell => (days.includes(cell.isoDay)
			? { ...cell, pending: true, failed: false }
			: cell)),
	}))
}

const applyFresh = (run: LoadRun, fresh: CalendarCell): CalendarCell =>
	run.refs.latest.current.applyCell(fresh, run.query.options.firstClass)

const replaceCell = (run: LoadRun, fresh: CalendarCell) => (previous: Direction): Direction => ({
	...previous,
	cells: previous.cells.map(old => (old.isoDay === fresh.isoDay ? applyFresh(run, fresh) : old)),
})

const narrowsFares = (filters: FareFilters): boolean =>
	hasActiveFilters(filters) || filters.hiddenOperators.length > 0

const scanDbDays = async (run: LoadRun, key: string): Promise<ScanResult> => {
	const { input, query, range, weekdays, days, signal, now } = run
	return scanCalendar(input.api, {
		from: run.from.id, to: run.to.id, options: query.options, filters: input.filters,
		startDay: range.from, untilDay: range.until,
		weeks: Math.ceil((weekdayIndex(range.from) + daysBetween(range.from, range.until) + 1) / 7),
		onlyDays: days, weekdays, signal, pool: foregroundPool(), concurrency: 2,
		now: new Date(now), cached: readCache(input.cache, key, now, CACHE_MINUTES, narrowsFares(input.filters)),
		onCell: cell => {
			if (!run.valid() || !days.includes(cell.isoDay)) {
				return
			}
			run.setDirection(replaceCell(run, cell))
		},
		onProgress: (done, total) => run.patchStatus({ done, total }),
	})
}

/** Writes the requested days DB answered into the calendar and cache; returns them by day. */
const applyDbResult = (run: LoadRun, key: string, result: ScanResult): Map<string, CalendarCell> => {
	const requested = result.cells.filter(cell => run.days.includes(cell.isoDay))
	const returned = new Map(requested.map(cell => [cell.isoDay, cell]))
	run.setDirection(previous => ({
		cells: previous.cells.map(cell => {
			const fresh = returned.get(cell.isoDay)
			return fresh ? applyFresh(run, fresh) : cell
		}),
		messages: [...new Set([...previous.messages, ...result.messages])],
	}))
	run.input.onCache(key, requested, run.now)
	if (result.errors.length) {
		run.patchStatus({ error: 'Einige Tagespreise konnten nicht geladen werden.' })
	}
	return returned
}

/** Loads the missing days of one leg up to `until`, from DB first and then the other operators. */
export const loadComparison = async (
	refs: ComparisonRefs,
	leg: ComparisonLeg,
	until: string,
	minDay?: string,
): Promise<void> => {
	const plan = planLoad(refs, leg, until, minDay)
	if (!plan) {
		return
	}
	const run = startRun(refs, plan)
	markPending(refs, plan)
	try {
		const key = cacheKey(run.from.id, run.to.id, run.query.options)
		const result = await scanDbDays(run, key)
		if (!run.valid()) {
			return
		}
		const returned = applyDbResult(run, key, result)
		await scanProviderDays(run, returned)
	} catch {
		if (run.valid()) {
			run.setDirection(settlePending(run.days, { pending: false, failed: true }))
			run.patchStatus({ error: 'Die Tagespreise konnten nicht geladen werden.' })
		}
	} finally {
		run.patchStatus({ busy: false })
		if (refs.running.current === run.signal) {
			refs.running.current = null
		}
	}
}
