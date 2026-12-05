// Calendar grid and day-by-day scan orchestration.
// One DB request covers one day, so `weeks` sets the request budget directly:
// 4 weeks -> 28 requests.

import { runPool, type RequestPool } from './throttle.js'
import { cheapestUnderFilters } from './filters.js'
import type { DbApi } from './db-api.js'
import type { CachedDay } from './history.js'
import { fareForTravelDay, TODAY_LATER_PAGES } from './travel-day.js'
import { noFilters, type CalendarCell, type DayFares, type FareFilters, type FareInterval, type FareOptions } from './types.js'

// Europe/Berlin is computed by hand rather than with Intl.DateTimeFormat,
// because the Background Runner's JS engine does not implement Intl at all -
// touching it throws "'Intl' is not defined" and kills the whole runner.
//
// Germany follows the EU rule exactly: summer time runs from 01:00 UTC on the
// last Sunday in March to 01:00 UTC on the last Sunday in October.

const HOUR_MS = 3600_000

/** UTC day-of-month of the last Sunday in the given (0-indexed) month. */
const lastSundayOfMonth = (year: number, month: number): number => {
	const lastDay = new Date(Date.UTC(year, month + 1, 0))
	return lastDay.getUTCDate() - lastDay.getUTCDay()
}

/** +1h (CET) or +2h (CEST) for the given instant. */
export const berlinOffsetMs = (instant: Date): number => {
	const year = instant.getUTCFullYear()
	const summerStart = Date.UTC(year, 2, lastSundayOfMonth(year, 2), 1)
	const summerEnd = Date.UTC(year, 9, lastSundayOfMonth(year, 9), 1)
	const time = instant.getTime()
	return time >= summerStart && time < summerEnd ? 2 * HOUR_MS : HOUR_MS
}

/** Today in Europe/Berlin as YYYY-MM-DD, regardless of device timezone. */
export const todayInBerlin = (now: Date = new Date()): string =>
	new Date(now.getTime() + berlinOffsetMs(now)).toISOString().slice(0, 10)

export const addDays = (isoDay: string, days: number): string => {
	const date = new Date(`${isoDay}T12:00:00Z`)
	date.setUTCDate(date.getUTCDate() + days)
	return date.toISOString().slice(0, 10)
}

/** Whole days between two ISO days, `to` minus `from`. */
export const daysBetween = (from: string, to: string): number =>
	Math.round((new Date(`${to}T12:00:00Z`).getTime() - new Date(`${from}T12:00:00Z`).getTime()) / (24 * HOUR_MS))

/** Monday-first weekday index (Mon = 0 .. Sun = 6). */
export const weekdayIndex = (isoDay: string): number => (new Date(`${isoDay}T12:00:00Z`).getUTCDay() + 6) % 7

/**
 * Weeks a new flexible search covers.
 *
 * One request per day, so this is the request budget as much as a preference:
 * one week is 7 requests and answers "is it cheap soon" fast. Half of
 * `MAX_RANGE_WEEKS` deliberately (2026-08-20): most searches never needed the
 * full fortnight, and the default is what nearly everyone sends to DB. The
 * Profil setting widens a search to the 14-day maximum.
 */
export const DEFAULT_WEEKS = 1

/**
 * Longest flexible range a search may span, and the default one too.
 *
 * Two weeks is 14 requests for one direction and 28 for a round trip. It was
 * four until 2026-08-18, and four was put back for one measurement run before
 * being taken out again - because the round trip is what breaks. Measured on a
 * Pixel 7a against int.bahn.de, from inside the app, at the current pool
 * settings:
 *
 *   14 days one way      15 requests   results at   9.4 s    no 429
 *   28 days one way      29 requests   results at  18.1 s    no 429
 *   14 + 14 round trip   29 requests   results at  13.2 s    no 429
 *   28 + 28 round trip   65 requests   results at ~142 s     EIGHT 429s
 *
 * The last row is not the first three scaled up. Fifty-six requests in one
 * burst drain DB's cumulative token bucket; the AIMD backoff then does exactly
 * what it should and the whole search crawls, settling after 173 s. Nine of
 * those 65 requests were retries the traveller waited through.
 *
 * So the ceiling is a REQUEST BUDGET, not a preference, and it is set by the
 * worst case the UI can express rather than by the best one. A range is the
 * traveller's to type - without a ceiling "irgendwann im nächsten Halbjahr"
 * would be one keystroke away from a two-hundred-request scan.
 */
