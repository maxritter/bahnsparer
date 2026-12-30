import { useCallback, type Dispatch, type SetStateAction } from 'react'
import { buildGrid, gridSpan, scanCalendar, todayInBerlin, windowFloor, type GridSpan } from './lib/calendar.js'
import { createDbApi } from './lib/db-api.js'
import { CACHE_MINUTES, cacheKey, pruneCache, readCache, rememberRoute, writeCache, type FareCache } from './lib/history.js'
import type { createOperators } from './lib/operator-registry.js'
import type { DayViewPreference } from './lib/settings.js'
import type { AppState } from './lib/storage.js'
import { foregroundPool } from './lib/throttle.js'
import type { CalendarCell, FareFilters, FareOptions, Station } from './lib/types.js'
import { userErrorMessage } from './lib/user-error.js'
import { onBlocked, onVendoBlocked, transport } from './App-platform.js'
import {
	cacheableDays, cheapestPrice, extendHorizon, scanDoneStatus,
	searchedLeg, visibleProgress, windowDay, withScannedCell,
	type Direction, type Leg,
} from './App-search.js'
import type { SearchState } from './App-search-state.js'
import { operatorDirectionsOf, runOperatorPass } from './App-search-operators.js'
import { filtersNarrowResults } from './App-status.js'

type Operators = ReturnType<typeof createOperators>

/** Optional overrides for a search started from an existing result. */
export interface SearchRun {
	options?: FareOptions
	/**
	 * Stations the form resolved in the same tap that submitted it: their
	 * state update has not rendered yet, so this closure would still read null.
	 */
	origin?: Station
	destination?: Station
}

/** What a search reads besides its own form state. */
export interface SearchContext {
	search: SearchState
	cache: FareCache
	dayView: DayViewPreference
	compareFirstClass: boolean
	operators: Operators
	cancelComparison: () => void
	applyVisibleCell: (cell: CalendarCell, activeFilters: FareFilters, firstClass: boolean) => CalendarCell
	applyVisibleFilters: (cells: CalendarCell[], activeFilters: FareFilters, firstClass: boolean) => CalendarCell[]
	setAppState: Dispatch<SetStateAction<AppState>>
	setStatus: Dispatch<SetStateAction<string>>
	setError: Dispatch<SetStateAction<string | null>>
}

type SetDirection = Dispatch<SetStateAction<Direction>>

interface ScanLeg {
	from: Station
	to: Station
	span: GridSpan
	set: SetDirection
}

export interface CompletedLeg {
	key: Leg
	from: Station
	to: Station
	cells: CalendarCell[]
}

/** One search's fixed inputs and the facts its legs collect. */
interface ScanRun {
	context: SearchContext
	from: Station
	to: Station
	searchOptions: FareOptions
	signal: { aborted: boolean }
	now: number
	today: string
	legs: ScanLeg[]
	cache: FareCache
	/** Each direction once its DB scan is done, for the operator pass below. */
	completed: CompletedLeg[]
	cheapestByLeg: Record<Leg, number | null>
	priced: number
	errors: unknown[]
	progressByLeg: Partial<Record<Leg, { done: number, total: number }>>
}

/** Let React and the native WebView draw search feedback before network work starts. */
const waitForSearchFeedbackPaint = (): Promise<void> => new Promise(resolve => {
	if (typeof requestAnimationFrame !== 'function') {
		setTimeout(resolve, 0)
		return
	}
	// A promise settles once, so whichever of the paint and the fallback comes
	// second resolves nothing.
	const fallback = setTimeout(resolve, 100)
	requestAnimationFrame(() => requestAnimationFrame(() => {
		clearTimeout(fallback)
		resolve()
	}))
})

const reportProgress = (run: ScanRun, leg: Leg, done: number, total: number): void => {
	run.progressByLeg[leg] = { done, total }
	const next = visibleProgress(run.progressByLeg)
	if (next) {
		run.context.search.setProgress(next)
	}
}

/** Clears the previous answer and claims the scan slot for a new one. */
const beginSearch = (context: SearchContext, run: SearchRun): { aborted: boolean } => {
	const { search } = context
	context.cancelComparison()
	search.abortRef.current.aborted = true
	search.scanningRef.current = true
	search.abortRef.current = { aborted: false }
	search.setScanning(true)
	search.setEditingSearch(true)
	if (run.options) {
		search.setOptions(run.options)
	}
	context.setError(null)
	context.setStatus('')
	search.setOperatorFares({ outbound: {}, inbound: {} })
	// DB's sales window is re-established by this scan's own responses. Keeping
	// the previous route's would cap the Zeitraum choices for a route that has
	// nothing to do with it.
	search.setHorizon(null)
	return search.abortRef.current
}

