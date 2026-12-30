import { runPool } from './throttle.js'
import {
	cheapestTrip, operatorSupportsProducts,
	type OperatorProvider, type OperatorRoute, type OperatorSurface, type OperatorTrip,
} from './operators.js'
import type { FareOptions } from './types.js'

/** A provider paired with the route handle it resolved for this search. */
export interface ActiveOperator {
	provider: OperatorProvider
	route: ReturnType<OperatorProvider['serves']> & object
}

type DayLoader = (route: OperatorRoute, isoDay: string, options: FareOptions) => Promise<OperatorTrip[]>

/**
 * Whether the search may take this trip at all.
 *
 * The transfer limit is a SEARCH option, so it binds every provider the same
 * way it binds DB - and DB applies it server-side, so nothing local ever
 * filtered a provider's answer. Reported 2026-09-02, Coburg -> Berlin
 * Suedkreuz, "nur Direktverbindungen": DB returned three direct ICEs, Flix
 * returned "DB Regio + FlixTrain" with one change at 27,98 EUR, and that fare
 * priced every day of the calendar. Applied here, once, because this is the
 * one module every surface - calendar, day list, summary, background run -
 * already goes through; an adapter that forgot the rule would otherwise be
 * the bug all over again.
 */
const withinTransferLimit = (trip: OperatorTrip, options: FareOptions): boolean =>
	options.maxTransfers === null || trip.changes <= options.maxTransfers

const withinProductSelection = (trip: OperatorTrip, options: FareOptions): boolean => {
	if (!trip.products || trip.products.length === 0) {
		return true
	}
	const selected = options.products.length > 0 ? options.products : ['ICE']
	return trip.products.every(product => selected.includes(product))
}

const allowedTrips = (trips: OperatorTrip[], options: FareOptions): OperatorTrip[] =>
	trips.filter(trip => withinTransferLimit(trip, options) && withinProductSelection(trip, options))

const eligibleOperators = (active: ActiveOperator[], options: FareOptions): ActiveOperator[] =>
	options.deutschlandTicketOnly
		? []
		: active.filter(({ provider }) => operatorSupportsProducts(provider, options.products))

const surfaceLoader = (provider: OperatorProvider, surface: OperatorSurface): DayLoader =>
	surface === 'dayList' || !provider.scanDay
		? provider.day.bind(provider)
		: provider.scanDay.bind(provider)

/**
 * An unavailable source is unknown, not evidence that no train runs. Keep a
 * successful provider usable, but never turn an all-failed day into `none`.
 */
const throwWhenNothingAnswered = (
	trips: readonly OperatorTrip[],
	results: ReadonlyArray<{ error: unknown }>,
): void => {
	if (trips.length > 0) {
		return
	}
	const failure = results.find(result => result.error !== null)?.error
	if (failure !== undefined && failure !== null) {
		throw failure
	}
}

/**
 * One day priced at every active provider, cheapest trip per provider.
 * Providers are asked in parallel; one failing does not silence the others.
 */
export const cheapestPerProvider = async (
	active: ActiveOperator[],
	isoDay: string,
	options: FareOptions,
	surface: OperatorSurface = 'dayList',
): Promise<OperatorTrip[]> => {
	const results = await Promise.all(eligibleOperators(active, options).map(async ({ provider, route }) => {
		try {
			const load = surfaceLoader(provider, surface)
			return { trip: cheapestTrip(allowedTrips(await load(route, isoDay, options), options)), error: null }
		} catch (error) {
			return { trip: null, error }
		}
	}))
	const trips = results
		.map(result => result.trip)
		.filter((trip): trip is OperatorTrip => trip !== null)
	throwWhenNothingAnswered(trips, results)
	return trips
}

/** Every bookable departure from every active provider, cheapest first. */
export const allTrips = async (
	active: ActiveOperator[],
	isoDay: string,
	options: FareOptions,
): Promise<OperatorTrip[]> => {
	const results = await Promise.all(eligibleOperators(active, options).map(async ({ provider, route }) => {
		try {
			return { trips: allowedTrips(await provider.day(route, isoDay, options), options), error: null }
		} catch (error) {
			const trips: OperatorTrip[] = []
			return { trips, error }
		}
	}))
	const trips = results.flatMap(result => result.trips)
	throwWhenNothingAnswered(trips, results)
	return trips.sort((a, b) => (a.price - b.price) || (a.durationMs - b.durationMs))
}