export const MAX_RANGE_WEEKS = 2
export const MAX_RANGE_DAYS = MAX_RANGE_WEEKS * 7

/**
 * Days shown either side of a named travel day, when the traveller wants them.
 *
 * The default is not zero, even though the traveller asked about one day: the
 * single most useful thing to know about a fixed date is whether the day next
 * to it is dramatically cheaper. Three each way is one grid row's worth of
 * context for seven requests, against the fourteen a rolling window spends.
 *
 * It IS switchable, because for a fixed appointment those six days are six
 * requests spent on fares nobody can book - reported from Duesseldorf on
 * 2026-08-19, "wenn ich weiss, dass ich an einem bestimmten Tag fahren muss,
 * dann brauche ich den Preisvergleich fuer drei Tage davor und drei Tage
 * danach nicht". Off, a named day is ONE request. The switch is the
 * traveller's, not a window's: it has to survive the mode toggle and apply to
 * both legs, so it lives beside `weekdays` rather than inside `SearchWindow`.
 */
export const DAY_CONTEXT = 3

/**
 * What ONE direction of a search covers.
 *
 * Two kinds, because travellers arrive with two different questions:
 *
 *   day    "I travel on the 14th."   One date plus its neighbours. 7 requests.
 *   range  "Somewhere in these days." The first and last day that would work.
 *
 * The range replaced a week count plus a row of month chips. Both were the app
 * asking its own question back: nobody plans a trip as "twelve weeks from
 * today", and "October" could not say "the second half of October". First day,
 * last day, and the length falls out - which is also how bahn.de, bahnscanner
 * and every flight search put it.
 */
export type SearchWindow =
	| { kind: 'day', day: string }
	| { kind: 'range', from: string, to: string }

export interface GridSpan {
	/** Any day in the first week; the grid aligns to that week's Monday. */
	anchor: string
	/** First day the search covers. */
	from: string
	/** Last day the search covers. */
	until: string
	weeks: number
}

/**
 * A flexible window of `weeks` starting tomorrow - what a fresh search opens on.
 *
 * Tomorrow rather than today because the app deliberately does not include
 * same-day travel in its fare calendar.
 */
export const defaultRange = (weeks: number, today: string = todayInBerlin()): SearchWindow => {
	const from = addDays(today, 1)
	const span = Math.max(1, Math.min(MAX_RANGE_WEEKS, weeks)) * 7
	return { kind: 'range', from, to: addDays(from, span - 1) }
}

/** Days a span covers, before any weekday choice narrows it. */
export const spanDays = (span: GridSpan): number => daysBetween(span.from, span.until) + 1

/**
 * Monday to Sunday as `weekdayIndex` numbers them - the whole week, which is
 * what "no weekday chosen" means everywhere this travels.
 */
export const ALL_WEEKDAYS: readonly number[] = [0, 1, 2, 3, 4, 5, 6]

/**
 * Days a span will actually ask DB about, which is its request count.
 *
 * The figure the search form promises before the traveller commits, so it has to
 * be derived the same way the scan spends it rather than estimated beside it.
 */
export const scanDays = (
	// Structural rather than `GridSpan`, so the search form can ask the same
	// question of the range the traveller typed and get the answer by the same
	// arithmetic the scan then spends.
	span: { from: string, until: string },
	weekdays: readonly number[] | null,
): number => {
	if (weekdays === null) return daysBetween(span.from, span.until) + 1
	const wanted = new Set(weekdays)
	let days = 0
	for (let day = span.from; day <= span.until; day = addDays(day, 1)) {
		if (wanted.has(weekdayIndex(day))) days++
	}
	return days
}

