// One route measured on all four levers for saving-levers.mjs, plus the
// statistics the summary is built from.

import { dayWindows } from './saving-levers-db.mjs'
import { flixDayMin, resolveFlix } from './saving-levers-flix.mjs'
import { sleep } from './saving-levers-http.mjs'

// ---------------------------------------------------------------- stats

export const median = xs => {
	const s = [...xs].sort((a, b) => a - b)
	const m = s.length >> 1
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
export const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length
export const r2 = n => Number(n.toFixed(2))
export const spread = xs => xs.length === 0 ? null : {
	mean: r2(mean(xs)), median: r2(median(xs)),
	min: r2(Math.min(...xs)), max: r2(Math.max(...xs)),
	n: xs.length, none: xs.filter(x => x < 0.01).length,
}

/** Departures a traveller who will not ride overnight can still take. */
export const DAY_FROM = 5
export const DAY_TO = 22
const isDaytime = f => f.hour === null ? false : f.hour >= DAY_FROM && f.hour < DAY_TO
const priceOf = f => f.price
const cheapestPrice = fares => Math.min(...fares.map(priceOf))

// ---------------------------------------------------------------- levers

/** Lever A + B: the whole four-week window, every window of every day. */
const pricedDays = (from, to, days) => {
	const byDay = []
	let failed = 0
	let empty = 0
	for (const day of days) {
		const windows = dayWindows(from.id, to.id, day)
		if (windows === null) {
			failed++
		} else if (windows.length === 0) {
			empty++
		} else {
			byDay.push({ day, windows })
		}
		sleep(0.25)
	}
	return { byDay, failed, empty }
}

const spreadOf = fares => fares.length > 1
	? Math.max(...fares.map(priceOf)) - Math.min(...fares.map(priceOf))
	: null

const meanOrNull = xs => xs.length ? r2(mean(xs)) : null

/** Lever C: the same weekday, next week against four months out. */
const leadTimeGap = (from, to, nearDay, farDays) => {
	const nearWindows = dayWindows(from.id, to.id, nearDay) ?? []
	sleep(0.25)
	const farMins = []
	for (const day of farDays) {
		const w = dayWindows(from.id, to.id, day)
		if (w !== null && w.length > 0) {
			farMins.push(cheapestPrice(w))
		}
		sleep(0.25)
	}
	return (nearWindows.length > 0 && farMins.length > 0)
		? cheapestPrice(nearWindows) - Math.min(...farMins)
		: null
}

const flixGaps = (flixFrom, flixTo, byDay) => {
	const gaps = []
	let noTrain = 0
	let failed = 0
	for (const { day, windows } of byDay) {
		const price = flixDayMin(flixFrom.id, flixTo.id, day)
		if (price === undefined) {
			failed++
		} else if (price === null) {
			noTrain++
		} else {
			gaps.push({ day, gap: cheapestPrice(windows) - price })
		}
		sleep(0.2)
	}
	return { gaps, noTrain, failed }
}

/** Lever D: FlixTrain, on the corridors it serves and nowhere else. */
const operatorLever = (cities, from, to, byDay) => {
	const flixFrom = resolveFlix(cities, from)
	const flixTo = resolveFlix(cities, to)
	if (!flixFrom || !flixTo) {
		return null
	}
	const { gaps, noTrain, failed } = flixGaps(flixFrom, flixTo, byDay)
	if (gaps.length === 0) {
		return null
	}
	const cheaper = gaps.filter(g => g.gap > 0.005)
	return {
		corridor: `${flixFrom.name} -> ${flixTo.name}`,
		// Days Flix answered for: it ran a train, or it ran none. A failed
		// request is in neither, because it is not an observation.
		days_answered: gaps.length + noTrain,
		days_with_train: gaps.length,
		days_no_train: noTrain,
		days_failed: failed,
		days_cheaper: cheaper.length,
		mean_gap_when_cheaper: meanOrNull(cheaper.map(g => g.gap)),
		best_gap: r2(Math.max(...gaps.map(g => g.gap))),
	}
}

// How often the day's cheapest fare is only reachable overnight - the first
// thing anyone quoting lever A should be told.
const nightWinCount = byDay => byDay.filter(d => {
	const cheapest = d.windows.reduce((a, b) => (b.price < a.price ? b : a))
	return !isDaytime(cheapest)
}).length

/**
 * One route's row, or null when it has too few priced days to be measured.
 * `plan` carries the fixed day lists and the Flix city table.
 */
export const measureRoute = (a, b, from, to, plan) => {
	const { byDay, failed, empty } = pricedDays(from, to, plan.window)
	// A route is dropped for too FEW PRICED days as before, and additionally for
	// too many failures - a route measured through a throttled patch is a
	// different measurement, not a cheaper one.
	if (byDay.length < plan.days / 2 || failed > plan.days / 10) {
		console.error(`skip ${a} -> ${b}: ${byDay.length} priced, ${empty} empty, ${failed} failed`)
		return null
	}

	const sameDay = byDay.map(d => spreadOf(d.windows)).filter(v => v !== null)
	const sameDayLight = byDay.map(d => spreadOf(d.windows.filter(isDaytime))).filter(v => v !== null)
	const dayMins = byDay.map(d => cheapestPrice(d.windows))
	const allFares = byDay.flatMap(d => d.windows.map(priceOf))
	const daytimeFares = byDay.flatMap(d => d.windows.filter(isDaytime).map(priceOf))
	const nightWins = nightWinCount(byDay)
	const leadTime = leadTimeGap(from, to, plan.nearDay, plan.farDays)
	const operator = operatorLever(plan.cities, from, to, byDay)

	return {
		route: `${a} -> ${b}`,
		days_priced: byDay.length,
		days_empty: empty,
		days_failed: failed,
		fares: allFares.length,
		day_min: r2(Math.min(...dayMins)),
		day_median: r2(median(dayMins)),
		day_max: r2(Math.max(...dayMins)),
		// A: what a traveller who cannot move the date can still do.
		same_day_spread_mean: meanOrNull(sameDay),
		same_day_spread_max: sameDay.length ? r2(Math.max(...sameDay)) : null,
		// A without the overnight departures, which is the version most people
		// can actually act on.
		same_day_daytime_mean: meanOrNull(sameDayLight),
		days_cheapest_is_night: nightWins,
		// B: the first study's lever, re-measured on the same run.
		travel_day_vs_median: r2(median(dayMins) - Math.min(...dayMins)),
		travel_day_vs_dearest: r2(Math.max(...dayMins) - Math.min(...dayMins)),
		// C: booking horizon, same weekday at both ends.
		lead_time: leadTime === null ? null : r2(leadTime),
		// Combined, measured rather than summed.
		combined_vs_median: r2(median(allFares) - Math.min(...allFares)),
		combined_daytime_vs_median: daytimeFares.length > 1
			? r2(median(daytimeFares) - Math.min(...daytimeFares)) : null,
		operator,
	}
}