const scanLegs = (context: SearchContext, from: Station, to: Station, today: string): ScanLeg[] => {
	const { search } = context
	// The horizon caps each leg, so the last bookable day does not spend
	// requests on days DB has not opened for sale. A named travel day is
	// scanned alone - comparing days is what "Ich bin flexibel" is for.
	const outSpan = gridSpan(search.outboundWindow, { today, horizon: search.horizon, contextDays: 0 })
	const legs: ScanLeg[] = [{ from, to, span: outSpan, set: search.setOutbound }]
	// The return leg starts on the outbound's own day, never before it. NOT
	// `outSpan.from`: that is already three days earlier for a named day, so
	// the return's own context spread slipped back past the outbound again -
	// each of those days a request the traveller waits out for a dash.
	if (search.returnTrip) {
		const inSpan = gridSpan(search.inboundWindow, {
			today, horizon: search.horizon, notBefore: windowFloor(search.outboundWindow), contextDays: 0,
		})
		legs.push({ from: to, to: from, span: inSpan, set: search.setInbound })
	}
	return legs
}

const recordSearched = (run: ScanRun): void => {
	const { search, compareFirstClass, dayView } = run.context
	const [outboundLeg, inboundLeg] = run.legs
	search.searchCount.current++
	// A named day has no Tag step; every search opens on its first real
	// unanswered question.
	search.setFlowStep(0)
	search.setSearched({
		id: search.searchCount.current,
		origin: run.from, destination: run.to, altDestination: search.altDestination, options: run.searchOptions,
		compareFirstClass, returnTrip: search.returnTrip, dayView,
		outbound: searchedLeg(outboundLeg.span, search.outboundWindow),
		inbound: inboundLeg ? searchedLeg(inboundLeg.span, search.inboundWindow) : null,
	})
}

/** Only a freshly scanned day is worth storing; a restored one has no connections to summarise. */
const cacheScannedDays = (run: ScanRun, key: string, requested: number, cells: CalendarCell[]): void => {
	// A day restored from the cache would overwrite a good entry with a copy
	// of itself.
	if (requested <= 0) {
		return
	}
	// Prune here as well as at start-up: a long session would otherwise
	// carry expired entries against the route cap all day.
	run.cache = pruneCache(run.cache, run.now, CACHE_MINUTES)
	const days = cacheableDays(cells, run.searchOptions.firstClass)
	if (Object.keys(days).length > 0) {
		run.cache = writeCache(run.cache, key, days, run.now)
	}
}

interface Scanner {
	api: ReturnType<typeof createDbApi>
	pool: ReturnType<typeof foregroundPool>
}

const scanDirection = async (run: ScanRun, direction: ScanLeg, index: number, { api, pool }: Scanner): Promise<void> => {
	const { search, applyVisibleCell, applyVisibleFilters } = run.context
	const leg: Leg = index === 0 ? 'outbound' : 'inbound'
	const span = direction.span
	const visibleCell = (cell: CalendarCell): CalendarCell =>
		applyVisibleCell(cell, search.filtersRef.current, run.searchOptions.firstClass)
	direction.set({
		cells: buildGrid(span.weeks, span.from, {
			until: span.until,
			includeToday: span.from === run.today,
			today: run.today,
		}),
		messages: [],
	})
	const key = cacheKey(direction.from.id, direction.to.id, run.searchOptions)
	const result = await scanCalendar(api, {
		from: direction.from.id,
		to: direction.to.id,
		weeks: span.weeks,
		startDay: span.from,
		untilDay: span.until,
		options: run.searchOptions,
		filters: search.filters,
		// One-way searches use all eight response slots. Round trips give each
		// direction four, while both share one global start rate and AIMD state.
		concurrency: run.legs.length === 1 ? 8 : 4,
		now: new Date(run.now),
		pool,
		priorityDay: windowDay(index === 0 ? search.outboundWindow : search.inboundWindow),
		signal: run.signal,
		cached: readCache(
			run.cache, key, run.now, CACHE_MINUTES,
			filtersNarrowResults(search.filters),
		),
		// Replace only the day that resolved, so every other memoised cell
		// keeps its object identity and skips the re-render.
		onCell: cell => direction.set(withScannedCell(cell, visibleCell)),
		onProgress: (done, total) => reportProgress(run, leg, done, total),
	})
	const shown = applyVisibleFilters(
		result.cells, search.filtersRef.current, run.searchOptions.firstClass,
	)
	direction.set({ cells: shown, messages: result.messages })
	run.completed.push({
		key: leg,
		from: direction.from,
		to: direction.to,
		cells: shown,
	})
	cacheScannedDays(run, key, result.requested, result.cells)

	// A reported horizon only ever moves the ceiling OUT, and a day that
	// is already over is no ceiling at all: one service's planning end
	// must not lock the date controls (user report, 2026-09-08).
	const reported = result.lastBookableDay
	if (reported && reported > todayInBerlin()) {
		search.setHorizon(extendHorizon(reported))
	}
	run.priced += shown.filter(cell => typeof cell.price === 'number').length
	run.errors.push(...result.errors)
	run.cheapestByLeg[leg] = cheapestPrice(shown)
}