/**
 * Nights a return leg is offered by default when "Hin und zurueck" is ticked.
 *
 * A week, which is what bahn.de and bahnscanner both pre-fill, and what most
 * return trips are. It is a starting point rather than a rule - the traveller
 * is looking straight at the field and can move it.
 */
export const DEFAULT_RETURN_NIGHTS = 7

/** The return window a fresh round trip opens on: the same shape, a week later. */
export const defaultReturnWindow = (outbound: SearchWindow, latest: string | null): SearchWindow => {
	const cap = (day: string): string => (latest !== null && day > latest ? latest : day)
	if (outbound.kind === 'day') return { kind: 'day', day: cap(addDays(outbound.day, DEFAULT_RETURN_NIGHTS)) }
	const from = cap(addDays(outbound.from, DEFAULT_RETURN_NIGHTS))
	const to = cap(addDays(outbound.to, DEFAULT_RETURN_NIGHTS))
	return { kind: 'range', from, to: to < from ? from : to }
}

/**
 * Pulls a window back inside what DB actually sells, and inside the range cap.
 *
 * Applied to the CONTROLS rather than only to the scan: gridSpan clamps too, but
 * a field left reading "12. Dezember" while the search quietly asks about the
 * 3rd is the app disagreeing with itself in front of the traveller.
 */
export const clampWindow = (window: SearchWindow, earliest: string, latest: string | null): SearchWindow => {
	const cap = (day: string): string => {
		const raised = day < earliest ? earliest : day
		return latest !== null && raised > latest ? latest : raised
	}
	if (window.kind === 'day') {
		const day = cap(window.day)
		return day === window.day ? window : { kind: 'day', day }
	}
	const from = cap(window.from)
	const ceiling = addDays(from, MAX_RANGE_DAYS - 1)
	const wanted = cap(window.to)
	const to = wanted > ceiling ? ceiling : wanted < from ? from : wanted
	return from === window.from && to === window.to ? window : { kind: 'range', from, to }
}

/**
 * The same window, asked the other way.
 *
 * Switching between a fixed date and a range keeps the day the traveller already
 * chose as the anchor, so the mode switch never silently throws their date away
 * and drops them back on "tomorrow".
 */
export const switchWindowKind = (
	window: SearchWindow,
	kind: SearchWindow['kind'],
	weeks: number,
	latest: string | null,
): SearchWindow => {
	if (window.kind === kind) return window
	if (kind === 'day') return { kind: 'day', day: window.kind === 'range' ? window.from : window.day }
	const from = window.kind === 'day' ? window.day : window.from
	const to = addDays(from, Math.max(1, Math.min(MAX_RANGE_WEEKS, weeks)) * 7 - 1)
	return { kind: 'range', from, to: latest !== null && to > latest ? latest : to }
}

/**
 * The first day a window stands for - its named day, or a range's start.
 *
 * The one definition of "when this leg can leave at the earliest". Three places
 * need it and each used to spell it out again: the return clamp below, the
 * return leg's date input, and the return leg's scan floor. Two of them
 * disagreeing is how the scan ended up requesting days before the outbound.
 *
 * Deliberately NOT the grid's first day: a named day spreads DAY_CONTEXT either
 * side for comparison, and those context days are not what the traveller said.
 */
export const windowFloor = (window: SearchWindow): string =>
	window.kind === 'day' ? window.day : window.from

/**
 * A return window that cannot start before the outbound one can.
 *
 * Coming back before leaving is not a trip, and a date input cannot express that
 * on its own - the two fields do not know about each other. Applied whenever
 * either side moves, so dragging the outbound past the return pushes the return
 * rather than silently producing a search with no answer.
 */
export const clampReturnWindow = (outbound: SearchWindow, inbound: SearchWindow): SearchWindow => {
	const floor = windowFloor(outbound)
	if (inbound.kind === 'day') {
		return inbound.day < floor ? { kind: 'day', day: floor } : inbound
	}
	const from = inbound.from < floor ? floor : inbound.from
	const to = inbound.to < from ? from : inbound.to
	return from === inbound.from && to === inbound.to ? inbound : { kind: 'range', from, to }
}

