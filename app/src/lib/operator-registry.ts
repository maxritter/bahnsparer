// Which competing operators the app knows about.
//
// This list is the only runtime registry. Adding a provider is an adapter plus
// its generated route asset and one line here; no picker, summary, calendar or
// runner code changes.
//
// `docs/other-operators-findings.md` records the measured route, transport and
// checkout evidence behind every entry. A source joins a surface only after
// that exact runtime has a complete-price path; another provider's success is
// never used as evidence for it.

import { createCdOperator, CD_OPERATOR_ID } from './operator-cd.js'
import { createFlixProvider, FLIX_ID } from './operator-flix.js'
import { createGoVoltaProvider, GOVOLTA_ID } from './operator-govolta.js'
import { createLeoProvider, LEO_ID } from './operator-leo.js'
import { createRegioJetProvider, REGIOJET_ID } from './operator-regiojet.js'
import { createMavOperator, MAV_OPERATOR_ID } from './operator-mav.js'
import { createPkpOperator, PKP_OPERATOR_ID } from './operator-pkp.js'
import {
	createEuropeanSleeperOperator, EUROPEAN_SLEEPER_OPERATOR_ID,
} from './operator-european-sleeper.js'
import { createSnalltagetOperator, SNALLTAGET_OPERATOR_ID } from './operator-snalltaget.js'
import { createWestbahnProvider, WESTBAHN_ID } from './operator-westbahn.js'
import { createEcbRateProvider, type EcbRateProvider } from './seller-fx.js'
import type { CdExactBookingResolver, CdFareEvidenceResolver } from './seller-cd-types.js'
import type { EuropeanSleeperExactBookingResolver } from './seller-european-sleeper.js'
import type { MavExactBookingResolver } from './seller-mav.js'
import type { PkpExactBookingResolver } from './seller-pkp.js'
import type { SnalltagetExactBookingResolver } from './seller-snalltaget.js'
import { runPool } from './throttle.js'
import {
	cacheDays, cheapestTrip, operatorSupportsSurface,
	type OperatorProvider, type OperatorSurface, type OperatorTrip,
} from './operators.js'
import type { Connection, FareInterval, FareOptions, Station, Transport } from './types.js'

export interface OperatorRegistryOptions {
	europeanSleeperBooking?: EuropeanSleeperExactBookingResolver | null
	snalltagetBooking?: SnalltagetExactBookingResolver | null
	mavBooking?: MavExactBookingResolver | null
	pkpBooking?: PkpExactBookingResolver | null
	cdFareEvidence?: CdFareEvidenceResolver | null
	cdBooking?: CdExactBookingResolver | null
	rates?: EcbRateProvider
}

/** Installed-app provider catalogue shown in Profile before a route is selected. */
export const OPERATOR_SETTINGS_CATALOG = [
	{ id: FLIX_ID, name: 'FlixTrain', role: 'operator' },
	{ id: WESTBAHN_ID, name: 'Westbahn', role: 'operator' },
	{ id: LEO_ID, name: 'Leo Express', role: 'operator' },
	{ id: REGIOJET_ID, name: 'RegioJet', role: 'operator' },
	{ id: GOVOLTA_ID, name: 'GoVolta', role: 'operator' },
	{ id: EUROPEAN_SLEEPER_OPERATOR_ID, name: 'European Sleeper', role: 'operator' },
	{ id: SNALLTAGET_OPERATOR_ID, name: 'Sn\u00e4llt\u00e5get', role: 'operator' },
	{ id: MAV_OPERATOR_ID, name: 'M\u00c1V', role: 'journey-seller' },
	{ id: PKP_OPERATOR_ID, name: 'PKP Intercity', role: 'journey-seller' },
	{ id: CD_OPERATOR_ID, name: '\u010cD', role: 'journey-seller' },
] as const satisfies ReadonlyArray<Pick<OperatorProvider, 'id' | 'name' | 'role'>>

export const createOperators = (
	transport: Transport,
	{
		europeanSleeperBooking = null,
		snalltagetBooking = null,
		mavBooking = null,
		pkpBooking = null,
		cdFareEvidence = null,
		cdBooking = null,
		rates = createEcbRateProvider({ transport }),
	}: OperatorRegistryOptions = {},
): OperatorProvider[] => [
	// Cached at the registry, so every surface shares one day's fetch - the
	// calendar pass and the day list used to ask for the same day separately.
	cacheDays(createFlixProvider(transport)),
	cacheDays(createWestbahnProvider(transport)),
	cacheDays(createLeoProvider(transport)),
	cacheDays(createRegioJetProvider(transport)),
	cacheDays(createGoVoltaProvider(transport)),
	createEuropeanSleeperOperator({
		transport,
		resolveExactBooking: europeanSleeperBooking,
	}),
	createSnalltagetOperator({
		transport,
		rates,
		resolveExactBooking: snalltagetBooking,
	}),
	createMavOperator({
		transport,
		resolveExactBooking: mavBooking,
	}),
	// PKP Intercity and CD search for themselves again (2026-09-08). Their route
	// gate is now the country their own shop sells from rather than the handful
	// of station pairs that had been measured first, so a traveller going to
	// Wroclaw or Brno sees the same comparison a traveller to Warszawa saw.
	createPkpOperator({
		transport,
		rates,
		resolveExactBooking: pkpBooking,
	}),
	createCdOperator({
		transport,
		rates,
		resolveFareEvidence: cdFareEvidence,
		resolveExactBooking: cdBooking,
	}),
]

