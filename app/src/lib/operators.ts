// Competing operators, as a list the rest of the app iterates.
//
// Everything outside this file talks about "an operator" rather than about one
// brand. FlixTrain, Westbahn, Leo Express and GoVolta are independent entries;
// `docs/other-operators-findings.md` records their measured public interfaces
// and the providers that remain unreachable.
//
// What a provider has to be able to do, and why each part exists:
//
//   serves()   answer "not on this route" WITHOUT a request. This is what keeps
//              the feature free on the majority of routes, so it is part of the
//              contract rather than an optimisation a provider may skip.
//   supports() refuse a party or a class it cannot price honestly, rather than
//              approximate one. Measured at Flix: an unrecognised passenger key
//              returns zero results, not an error.
//   day()      one requested day, trains only, party total, fee included.
//              A provider may read that day from one cached selling horizon.
//   bookingLink() hand off to that provider's own checkout.
//
// A second provider is added by writing one object and appending it to
// `OPERATORS`. No caller changes.

import type { FareOptions, Leg, ProductKey, Station } from './types.js'
import type { SellerItinerary } from './seller-match.js'

/**
 * Default DB transport categories under which a competing operator may appear.
 * Competing operators run intercity, EuroCity or night trains rather than DB
 * ICEs or German local transit, so restricting a search to `ICE` only or to
 * `REGIONAL_PRODUCTS` excludes them.
 */
export const DEFAULT_OPERATOR_PRODUCTS: readonly ProductKey[] = ['EC_IC']

/** Why a provider cannot answer for this search at all. */
export type OperatorBlocker = 'party' | 'first-class'

export type OperatorBookingPrecision = 'fare' | 'route-day' | 'destination'

export interface OperatorBookingLink {
	href: string
	precision: OperatorBookingPrecision
}

/** Original non-euro amount retained when `price` is an ECB approximation. */
export interface OperatorOriginalPrice {
	amount: number
	currency: string
}

/** Provenance for an approximate euro price; card and issuer charges are excluded. */
export interface OperatorPriceApproximation {
	source: 'ECB'
	observedOn: string
	unitsPerEuro: number
	cardOrIssuerFxFeesExcluded: true
}

/**
 * An opaque handle for "this provider serves this route", produced by
 * `serves()` and handed back to `day()`. Its shape belongs to the provider.
 */
export interface OperatorRoute {
	readonly providerId: string
}

/** The provider's own identity for one actual boarding or alighting stop. */
export interface OperatorStopIdentity {
	providerId: string
	stopId: string
	name: string
}

export type OperatorEndpointMatch = 'exact' | 'unresolved'

export interface OperatorTripEndpointMatch {
	departure: OperatorEndpointMatch
	arrival: OperatorEndpointMatch
	/** Safe for an end-to-end price comparison without another lookup. */
	comparable: boolean
}

/** One bookable departure sold by an operator other than DB. */
export interface OperatorTrip {
	/**
	 * The provider's own identifier for this itinerary, unique within a day.
	 *
	 * Not derived from times and price: two itineraries can leave the same
	 * minute at the same fare by different routings, and a key built from those
	 * collides - React then drops one row and mixes up which is selected.
	 */
	id: string
	/** Which provider sold it, so a mixed trip can name both checkouts. */
	providerId: string
	/**
	 * The brand actually running it, which is NOT always the provider's own.
	 * Measured at Flix: half the bookable train itineraries on one day ran
	 * under `nationalexpress`, a partner brand.
	 */
	operator: string
	departure: string
	arrival: string
	durationMs: number
	/** Party total, including any booking fee the provider requires in it. */
	price: number
	/** Present only when `price` is converted from the provider's original currency. */
	originalPrice?: OperatorOriginalPrice
	/** Present together with `originalPrice`, so callers never present converted money as exact EUR. */
	priceApproximation?: OperatorPriceApproximation
	changes: number
	departureStation: string
	arrivalStation: string
	/**
	 * Provider-side stop ids, when the provider's shop can be narrowed to them.
	 * Empty when it cannot - `bookingLink` then opens the whole day.
	 */
	departureStopId: string
	arrivalStopId: string
	/** The operator's actual product name, e.g. Business or Premium. */
	className?: string
	/** True when this operator's quoted fare already includes a standard seat reservation. */
	seatIncluded?: boolean
	/** Exact one-use checkout prepared while this fare was still verifiable. */
	booking?: OperatorBookingLink & { precision: 'fare' }
	/** Exact physical legs when the provider returned enough identity for tracking and deduplication. */
	itinerary?: SellerItinerary
	/** Confirmed own-brand, direct FlixTrain ride from the Flix result. */
	flixTrain?: { trainNumber: string | null }
	/** DB transport categories required by every segment of this itinerary, when known. */
	products?: readonly ProductKey[]
}

