// One background check of one watch: which days it spends requests on, and
// the state it leaves behind. Split out of watch-check.ts; runs in the
// Background Runner too, so no Intl, URL or DOM.

import { activeOperators, scanOperatorDays, type ActiveOperator } from './operator-registry.js'
import { operatorTripEndpointMatch, type OperatorProvider, type OperatorTrip } from './operators.js'
import { operatorTripMatchesFilters } from './filters.js'
import { pruneStaleDays } from './watch-history.js'
import { FIRST_CLASS_BACKGROUND_REQUESTS } from './first-class-fares.js'
import { runPool, type PoolResult } from './throttle.js'
import { hasDeutschlandTicket, noFilters, type Watch } from './types.js'
import { alertsOn, watchedDays } from './watch-check-days.js'
import { operatorAlerts, type AlertBase, type FareAlert } from './watch-check-alert.js'
import { altFareOf, priceDay, recordDay, type DayCheck, type DayPricing, type DayRecording, type WatchStores } from './watch-check-day.js'

export interface WatchRun extends DayPricing {
	today: string
	daysPerRun: number
	concurrency: number
	spacingMs: number
}

export interface WatchOutcome {
	watch: Watch
	alerts: FareAlert[]
	checkedDays: number
	failedDays: number
}

const routeLabel = (watch: Watch): string => `${watch.origin.name} \u2192 ${watch.destination.name}`

/** The competing operators this watch prices beside DB. */
const watchOperators = (watch: Watch, operators: OperatorProvider[]): ActiveOperator[] => {
	if (watch.options.deutschlandTicketOnly || hasDeutschlandTicket(watch.options.travellers)) {
		return []
	}
	// The watch's own filters decide this too, so a traveller who switched a
	// provider off does not get alerts from it.
	return activeOperators({
		providers: operators,
		origin: watch.origin,
		destination: watch.destination,
		options: watch.options,
		hidden: watch.filters?.hiddenOperators ?? [],
		surface: 'background',
	})
}

/**
 * SNCF needs a measured 12-second gap between anonymous sessions. Two
 * days keep the whole native run inside the platform budget; advancing the
 * same cursor by two still visits every watched day rather than sampling a
 * fixed subset forever.
 */
const pacedDaysPerRun = (watch: Watch, active: ActiveOperator[], daysPerRun: number): number => {
	if (watch.options.firstClass) {
		// One day quote plus two possible tariffs stays within the old run budget.
		return Math.max(1, Math.floor(daysPerRun / (1 + FIRST_CLASS_BACKGROUND_REQUESTS)))
	}
	const slowHost = active.some(entry => (entry.provider.scanPolicy?.spacingMs ?? 0) >= 5000)
	return slowHost ? Math.min(2, daysPerRun) : daysPerRun
}

/** Rotating slice, wrapping around the end of the window. */
const rotatingSlice = (allDays: string[], cursor: number, count: number): { start: number, slice: string[] } => {
	if (allDays.length === 0) {
		return { start: 0, slice: [] }
	}
	const start = cursor % allDays.length
	const slice = Array.from(
		{ length: Math.min(count, allDays.length) },
		(_, i) => allDays[(start + i) % allDays.length],
	)
	return { start, slice }
}

const pruneExcludedAltFares = (
	altFares: WatchStores['altFares'],
	active: ActiveOperator[],
): WatchStores['altFares'] => {
	if (active.length === 0) {
		return {}
	}
	const activeIds = new Set(active.map(entry => entry.provider.id))
	const kept: WatchStores['altFares'] = {}
	for (const [isoDay, fare] of Object.entries(altFares)) {
		if (!fare.providerId || activeIds.has(fare.providerId)) {
			kept[isoDay] = fare
		}
	}
	return kept
}

const watchStores = (
	watch: Watch,
	validDays: Set<string>,
	today: string,
	active: ActiveOperator[],
): WatchStores => {
	const firstClassVerifiedFrom = pruneStaleDays(watch.firstClassVerifiedFrom ?? {}, validDays)
	// Legacy first-class amounts may be bare regional supplements. Keep the
	// observation history, but never compare fresh whole-ticket fares with
	// unverified legacy amounts or reuse their notification suppression.
	const trustedPriceDays = watch.options.firstClass ? new Set(Object.keys(firstClassVerifiedFrom)) : validDays
	const hasActiveOperators = active.length > 0
	return {
		firstClassVerifiedFrom,
		knownPrices: pruneStaleDays(watch.knownPrices, trustedPriceDays),
		notifiedPrices: pruneStaleDays(watch.notifiedPrices, trustedPriceDays),
		notifiedRises: pruneStaleDays(watch.notifiedRises ?? {}, trustedPriceDays),
		notifiedFlix: hasActiveOperators ? pruneStaleDays(watch.notifiedFlix ?? {}, validDays) : {},
		altFares: pruneExcludedAltFares(pruneStaleDays(watch.altFares ?? {}, validDays), active),
		// Per-day freshness was added after watches were already stored, so absence
		// is unknown rather than permission to borrow the watch-wide check time.
		lastSeenAt: pruneStaleDays(watch.lastSeenAt ?? {}, validDays),
		// A watch stored before this existed has none; it reads as an empty store
		// and refills over the next couple of runs.
		observations: pruneStaleDays(watch.observations ?? {}, validDays),
		completedDays: (watch.completedDays ?? []).filter(isoDay => isoDay >= today),
	}
}