/** Grid geometry for a window, so the caller never counts weeks by hand. */
export const gridSpan = (
	window: SearchWindow,
	today: string = todayInBerlin(),
	/** Last day DB is currently selling, when a previous scan reported one. */
	horizon: string | null = null,
	/**
	 * Earliest day worth a request, over and above the tomorrow floor. The
	 * return leg passes the outbound's first day.
	 *
	 * `clampReturnWindow` already keeps the return WINDOW from starting before
	 * the outbound, and that is not enough: a named day then spreads
	 * DAY_CONTEXT either side, which reaches back past the outbound again. Each
	 * of those days costs a request, cannot be part of the trip, and renders as
	 * a dash - so the traveller watches the scan crawl through days that were
	 * never answerable. Same-day returns are real, so the floor is inclusive.
	 */
	notBefore: string | null = null,
	/**
	 * Days to scan either side of a NAMED day. `DAY_CONTEXT` unless the
	 * traveller switched the comparison off, and then 0 - one request for the
	 * one day they named. Ignored by a range, which is its own span already.
	 */
	contextDays: number = DAY_CONTEXT,
): GridSpan => {
	// The app's fare calendar starts tomorrow; the return leg raises that floor
	// to the outbound's own first day.
	const floor = today
	const earliest = notBefore !== null && notBefore > floor ? notBefore : floor

	if (window.kind === 'range') {
		// Clamped at three points, each for its own reason: the app does not scan
		// before `earliest`, DB publishes nothing past the timetable period, and the
		// range cap
		// is what keeps a typed date from turning into a two-hundred-request scan.
		const from = window.from < earliest ? earliest : window.from
		const wanted = window.to < from ? from : window.to
		const capped = addDays(from, MAX_RANGE_DAYS - 1)
		const limited = wanted > capped ? capped : wanted
		const reachable = horizon !== null && limited > horizon ? horizon : limited
		const until = reachable < from ? from : reachable
		const weeks = Math.max(1, Math.ceil((weekdayIndex(from) + daysBetween(from, until) + 1) / 7))
		return { anchor: from, from, until, weeks }
	}

	// Clamped at BOTH ends, and each end for its own reason.
	//
	// Low: `earliest` above - never before tomorrow, and on the return leg
	// never before the outbound leaves.
	//
	// High: past the end of the timetable period there is nothing on sale
	// either. Someone naming the last bookable day would otherwise spend
	// three more requests on days that are guaranteed empty - doubled again
	// in return-trip mode.
	const spread = Math.max(0, contextDays)
	const wanted = addDays(window.day, -spread)
	const from = wanted < earliest ? earliest : wanted
	const reach = addDays(window.day, spread)
	const capped = horizon !== null && reach > horizon ? horizon : reach
	// Never below `from`, or the grid would have negative height for a date
	// picked in the past.
	const until = capped < from ? from : capped
	const span = Math.max(0, daysBetween(from, until))
	const weeks = Math.max(1, Math.ceil((weekdayIndex(from) + span + 1) / 7))
	return { anchor: from, from, until, weeks }
}

/**
 * Days the search does not cover are marked `past` and never fetched.
 *
 * "Past" is the grid's word for "no request will be spent here": the days before
 * the window, the days after it, and TODAY. Today is included because DB's
 * tagesbestpreis returns zero intervals for the current day on every route
 * measured - Sparpreise are not sold for same-day travel. Fetching today spends
 * one request per scan that can never return a fare, and then shows up as "26
 * von 27 Tagen mit Preis", which reads as a failure rather than as how the
 * tariff works.
 */