export interface OperatorDayScanOptions {
	/** Reject a trip that does not cover the exact requested endpoints. */
	accept?: (trip: OperatorTrip) => boolean
	/** Fires whenever a provider becomes the cheapest known answer for that day. */
	onDay?: (isoDay: string, trip: OperatorTrip) => void
	/** Fires with every accepted trip a provider returned for that day, before choosing one winner. */
	onDayTrips?: (isoDay: string, trips: OperatorTrip[], providerId: string) => void
	/** A rejected provider/day remains unknown and may be retried by the caller. */
	onFailure?: (isoDay: string, providerId: string) => void
	signal?: { aborted: boolean }
	/** Caller default for providers without a measured host-specific lane. */
	defaultPolicy?: { concurrency: number, spacingMs: number }
}

interface ProviderScan {
	providerId: string
	route: OperatorRoute
	load: DayLoader
	options: FareOptions
	accept: (trip: OperatorTrip) => boolean
	onDay?: (isoDay: string, trip: OperatorTrip) => void
	onDayTrips?: (isoDay: string, trips: OperatorTrip[], providerId: string) => void
	onFailure?: (isoDay: string, providerId: string) => void
	signal?: { aborted: boolean }
	bestByDay: Record<string, OperatorTrip>
}

/** The provider's trips for one day, or null when aborted or failed. */
const loadScanTrips = async (scan: ProviderScan, isoDay: string): Promise<OperatorTrip[] | null> => {
	if (scan.signal?.aborted) {
		return null
	}
	try {
		return await scan.load(scan.route, isoDay, scan.options)
	} catch {
		if (!scan.signal?.aborted) {
			scan.onFailure?.(isoDay, scan.providerId)
		}
		return null
	}
}

const recordCheaper = (scan: ProviderScan, isoDay: string, best: OperatorTrip): void => {
	const current = scan.bestByDay[isoDay]
	if (current && cheapestTrip([current, best]) === current) {
		return
	}
	scan.bestByDay[isoDay] = best
	scan.onDay?.(isoDay, best)
}

const scanProviderDay = async (scan: ProviderScan, isoDay: string): Promise<void> => {
	const trips = await loadScanTrips(scan, isoDay)
	if (trips === null || scan.signal?.aborted) {
		return
	}
	const accepted = allowedTrips(trips, scan.options).filter(trip => scan.accept(trip))
	scan.onDayTrips?.(isoDay, accepted, scan.providerId)
	const best = cheapestTrip(accepted)
	if (best) {
		recordCheaper(scan, isoDay, best)
	}
}

/**
 * Read every requested day independently of whether DB returned a fare.
 *
 * Each host owns its pacing lane. That lets M\u00c1V and European Sleeper fill
 * alongside one another while SNCF keeps the measured 12-second session gap.
 * A failed provider/day stays unknown and cannot erase a complete answer from
 * another provider.
 */
export const scanOperatorDays = async (
	active: ActiveOperator[],
	isoDays: readonly string[],
	options: FareOptions,
	{
		accept = () => true,
		onDay,
		onDayTrips,
		onFailure,
		signal,
		defaultPolicy = { concurrency: 1, spacingMs: 1000 },
	}: OperatorDayScanOptions = {},
): Promise<Record<string, OperatorTrip>> => {
	const bestByDay: Record<string, OperatorTrip> = {}
	await Promise.all(eligibleOperators(active, options).map(async ({ provider, route }) => {
		const scan: ProviderScan = {
			providerId: provider.id,
			route,
			load: provider.scanDay?.bind(provider) ?? provider.day.bind(provider),
			options,
			accept,
			onDay,
			onDayTrips,
			onFailure,
			signal,
			bestByDay,
		}
		const tasks = isoDays.map(isoDay => () => scanProviderDay(scan, isoDay))
		await runPool(tasks, provider.scanPolicy ?? defaultPolicy)
	}))
	return bestByDay
}