const rememberSearchedRoute = (run: ScanRun): void => {
	const { search } = run.context
	run.context.setAppState(previous => ({
		...previous,
		cache: run.cache,
		routes: rememberRoute(
			previous.routes,
			run.from,
			run.to,
			run.now,
			{
				lastCheapest: run.cheapestByLeg.outbound,
				lastSearch: {
					outbound: search.outboundWindow,
					inbound: search.returnTrip ? search.inboundWindow : null,
				},
			},
		),
	}))
}

const scanAndReport = async (run: ScanRun): Promise<void> => {
	const { search, setError, setStatus } = run.context
	recordSearched(run)
	// CapacitorHttp may occupy Android's native UI path while its request is
	// starting. Draw the disabled CTA and loader before that native work.
	await waitForSearchFeedbackPaint()
	// The shared pool must see the first 429. Retrying inside the API client
	// would hide three extra requests from its aggregate pacing and backoff.
	const api = createDbApi({ transport, retries: 0, onBlocked, onVendoBlocked })
	/*
	 * The session's ONE request budget, not a fresh pool per search.
	 *
	 * Its settings and the measurements behind them live with it in
	 * `throttle.ts`. What matters here is that it OUTLIVES this search: DB's
	 * bucket is cumulative, so a pool that forgets the last search's 429s
	 * walks into the same wall at full speed on the next one.
	 */
	const scanner: Scanner = { api, pool: foregroundPool() }
	await Promise.all(run.legs.map((direction, index) => scanDirection(run, direction, index, scanner)))
	rememberSearchedRoute(run)

	const operatorDirections = operatorDirectionsOf(run.completed, run.searchOptions, run.context)
	void runOperatorPass({
		directions: operatorDirections,
		searchOptions: run.searchOptions,
		signal: run.signal,
		priced: run.priced,
		errors: run.errors,
		context: run.context,
	})

	// No day count here. The statistics strip already reports it PER
	// DIRECTION, and summing both legs produced "50 Tage mit Preis" beside a
	// 28-day calendar, which reads as a broken calendar.
	//
	// And nothing about where the prices came from. Whether a day was
	// fetched or read back from the cache is this app's business, not the
	// traveller's - the only thing they can act on is whether prices are
	// there.
	// And no "geladen" line either (2026-09-05 audit, 1b): the calendar or
	// the list IS the answer, a sentence announcing it only pushed it down.
	setStatus(scanDoneStatus({
		priced: run.priced,
		fareUnavailable: run.completed.some(direction => direction.cells.some(cell => cell.fareUnavailable)),
		operatorsPending: operatorDirections.length > 0,
		window: search.outboundWindow,
	}))
	if (run.priced === 0 && operatorDirections.length === 0 && run.errors.length > 0) {
		setError(userErrorMessage(run.errors[0]))
	}
	search.setEditingSearch(false)
}

/** One complete fare-calendar search, from the form's current question. */
export const runSearch = async (context: SearchContext, run: SearchRun = {}): Promise<void> => {
	const { search } = context
	const from = run.origin ?? search.origin
	const to = run.destination ?? search.destination
	if (!from || !to) {
		context.setError('Bitte Start- und Zielbahnhof aus der Liste ausw\u00e4hlen.')
		return
	}
	if (search.scanningRef.current) {
		return
	}
	const searchOptions = run.options ?? search.options
	const signal = beginSearch(context, run)
	const today = todayInBerlin()
	const scan: ScanRun = {
		context, from, to, searchOptions, signal, now: Date.now(), today,
		legs: scanLegs(context, from, to, today),
		cache: context.cache,
		completed: [],
		cheapestByLeg: { outbound: null, inbound: null },
		priced: 0,
		errors: [],
		progressByLeg: {},
	}
	try {
		await scanAndReport(scan)
	} catch (error_) {
		if (!signal.aborted) {
			context.setError(userErrorMessage(error_))
			context.setStatus('')
		}
	} finally {
		search.scanningRef.current = false
		search.setScanning(false)
		search.setProgress(null)
	}
}

/**
 * The search callback, rebuilt whenever anything it asks DB about changes.
 * The context is read only through the values listed below plus stable
 * setters and refs.
 */
export const useSearchRunner = (context: SearchContext) => {
	const { search, cache, dayView, compareFirstClass, applyVisibleCell, applyVisibleFilters, cancelComparison } = context
	const {
		origin, destination, altDestination, outboundWindow, inboundWindow, options, filters, returnTrip, horizon, searched,
	} = search
	return useCallback((run: SearchRun = {}) => runSearch(context, run), [origin, destination, altDestination, outboundWindow, inboundWindow,
		options, compareFirstClass, filters, returnTrip, cache,
		horizon, searched, applyVisibleCell, applyVisibleFilters, dayView, cancelComparison])
}