export const buildGrid = (
	weeks: number,
	from: string = todayInBerlin(),
	{ until = null, today = todayInBerlin(), weekdays = null, includeToday = false }: {
		until?: string | null
		today?: string
		/** Today is fetchable only through the remaining-connections path. */
		includeToday?: boolean
		/**
		 * Weekdays the traveller can actually travel on, or null for all of them.
		 * Everything else is marked `skipped` - shown, never fetched.
		 */
		weekdays?: readonly number[] | null
	} = {},
): CalendarCell[] => {
	const start = addDays(from, -weekdayIndex(from))
	const wanted = weekdays === null ? null : new Set(weekdays)
	return Array.from({ length: weeks * 7 }, (_, i) => {
		const isoDay = addDays(start, i)
		const past = isoDay < today || (!includeToday && isoDay === today) ||
			isoDay < from || (until !== null && isoDay > until)
		// A day already outside the window is not "excluded by choice": claiming
		// both would tell the traveller they ruled out a day DB never sold.
		const skipped = !past && wanted !== null && !wanted.has(weekdayIndex(isoDay))
		return skipped ? { isoDay, past, skipped } : { isoDay, past }
	})
}

/**
 * The next `count` bookable days - what a watch monitors. Starts tomorrow for
 * the same reason buildGrid skips today.
 */
export const upcomingDays = (count: number, from: string = todayInBerlin()): string[] =>
	Array.from({ length: count }, (_, i) => addDays(from, i + 1))

/** Every ISO day from `from` to `to` inclusive, or none if the range is empty. */
export const daysInRange = (from: string, to: string): string[] => {
	const days: string[] = []
	for (let day = from; day <= to; day = addDays(day, 1)) days.push(day)
	return days
}

/** Cheapest fare for a day under the given filters. */
export const cheapestOf = (intervals: FareInterval[], filters: FareFilters = noFilters(), firstClass = false) =>
	cheapestUnderFilters(intervals, filters, firstClass)

/**
 * Marks the cheapest day and sorts every priced day into a cheap/mid/dear band.
 *
 * Terciles of the actual distribution, not a min-max gradient: one Flexpreis
 * outlier would otherwise push every real fare into the "cheap" end and flatten
 * the whole month to one colour. The banding is what lets someone see the cheap
 * *weeks* rather than only the single cheapest day.
 *
 * Mutates in place and returns the same array positions, but replaces each
 * changed cell with a new object so memoised rows can skip untouched cells.
 */
export const markCheapest = (cells: CalendarCell[]): number | null => {
	const prices = cells
		.filter(cell => typeof cell.price === 'number')
		.map(cell => cell.price as number)
		.sort((a, b) => a - b)

	if (prices.length === 0) {
		for (let i = 0; i < cells.length; i++) {
			cells[i] = { ...cells[i], isCheapest: false, priceTier: undefined }
		}
		return null
	}

	const cheapest = prices[0]
	const dearest = prices[prices.length - 1]

	/**
	 * Share of days at or below a price.
	 *
	 * Banding by the VALUE at the 33rd index breaks on a bimodal month: eight
	 * days at 39.99 and twenty at 59.99 put 59.99 at that index, so every day in
	 * the month came back "cheap" and the whole grid went one colour. Ranking by
	 * how many days a price beats cannot do that.
	 */
	const shareAtOrBelow = (price: number): number => {
		let count = 0
		for (const value of prices) if (value <= price) count++
		return count / prices.length
	}

	const flat = cheapest === dearest

	for (let i = 0; i < cells.length; i++) {
		const cell = cells[i]
		const price = cell.price
		const isCheapest = typeof price === 'number' && price === cheapest
		let priceTier: CalendarCell['priceTier']
		if (typeof price === 'number') {
			// Every day the same price is not a cheap month and not a dear one.
			if (flat) priceTier = 'mid'
			else {
				const share = shareAtOrBelow(price)
				priceTier = share <= 1 / 3 ? 'cheap' : share <= 2 / 3 ? 'mid' : 'dear'
			}
		}
		if (cell.isCheapest !== isCheapest || cell.priceTier !== priceTier) {
			cells[i] = { ...cell, isCheapest, priceTier }
		}
	}
	return cheapest
}