/** A provider paired with the route handle it resolved for this search. */
export interface ActiveOperator {
	provider: OperatorProvider
	route: ReturnType<OperatorProvider['serves']> & object
}

export interface BlockedOperator {
	providerId: string
	name: string
	blocker: 'party' | 'first-class'
	reason: string | null
}

/** Whether DB names one of this provider's trains anywhere in the connection. */
export const connectionMatchesProvider = (
	connection: Connection,
	provider: OperatorProvider,
): boolean => provider.role !== 'journey-seller' && provider.matchesLeg !== undefined &&
	connection.legs.some(leg => provider.matchesLeg?.(leg) === true)

/** Whether the connection belongs to a provider the traveller switched off. */
export const connectionMatchesHiddenOperator = (
	connection: Connection,
	providers: readonly OperatorProvider[],
	hidden: readonly string[],
): boolean => hidden.length > 0 && providers.some(provider =>
	hidden.includes(provider.id) && connectionMatchesProvider(connection, provider))

/**
 * Removes DB-listed trains sold by a hidden provider and rebuilds each headline.
 *
 * DB can return FlixTrain inside its own fare response. A provider switch must
 * therefore filter both the provider adapter and those DB rows. Rebuilding the
 * interval headline is essential: leaving DB's original 9.99 EUR headline
 * behind after its Flix connection was removed would still let that hidden fare
 * price a calendar cell or a background watch.
 */
export const filterHiddenOperatorIntervals = (
	intervals: readonly FareInterval[],
	providers: readonly OperatorProvider[],
	hidden: readonly string[],
): FareInterval[] => {
	if (hidden.length === 0) return [...intervals]

	const rebuilt = intervals.map(interval => {
		const connections = interval.connections.filter(connection =>
			!connectionMatchesHiddenOperator(connection, providers, hidden))
		const priced = connections.filter((connection): connection is Connection & { price: number } =>
			typeof connection.price === 'number')
		const complete = priced.filter(connection => !connection.hasPartialPrice)
		const candidates = complete.length > 0 ? complete : priced
		const best = candidates.reduce<(Connection & { price: number }) | null>(
			(current, connection) => current === null || connection.price < current.price ? connection : current,
			null,
		)
		return {
			...interval,
			connections,
			price: best?.price ?? null,
			partial: best?.hasPartialPrice === true,
			isBest: false,
		}
	})

	const complete = rebuilt.filter(interval => interval.price !== null && !interval.partial)
	const candidates = complete.length > 0
		? complete
		: rebuilt.filter(interval => interval.price !== null)
	const bestPrice = candidates.reduce<number | null>(
		(current, interval) => current === null || (interval.price as number) < current
			? interval.price
			: current,
		null,
	)
	return rebuilt.map(interval => ({
		...interval,
		isBest: bestPrice !== null && interval.price === bestPrice &&
			(complete.length === 0 || !interval.partial),
	}))
}

/**
 * The providers that serve this route AND can price this party.
 *
 * Free of requests by construction - `serves` reads shipped data and `blocks`
 * reads the options - which is what lets every surface ask this question before
 * deciding whether to render anything at all.
 */
export const activeOperators = (
	providers: OperatorProvider[],
	origin: Station,
	destination: Station,
	options: FareOptions,
	/**
	 * Provider ids the traveller switched off.
	 *
	 * Applied HERE rather than at each surface, because this is the one function
	 * every surface already asks - the calendar markers, the day list, the
	 * summary check and the background run all go silent together, which is the
	 * only behaviour a switch labelled "off" can honestly have.
	 */
	hidden: readonly string[] = [],
	surface?: OperatorSurface,
): ActiveOperator[] => {
	const active: ActiveOperator[] = []
	for (const provider of providers) {
		if (surface && !operatorSupportsSurface(provider, surface)) continue
		if (hidden.includes(provider.id)) continue
		if (provider.blocks(options) !== null) continue
		const route = provider.serves(origin, destination)
		if (!route) continue
		active.push({ provider, route })
	}
	return active
}