export type OperatorProviderRole = 'operator' | 'journey-seller'
export type OperatorSurface = 'dayList' | 'calendar' | 'background'

const comparableStationName = (value: string): string => value
	.toLowerCase()
	.replaceAll('\u00e4', 'ae')
	.replaceAll('\u00f6', 'oe')
	.replaceAll('\u00fc', 'ue')
	.replaceAll('\u00df', 'ss')
	.normalize('NFKD')
	.replaceAll(/[\u0300-\u036f]/g, '')
	.replaceAll(/[^a-z0-9]+/g, ' ')
	.trim()
	.replaceAll(/\s+/g, ' ')

/** The actual provider stop at which this trip starts. */
export const operatorDepartureStop = (trip: OperatorTrip): OperatorStopIdentity => ({
	providerId: trip.providerId,
	stopId: trip.departureStopId,
	name: trip.departureStation,
})

/** The actual provider stop at which this trip ends. */
export const operatorArrivalStop = (trip: OperatorTrip): OperatorStopIdentity => ({
	providerId: trip.providerId,
	stopId: trip.arrivalStopId,
	name: trip.arrivalStation,
})

/**
 * Whether the carrier leg already covers the requested endpoints exactly.
 *
 * This is deliberately strict and network-free. A different or unnamed stop
 * stays unresolved, so calendar and background callers cannot claim an
 * end-to-end saving before a foreground connector check has completed.
 */
export const operatorTripEndpointMatch = (
	trip: OperatorTrip,
	origin: Station,
	destination: Station,
): OperatorTripEndpointMatch => {
	const departure: OperatorEndpointMatch = trip.departureStopId && trip.departureStation &&
		comparableStationName(trip.departureStation) === comparableStationName(origin.name)
		? 'exact'
		: 'unresolved'
	const arrival: OperatorEndpointMatch = trip.arrivalStopId && trip.arrivalStation &&
		comparableStationName(trip.arrivalStation) === comparableStationName(destination.name)
		? 'exact'
		: 'unresolved'
	return { departure, arrival, comparable: departure === 'exact' && arrival === 'exact' }
}

export interface OperatorProvider {
	readonly id: string
	/** What to call this provider in the UI when no brand is known. */
	readonly name: string
	/** Whether this source runs trains itself or discovers complete journeys sold by a railway shop. */
	readonly role?: OperatorProviderRole
	/** DB transport categories whose selection permits this provider. Defaults to `['EC_IC']`. */
	readonly products?: readonly ProductKey[]
	/** Expensive discovery sources begin on the opened day and opt into scans only after measurement. */
	readonly surfaces?: Readonly<Record<OperatorSurface, boolean>>
	/** Per-host pacing for repeated calendar/background price reads. */
	readonly scanPolicy?: Readonly<{ concurrency: number, spacingMs: number }>
	/** Whether a DB-returned leg is operated by this provider. */
	matchesLeg? (leg: Leg): boolean
	/** The route handle, or null when this provider does not serve it. Free. */
	serves (origin: Station, destination: Station): OperatorRoute | null
	/** Null when the party and class are priceable, otherwise why not. */
	blocks (options: FareOptions): OperatorBlocker | null
	/** Optional provider-specific explanation for a returned blocker. */
	blockReason? (options: FareOptions, blocker: OperatorBlocker): string
	/** One day's bookable trains. One request. */
	day (route: OperatorRoute, isoDay: string, options: FareOptions): Promise<OperatorTrip[]>
	/** Foreground retry that bypasses an older day quote. */
	refreshDay? (route: OperatorRoute, isoDay: string, options: FareOptions): Promise<OperatorTrip[]>
	/**
	 * Read-only prices for calendar and background work.
	 *
	 * Unlike `day`, this must not create a basket, checkout session or one-use
	 * handoff. The exact checkout is rebuilt only after the traveller chooses a
	 * departure. Providers without this method keep using `day` on the surfaces
	 * they explicitly enable.
	 */
	scanDay? (route: OperatorRoute, isoDay: string, options: FareOptions): Promise<OperatorTrip[]>
	/**
	 * That provider's checkout.
	 *
	 * Given a trip, it opens as close to THAT departure as the provider's own
	 * URL vocabulary allows; without one, on the day.
	 */
	bookingLink (route: OperatorRoute, isoDay: string, options: FareOptions, trip?: OperatorTrip): OperatorBookingLink
}