export interface PriceStats {
	cheapest: number
	dearest: number
	median: number
	/** Days that carried a price. */
	priced: number
	/** ISO day of the cheapest fare. */
	cheapestDay: string
	/** Monday-first weekday index that is cheapest on average, or null. */
	cheapestWeekday: number | null
}

/**
 * Summary of a scanned window. The median is the honest reference point for
 * "is this cheap": a mean is dragged around by one Flexpreis outlier.
 */
export const priceStats = (cells: CalendarCell[]): PriceStats | null => {
	const priced = cells.filter(cell => typeof cell.price === 'number')
	// Two, not one. Every figure here is a COMPARISON - cheapest day, median,
	// spread - and with a single priced day all three are that one price
	// restated: "Guenstigster Tag 49,99, Typischer Preis 49,99, Spanne
	// 49,99-49,99". Same rule the cheapest weekday already applies below, and
	// it is what a named day scanned without its neighbours now hits every
	// time. The grid cell underneath still says what the day costs.
	if (priced.length < 2) return null
	const sorted = [...priced].sort((a, b) => (a.price as number) - (b.price as number))
	const middle = Math.floor(sorted.length / 2)
	const median = sorted.length % 2 === 0
		? ((sorted[middle - 1].price as number) + (sorted[middle].price as number)) / 2
		: (sorted[middle].price as number)

	const byWeekday: Array<{ sum: number, count: number }> = Array.from({ length: 7 }, () => ({ sum: 0, count: 0 }))
	for (const cell of priced) {
		const slot = byWeekday[weekdayIndex(cell.isoDay)]
		slot.sum += cell.price as number
		slot.count++
	}
	let cheapestWeekday: number | null = null
	let bestAverage = Infinity
	for (let day = 0; day < 7; day++) {
		const slot = byWeekday[day]
		// One sample is an anecdote, not a weekday pattern.
		if (slot.count < 2) continue
		const average = slot.sum / slot.count
		if (average < bestAverage) {
			bestAverage = average
			cheapestWeekday = day
		}
	}

	return {
		cheapest: sorted[0].price as number,
		dearest: sorted[sorted.length - 1].price as number,
		median,
		priced: priced.length,
		cheapestDay: sorted[0].isoDay,
		cheapestWeekday,
	}
}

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

/**
 * Recomputes prices from already-fetched interval data under new filters.
 * Changing a filter must never trigger another scan - the request budget is the
 * scarce resource and the data is already local.
 */