/** Providers on this route that cannot price the selected party or class. */
export const blockedOperators = (
	providers: OperatorProvider[],
	origin: Station,
	destination: Station,
	options: FareOptions,
	hidden: readonly string[] = [],
	surface?: OperatorSurface,
): BlockedOperator[] => {
	const blocked: BlockedOperator[] = []
	for (const provider of providers) {
		if (surface && !operatorSupportsSurface(provider, surface)) continue
		if (hidden.includes(provider.id) || !provider.serves(origin, destination)) continue
		const blocker = provider.blocks(options)
		if (blocker !== null) blocked.push({
			providerId: provider.id,
			name: provider.name,
			blocker,
			reason: provider.blockReason?.(options, blocker) ?? null,
		})
	}
	return blocked
}

/** Why nobody could be compared, when nobody could. Null if someone can. */
export const blockedReason = (
	providers: OperatorProvider[],
	origin: Station,
	destination: Station,
	options: FareOptions,
	hidden: readonly string[] = [],
	surface?: OperatorSurface,
): 'party' | 'first-class' | null => {
	if (activeOperators(providers, origin, destination, options, hidden, surface).length > 0) return null
	return blockedOperators(providers, origin, destination, options, hidden, surface)[0]?.blocker ?? null
}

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
	const results = await Promise.all(active.map(async ({ provider, route }) => {
		try {
			const load = surface === 'dayList' || !provider.scanDay
				? provider.day.bind(provider)
				: provider.scanDay.bind(provider)
			const trips = (await load(route, isoDay, options)).filter(trip => withinTransferLimit(trip, options))
			return { trip: cheapestTrip(trips), error: null }
		} catch (error) {
			return { trip: null, error }
		}
	}))
	const trips: OperatorTrip[] = []
	for (const result of results) {
		if (result.trip !== null) trips.push(result.trip)
	}
	// An unavailable source is unknown, not evidence that no train runs. Keep a
	// successful provider usable, but never turn an all-failed day into `none`.
	if (trips.length === 0) {
		const failure = results.find(result => result.error !== null)?.error
		if (failure !== undefined && failure !== null) throw failure
	}
	return trips
}

/** Every bookable departure from every active provider, cheapest first. */
export const allTrips = async (
	active: ActiveOperator[],
	isoDay: string,
	options: FareOptions,
): Promise<OperatorTrip[]> => {
	const results = await Promise.all(active.map(async ({ provider, route }) => {
		try {
			const trips = (await provider.day(route, isoDay, options)).filter(trip => withinTransferLimit(trip, options))
			return { trips, error: null }
		} catch (error) {
			return { trips: [] as OperatorTrip[], error }
		}
	}))
	const trips = results.flatMap(result => result.trips)
	if (trips.length === 0) {
		const failure = results.find(result => result.error !== null)?.error
		if (failure !== undefined && failure !== null) throw failure
	}
	return trips.sort((a, b) => (a.price - b.price) || (a.durationMs - b.durationMs))
}

export interface OperatorDayScanOptions {
	/** Reject a trip that does not cover the exact requested endpoints. */
	accept?: (trip: OperatorTrip) => boolean
	/** Fires whenever a provider becomes the cheapest known answer for that day. */
	onDay?: (isoDay: string, trip: OperatorTrip) => void
	/** A rejected provider/day remains unknown and may be retried by the caller. */
	onFailure?: (isoDay: string, providerId: string) => void
	signal?: { aborted: boolean }
	/** Caller default for providers without a measured host-specific lane. */
	defaultPolicy?: { concurrency: number, spacingMs: number }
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
		onFailure,
		signal,
		defaultPolicy = { concurrency: 1, spacingMs: 1_000 },
	}: OperatorDayScanOptions = {},
): Promise<Record<string, OperatorTrip>> => {
	const bestByDay: Record<string, OperatorTrip> = {}
	await Promise.all(active.map(async ({ provider, route }) => {
		const load = provider.scanDay?.bind(provider) ?? provider.day.bind(provider)
		const policy = provider.scanPolicy ?? defaultPolicy
		await runPool(isoDays.map(isoDay => async () => {
			if (signal?.aborted) return
			let trips: OperatorTrip[]
			try {
				trips = await load(route, isoDay, options)
			} catch {
				if (!signal?.aborted) onFailure?.(isoDay, provider.id)
				return
			}
			if (signal?.aborted) return
			const best = cheapestTrip(trips.filter(trip => withinTransferLimit(trip, options) && accept(trip)))
			if (!best) return
			const current = bestByDay[isoDay]
			if (current && cheapestTrip([current, best]) === current) return
			bestByDay[isoDay] = best
			onDay?.(isoDay, best)
		}), policy)
	}))
	return bestByDay
}