/*
 * The competing operator, priced over the SAME slice and therefore on the
 * same rotating budget: at most `daysPerRun` extra requests per watch per
 * run, against a host with its own rate-limit bucket. A route Flix does
 * not serve resolves to null from a shipped list and costs nothing.
 *
 * A failure here must not take the DB half down with it: the price drop the
 * traveller is waiting for matters more than the comparison, and a day that
 * fails is simply absent - which is not the same as a day with no train.
 *
 * Returns, per ISO day, the cheapest competing departure the run found.
 */
const scanAltDays = async (
	watch: Watch,
	active: ActiveOperator[],
	slice: string[],
	altFares: WatchStores['altFares'],
	{ concurrency, spacingMs }: WatchRun,
): Promise<Record<string, OperatorTrip>> => {
	const altDays: Record<string, OperatorTrip> = {}
	if (active.length === 0) {
		return altDays
	}
	await scanOperatorDays(active, slice, watch.options, {
		accept: trip => operatorTripEndpointMatch(
			trip, watch.origin, watch.destination,
		).comparable && operatorTripMatchesFilters(trip, watch.filters ?? noFilters()),
		onDay: (isoDay, best) => {
			altDays[isoDay] = best
			altFares[isoDay] = altFareOf(best)
		},
		defaultPolicy: { concurrency, spacingMs },
	})
	return altDays
}

/**
 * A log line's reason: an Error's own message, a thrown primitive as written,
 * and for anything else only its kind - its default string would read
 * "[object Object]" and say nothing.
 */
const failureReason = (error: unknown): string => {
	if (error instanceof Error) {
		return error.message
	}
	switch (typeof error) {
		case 'string':
			return error
		case 'number':
		case 'boolean':
		case 'bigint':
		case 'undefined':
			return `${error}`
		default:
			return `unexpected ${error === null ? 'null' : typeof error} thrown`
	}
}

/** Records every priced day; returns the DB alerts and the count of checked days. */
const recordResults = (
	results: PoolResult<DayCheck>[],
	slice: string[],
	altDays: Record<string, OperatorTrip>,
	recording: DayRecording,
): { alerts: FareAlert[], checked: number } => {
	const { watch } = recording
	const alerts: FareAlert[] = []
	let checked = 0
	for (const [index, result] of results.entries()) {
		if (!result.ok) {
			console.warn(`[watch] ${watch.origin.name} -> ${watch.destination.name} ${slice[index]}: ${failureReason(result.error)}`)
			continue
		}
		checked++
		const alert = recordDay(result.value, result.value.price === null ? altDays[result.value.isoDay] : undefined, recording)
		if (alert) {
			alerts.push(alert)
		}
	}
	return { alerts, checked }
}

/** Checks one slice of one active watch. */
export const checkWatch = async (watch: Watch, run: WatchRun): Promise<WatchOutcome> => {
	const { now, today } = run
	const allDays = watchedDays(watch, today)
	const active = watchOperators(watch, run.operators)
	const { start, slice } = rotatingSlice(allDays, watch.cursor, pacedDaysPerRun(watch, active, run.daysPerRun))
	const stores = watchStores(watch, new Set(allDays), today, active)

	const results = await runPool(
		slice.map(isoDay => () => priceDay(watch, isoDay, run)),
		{ concurrency: run.concurrency, spacingMs: run.spacingMs, pool: run.pricePool },
	)
	// The SAME rotating slice as DB, so a watch cannot multiply its own
	// request load.
	const altDays = await scanAltDays(watch, active, slice, stores.altFares, run)

	const base: AlertBase = { watchId: watch.id, route: routeLabel(watch), threshold: watch.threshold }
	const recorded = recordResults(results, slice, altDays, {
		watch, base, alertsOn: alertsOn(watch), stores, nowMs: now.getTime(),
	})
	const alerts = [
		...recorded.alerts,
		...operatorAlerts(base, altDays, stores.knownPrices, stores.notifiedFlix),
	]

	return {
		watch: {
			...watch,
			...stores,
			cursor: allDays.length ? (start + slice.length) % allDays.length : 0,
			lastCheckedAt: recorded.checked > 0 ? now.getTime() : watch.lastCheckedAt,
		},
		alerts,
		checkedDays: recorded.checked,
		failedDays: results.length - recorded.checked,
	}
}