export const applyFilters = (cells: CalendarCell[], filters: FareFilters, firstClass = false): CalendarCell[] => {
	const next = cells.map(cell => {
		// A day restored from the stored summary has interval headlines but no
		// connections, so there is nothing here to filter on. Running the filter
		// anyway would blank it; the caller surfaces that these days need a
		// reload instead of quietly dropping them out of the month.
		if (cell.past || !cell.intervals || cell.fromCache) return { ...cell }
		const best = cheapestUnderFilters(cell.intervals, filters, firstClass)
		return {
			...cell,
			price: best?.price ?? null,
			durationMs: best?.durationMs ?? null,
			changes: best?.changes ?? null,
			partial: best?.partial === true,
			occupancy: best?.occupancy ?? null,
			disruption: best?.disruption ?? null,
		}
	})
	markCheapest(next)
	return next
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

	// Cells are replaced rather than mutated: the grid memoises each cell, so a
	// changed cell has to be a new object or the row will skip its update.
	const resolve = (index: number, day: DayFares): void => {
		const { intervals } = day
		const best = cheapestUnderFilters(intervals, filters, options.firstClass)
		cells[index] = {
			...cells[index],
			pending: false,
			failed: false,
			resolved: true,
			fromNow: day.fromNow === true,
			laterPending: day.laterPending === true,
			firstClassFareChecked: day.firstClassFareChecked,
			fareUnavailable: day.fareUnavailable,
			// Kept so filter changes and the day detail view need no further request.
			intervals,
			price: best?.price ?? null,
			durationMs: best?.durationMs ?? null,
			changes: best?.changes ?? null,
			partial: best?.partial === true,
			occupancy: best?.occupancy ?? null,
			disruption: best?.disruption ?? null,
		}
		onCell?.(cells[index])
	}

	/** Fills a cell from a stored summary. No connections, so no filtering. */
	const restore = (index: number, day: CachedDay): void => {
		cells[index] = {
			...cells[index],
			pending: false,
			failed: false,
			resolved: true,
			fromCache: true,
			firstClassFareChecked: day.firstClassFareChecked,
			fareUnavailable: day.fareUnavailable,
			intervals: day.intervals.map(interval => ({ ...interval, connections: [] })),
			price: day.price,
			durationMs: day.durationMs,
			changes: day.changes,
			partial: day.partial,
			// A summary written before these existed carries neither, and the grid
			// must render that as unknown rather than as an all-clear.
			occupancy: day.occupancy ?? null,
			disruption: day.disruption ?? null,
		}
		onCell?.(cells[index])
	}

	const pending: number[] = []
	const allowed = onlyDays === undefined ? null : new Set(onlyDays)
	for (let index = 0; index < cells.length; index++) {
		// A de-selected weekday is skipped BEFORE the cache is consulted, so a day
		// still held from an earlier full-week search is not restored either. That
		// is deliberate rather than a missed free answer: a restored price makes
		// the cell priced, and a priced cell can win `markCheapest` and become the
		// day the grid highlights - a Tuesday the traveller has just said they
		// cannot travel on.
		if (cells[index].past || cells[index].skipped) continue
		const hit = cached?.[cells[index].isoDay]
		if (hit && (!options.firstClass || hit.firstClassFareChecked === true)) {
			restore(index, hit)
		} else if (allowed === null || allowed.has(cells[index].isoDay)) {
			cells[index] = { ...cells[index], pending: true }
			pending.push(index)
		}
	}
	if (priorityDay) {
		pending.sort((left, right) => {
			const leftDistance = Math.abs(daysBetween(priorityDay, cells[left].isoDay))
			const rightDistance = Math.abs(daysBetween(priorityDay, cells[right].isoDay))
			return leftDistance - rightDistance || left - right
		})
	}

	const started = new Set<number>()
	const tasks = pending.map(index => async () => {
		if (signal?.aborted) throw new Error('aborted')
		started.add(index)
		// Today answers with its first hour; the later departures keep arriving
		// page by page after the scan, through the same pool, and the cell and its
		// day list grow as they land.
		const day = await fareForTravelDay(api, from, to, cells[index].isoDay, options, now, {
			// The opened fixed day already has its own automatic tariff pass.
			maxFareRequests: startDay === untilDay ? 2 : undefined,
			paceFareRequest: pool?.pace,
			filters,
			laterPages: TODAY_LATER_PAGES,
			schedule: pool ? request => pool.run(request) : undefined,
			active: () => !signal?.aborted,
			onPartial: partial => { if (!signal?.aborted) resolve(index, partial) },
		})
		for (const message of day.messages) {
			if (messages.indexOf(message) === -1) messages.push(message)
		}
		if (day.lastBookableDay && (lastBookableDay === null || day.lastBookableDay > lastBookableDay)) {
			lastBookableDay = day.lastBookableDay
		}
		resolve(index, day)
		return cells[index]
	})

	if (tasks.length > 0) onProgress?.(0, tasks.length)
	const results = await runPool(tasks, { concurrency, spacingMs, pool, onProgress })
	const errors = results.filter(result => !result.ok).map(result => (result as { error: unknown }).error)
	for (let taskIndex = 0; taskIndex < pending.length; taskIndex++) {
		const index = pending[taskIndex]
		if (!cells[index].pending) continue
		// A queued task cancelled before its request is still unknown. Only a
		// request that actually failed gets a retry state after pool retries end.
		const failed = started.has(index) && !results[taskIndex].ok
		cells[index] = { ...cells[index], pending: false, ...(failed ? { failed: true } : {}) }
		if (failed) onCell?.(cells[index])
	}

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
