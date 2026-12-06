import { addDays, daysBetween, todayInBerlin, weekdayIndex } from './calendar-dates.js'

/** `day`, raised to `floor` when it lies before it. */
const atLeast = (day: string, floor: string): string => (day < floor ? floor : day)

/** `day`, lowered to `ceiling` when one is known and the day lies past it. */
const atMost = (day: string, ceiling: string | null): string => (ceiling !== null && day > ceiling ? ceiling : day)

/** Grid rows from the Monday of `from`'s week through `until`, at least one. */
const gridWeeks = (from: string, until: string): number =>
	Math.max(1, Math.ceil((weekdayIndex(from) + Math.max(0, daysBetween(from, until)) + 1) / 7))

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
 * traveller's to type - without a ceiling "irgendwann im n\u00e4chsten Halbjahr"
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
	if (weekdays === null) {
		return daysBetween(span.from, span.until) + 1
	}
	const wanted = new Set(weekdays)
	let days = 0
	for (let day = span.from; day <= span.until; day = addDays(day, 1)) {
		if (wanted.has(weekdayIndex(day))) {
			days++
		}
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
	if (outbound.kind === 'day') {
		return { kind: 'day', day: atMost(addDays(outbound.day, DEFAULT_RETURN_NIGHTS), latest) }
	}
	const from = atMost(addDays(outbound.from, DEFAULT_RETURN_NIGHTS), latest)
	const to = atMost(addDays(outbound.to, DEFAULT_RETURN_NIGHTS), latest)
	return { kind: 'range', from, to: atLeast(to, from) }
}

/**
 * Pulls a window back inside what DB actually sells, and inside the range cap.
 *
 * Applied to the CONTROLS rather than only to the scan: gridSpan clamps too, but
 * a field left reading "12. Dezember" while the search quietly asks about the
 * 3rd is the app disagreeing with itself in front of the traveller.
 */
export const clampWindow = (window: SearchWindow, earliest: string, latest: string | null): SearchWindow => {
	const cap = (day: string): string => atMost(atLeast(day, earliest), latest)
	if (window.kind === 'day') {
		const day = cap(window.day)
		return day === window.day ? window : { kind: 'day', day }
	}
	const from = cap(window.from)
	const ceiling = addDays(from, MAX_RANGE_DAYS - 1)
	const wanted = cap(window.to)
	const to = atLeast(atMost(wanted, ceiling), from)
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
	if (window.kind === kind) {
		return window
	}
	if (kind === 'day') {
		return { kind: 'day', day: window.kind === 'range' ? window.from : window.day }
	}
	const from = window.kind === 'day' ? window.day : window.from
	const to = addDays(from, Math.max(1, Math.min(MAX_RANGE_WEEKS, weeks)) * 7 - 1)
	return { kind: 'range', from, to: atMost(to, latest) }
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
	const from = atLeast(inbound.from, floor)
	const to = atLeast(inbound.to, from)
	return from === inbound.from && to === inbound.to ? inbound : { kind: 'range', from, to }
}

/**
 * Clamped at three points, each for its own reason: the app does not scan
 * before `earliest`, DB publishes nothing past the timetable period, and the
 * range cap
 * is what keeps a typed date from turning into a two-hundred-request scan.
 */
const rangeSpan = (
	window: { from: string, to: string },
	earliest: string,
	horizon: string | null,
): GridSpan => {
	const from = atLeast(window.from, earliest)
	const wanted = atLeast(window.to, from)
	const limited = atMost(wanted, addDays(from, MAX_RANGE_DAYS - 1))
	const until = atLeast(atMost(limited, horizon), from)
	return { anchor: from, from, until, weeks: gridWeeks(from, until) }
}

/**
 * Clamped at BOTH ends, and each end for its own reason.
 *
 * Low: `earliest` above - never before tomorrow, and on the return leg
 * never before the outbound leaves.
 *
 * High: past the end of the timetable period there is nothing on sale
 * either. Someone naming the last bookable day would otherwise spend
 * three more requests on days that are guaranteed empty - doubled again
 * in return-trip mode.
 */
const namedDaySpan = (
	window: { day: string },
	earliest: string,
	horizon: string | null,
	contextDays: number,
): GridSpan => {
	const spread = Math.max(0, contextDays)
	const from = atLeast(addDays(window.day, -spread), earliest)
	const capped = atMost(addDays(window.day, spread), horizon)
	// Never below `from`, or the grid would have negative height for a date
	// picked in the past.
	const until = atLeast(capped, from)
	return { anchor: from, from, until, weeks: gridWeeks(from, until) }
}

/** The bounds a window's grid is clamped to; every one has a default. */
export interface GridSpanLimits {
	/** Today in Berlin unless given. */
	today?: string
	/** Last day DB is currently selling, when a previous scan reported one. */
	horizon?: string | null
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
	notBefore?: string | null
	/**
	 * Days to scan either side of a NAMED day. `DAY_CONTEXT` unless the
	 * traveller switched the comparison off, and then 0 - one request for the
	 * one day they named. Ignored by a range, which is its own span already.
	 */
	contextDays?: number
}

/** Grid geometry for a window, so the caller never counts weeks by hand. */
export const gridSpan = (window: SearchWindow, limits: GridSpanLimits = {}): GridSpan => {
	const {
		today = todayInBerlin(), horizon = null, notBefore = null, contextDays = DAY_CONTEXT,
	} = limits
	// The app's fare calendar starts tomorrow; the return leg raises that floor
	// to the outbound's own first day.
	const earliest = notBefore === null ? today : atLeast(notBefore, today)
	return window.kind === 'range'
		? rangeSpan(window, earliest, horizon)
		: namedDaySpan(window, earliest, horizon, contextDays)
}
