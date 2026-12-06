import { runPool, type RequestPool } from './throttle.js'
import type { DbApi } from './db-api.js'
import type { CachedDay } from './history.js'
import { fareForTravelDay, TODAY_LATER_PAGES } from './travel-day.js'
import { noFilters, type CalendarCell, type DayFares, type FareFilters, type FareOptions } from './types.js'
import { todayInBerlin } from './calendar-dates.js'
import { DEFAULT_WEEKS } from './calendar-window.js'
import { buildGrid } from './calendar-grid.js'
import { markCheapest } from './calendar-prices.js'
import {
	addNewMessages,
	byDistanceFrom,
	laterBookableDay,
	queueDays,
	resolvedCell,
	settleUnfinished,
} from './calendar-scan-steps.js'

export interface ScanOptions {
	from: string
	to: string
	weeks?: number
	options: FareOptions
	filters?: FareFilters
	concurrency?: number
	spacingMs?: number
	/** Shared aggregate budget when more than one calendar is scanned at once. */
	pool?: RequestPool
	/** Ask the day the traveller named before its surrounding context days. */
	priorityDay?: string
	onCell?: (cell: CalendarCell) => void
	/** Fires once at 0/total, then per completed request. */
	onProgress?: (done: number, total: number) => void
	signal?: { aborted: boolean }
	/**
	 * Day summaries already known, keyed by ISO day, to skip re-requesting.
	 * A summary has no connection detail, so the day detail loads it on demand.
	 */
	cached?: Record<string, CachedDay>
	/** First day of the window; the grid aligns to that day's Monday. */
	startDay?: string
	/** Last day of the window, for a month search. */
	untilDay?: string | null
	/**
	 * Weekdays worth a request, or null for all of them. The one setting in this
	 * area that LOWERS the request bill: a Saturday-and-Sunday search over four
	 * weeks is eight requests instead of twenty-eight.
	 */
	weekdays?: readonly number[] | null
	/** Only queue these dates; other eligible cached days may still be restored. */
	onlyDays?: readonly string[]
	/** Clock shared by today's foreground and background fare paths. */
	now?: Date
}

export interface ScanResult {
	cells: CalendarCell[]
	cheapest: number | null
	priced: number
	requested: number
	errors: unknown[]
	/** DB's own explanation when it declined to price the query. */
	messages: string[]
	/**
	 * Last day of DB's current timetable period, when the response stated one.
	 * Beyond it nothing is bookable yet, so a grid that runs past it shows a
	 * wall of blanks that reads as a broken app rather than as the sales window.
	 */
	lastBookableDay: string | null
}

/** What one queued day's request needs from the scan around it. */
interface DayFetch {
	api: DbApi
	from: string
	to: string
	options: FareOptions
	now: Date
	filters: FareFilters
	pool: RequestPool | undefined
	signal: { aborted: boolean } | undefined
	/** The opened fixed day already has its own automatic tariff pass. */
	singleDay: boolean
	cells: CalendarCell[]
	/** Indexes whose request actually started, as opposed to cancelled while queued. */
	started: Set<number>
	resolve: (index: number, day: DayFares) => void
}

const fetchDay = async (job: DayFetch, index: number): Promise<DayFares> => {
	const { signal, pool } = job
	if (signal?.aborted) {
		throw new Error('aborted')
	}
	job.started.add(index)
	// Today answers with its first hour; the later departures keep arriving
	// page by page after the scan, through the same pool, and the cell and its
	// day list grow as they land.
	return fareForTravelDay(job.api, { from: job.from, to: job.to, isoDay: job.cells[index].isoDay }, job.options, job.now, {
		maxFareRequests: job.singleDay ? 2 : undefined,
		paceFareRequest: pool?.pace,
		filters: job.filters,
		laterPages: TODAY_LATER_PAGES,
		schedule: pool ? request => pool.run(request) : undefined,
		active: () => !signal?.aborted,
		onPartial: partial => {
			if (!signal?.aborted) {
				job.resolve(index, partial)
			}
		},
	})
}

/**
 * Scans a calendar window. `onCell` fires as each day resolves so the UI can
 * fill in progressively instead of waiting for the whole month.
 *
 * Days present in `cached` are filled in without a request, which is what makes
 * flipping back to a route you already looked at free.
 */
export const scanCalendar = async (api: DbApi, {
	from, to, weeks = DEFAULT_WEEKS, options, filters = noFilters(), concurrency = 2, spacingMs = 400,
	pool, priorityDay, onCell, onProgress, signal, cached, startDay, untilDay = null, weekdays = null, onlyDays,
	now = new Date(),
}: ScanOptions): Promise<ScanResult> => {
	const today = todayInBerlin(now)
	const cells = buildGrid(weeks, startDay, {
		until: untilDay,
		weekdays,
		includeToday: startDay === today,
		today,
	})
	const messages: string[] = []
	let lastBookableDay: string | null = null
	const singleDay = untilDay !== null && startDay === untilDay

	// Cells are replaced rather than mutated: the grid memoises each cell, so a
	// changed cell has to be a new object or the row will skip its update.
	const resolve = (index: number, day: DayFares): void => {
		cells[index] = resolvedCell(cells[index], day, filters, options.firstClass)
		onCell?.(cells[index])
	}

	const pending = queueDays(cells, { cached, firstClass: options.firstClass, onlyDays, onCell })
	if (priorityDay) {
		pending.sort(byDistanceFrom(cells, priorityDay))
	}

	const started = new Set<number>()
	const dayFetch: DayFetch = { api, from, to, options, now, filters, pool, signal, singleDay, cells, started, resolve }
	const tasks = pending.map(index => async () => {
		const day = await fetchDay(dayFetch, index)
		addNewMessages(messages, day.messages)
		lastBookableDay = laterBookableDay(lastBookableDay, day.lastBookableDay)
		resolve(index, day)
		return cells[index]
	})

	if (tasks.length > 0) {
		onProgress?.(0, tasks.length)
	}
	const results = await runPool(tasks, { concurrency, spacingMs, pool, onProgress })
	const errors = results.flatMap(result => (result.ok ? [] : [result.error]))
	settleUnfinished(cells, pending, started, results, onCell)

	const cheapest = markCheapest(cells)
	return {
		cells,
		cheapest,
		priced: cells.filter(cell => typeof cell.price === 'number').length,
		requested: pending.length,
		errors,
		messages,
		lastBookableDay,
	}
}