export const operatorSupportsSurface = (
	provider: OperatorProvider,
	surface: OperatorSurface,
): boolean => provider.surfaces?.[surface] ?? true

export const operatorSupportsProducts = (
	provider: OperatorProvider,
	products: readonly ProductKey[],
): boolean => {
	const selected: readonly ProductKey[] = products.length > 0 ? products : ['ICE']
	const supported = provider.products ?? DEFAULT_OPERATOR_PRODUCTS
	return supported.some(product => selected.includes(product))
}

/**
 * The cheapest trip of a day, or null when the provider had none.
 * Ties break on the shorter journey - at equal money, time is what is left.
 */
export const cheapestTrip = (trips: OperatorTrip[]): OperatorTrip | null => {
	let best: OperatorTrip | null = null
	for (const trip of trips) {
		if (best === null || trip.price < best.price) {
			best = trip
			continue
		}
		if (trip.price === best.price && trip.durationMs < best.durationMs) {
			best = trip
		}
	}
	return best
}

/**
 * Wraps a provider so one day is fetched once.
 *
 * Two callers want the same data and used to ask twice: the calendar pass
 * prices every day to place its markers, and the day list then asked again for
 * the day the traveller opened. Measured 2026-08-09 on a 14-day Berlin -> Koeln
 * search: 20 Flix requests where 14 were needed, each taking 1.7-4.7 s, and the
 * duplicate queued BEHIND the pass - which is exactly why the competing rows
 * appeared long after the DB ones.
 *
 * So this does two things, and the second matters more than the first:
 *
 *   - a finished day is served from memory for `ttlMs`
 *   - a day already IN FLIGHT returns that same promise rather than starting a
 *     second request, so opening a day the pass is mid-way through resolves
 *     with it instead of after it
 *
 * Memory only, and per session. Nothing here belongs on disk: `history.ts`
 * keeps day SUMMARIES for that, and a full trip list is the thing it
 * deliberately does not store.
 */
export const cacheDays = (provider: OperatorProvider, ttlMs = 5 * 60_000): OperatorProvider => {
	const settled = new Map<string, { at: number, trips: OperatorTrip[] }>()
	const inFlight = new Map<string, Promise<OperatorTrip[]>>()
	const cached = (
		kind: 'day' | 'scan',
		load: (route: OperatorRoute, isoDay: string, options: FareOptions) => Promise<OperatorTrip[]>,
		route: OperatorRoute,
		isoDay: string,
		options: FareOptions,
		refresh = false,
	): Promise<OperatorTrip[]> => {
		// Scan results deliberately do not satisfy a foreground request: they have
		// no fresh checkout token. The reverse would spend checkout work in a scan.
		const key = `${kind}|${provider.id}|${JSON.stringify(route)}|${isoDay}|${JSON.stringify(options.travellers)}|${options.firstClass}|${options.bikeCarriage}`
		if (refresh) {
			settled.delete(key)
		} else {
			const hit = settled.get(key)
			if (hit && Date.now() - hit.at < ttlMs) {
				return Promise.resolve(hit.trips)
			}
			const pending = inFlight.get(key)
			if (pending !== undefined) {
				return pending
			}
		}

		const request = load(route, isoDay, options)
			.then(trips => {
				if (inFlight.get(key) === request) {
					settled.set(key, { at: Date.now(), trips })
				}
				return trips
			})
			.finally(() => {
				if (inFlight.get(key) === request) {
					inFlight.delete(key)
				}
			})
		inFlight.set(key, request)
		return request
	}

	const scanDay = provider.scanDay?.bind(provider)
	return {
		...provider,
		async day (route, isoDay, options) {
			return cached('day', provider.day.bind(provider), route, isoDay, options)
		},
		async refreshDay (route, isoDay, options) {
			return cached('day', (provider.refreshDay ?? provider.day).bind(provider), route, isoDay, options, true)
		},
		...(scanDay ? {
			async scanDay (route: OperatorRoute, isoDay: string, options: FareOptions) {
				return cached('scan', scanDay, route, isoDay, options)
			},
		} : {}),
	}
}
