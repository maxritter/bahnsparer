// One watched day of one background run: what it costs, and what it changes.
// Split out of watch-check.ts; runs in the Background Runner too, so no Intl,
// URL or DOM.

import { cheapestUnderFilters } from './filters.js'
import { filterHiddenOperatorIntervals } from './operator-registry.js'
import type { OperatorProvider, OperatorTrip } from './operators.js'
import { operatorTripConnection } from './operator-trip-connection.js'
import { appendObservation, watchConnection, watchConnectionFromConnection } from './watch-history.js'
import { bookingGuidance } from './booking-guidance.js'
import { fareForTravelDay } from './travel-day.js'
import { FIRST_CLASS_BACKGROUND_REQUESTS } from './first-class-fares.js'
import type { DbApi } from './db-api.js'
import type { RequestPool } from './throttle.js'
import {
	alertGuidance, foreignPrice, operatorAlertFields, priceAlertReason,
	type AlertBase, type FareAlert,
} from './watch-check-alert.js'
import {
	noFilters, type AltFare, type DayObservation, type Watch, type WatchConnection,
} from './types.js'

/** What the DB half found for one day. */
export interface DayCheck {
	isoDay: string
	completed: boolean
	price: number | null
	departure: string | null
	occupancy: number | null
	disrupted: boolean
	connection: WatchConnection | null
}

/** Everything a run may change on one watch, already pruned to its days. */
export interface WatchStores {
	firstClassVerifiedFrom: Record<string, number>
	knownPrices: Record<string, number>
	notifiedPrices: Record<string, number>
	notifiedRises: Record<string, number>
	notifiedFlix: Record<string, number>
	altFares: Record<string, AltFare>
	lastSeenAt: Record<string, number>
	observations: Record<string, DayObservation[]>
	completedDays: string[]
}

export interface DayPricing {
	api: DbApi
	now: Date
	pricePool: RequestPool
	operators: OperatorProvider[]
}

/** Prices one day on DB under the watch's own filters. */
export const priceDay = async (watch: Watch, isoDay: string, { api, now, pricePool, operators }: DayPricing): Promise<DayCheck> => {
	const day = await fareForTravelDay(
		api, { from: watch.origin.id, to: watch.destination.id, isoDay }, watch.options, now,
		{ maxFareRequests: FIRST_CLASS_BACKGROUND_REQUESTS, paceFareRequest: pricePool.pace, filters: watch.filters },
	)
	const intervals = filterHiddenOperatorIntervals(
		day.intervals, operators, watch.filters?.hiddenOperators ?? [],
	)
	// The watch's own filters decide what counts as a hit, so an alert always
	// matches what the user would see in the app - including a time window,
	// which is carried as a departure/arrival filter.
	const best = cheapestUnderFilters(intervals, watch.filters ?? noFilters(), watch.options.firstClass)
	// A fare that only covers part of the route is not this route's
	// price, and alerting on one would send the traveller to a checkout
	// that charges more than the notification promised. It also keeps
	// `knownPrices` free of partial fares, so a partial giving way to a
	// complete one can never be mistaken for a price jump.
	const usable = best && !best.partial ? best : null
	return {
		isoDay,
		completed: day.fromNow === true && usable === null,
		price: usable ? usable.price : null,
		departure: usable?.connection?.departure ?? null,
		// Describes the connection the PRICE belongs to, which is the only
		// thing a single occupancy figure can truthfully be about.
		occupancy: usable?.occupancy ?? null,
		disrupted: usable?.disruption === 'HOCH',
		// The journey behind that price, so Preise can render a
		// results table and a booking link without a second request.
		connection: usable ? watchConnection(usable) : null,
	}
}

/** The stored form of a competing operator's cheapest trip that day. */
export const altFareOf = (trip: OperatorTrip): AltFare => ({
	price: trip.price,
	operator: trip.operator,
	providerId: trip.providerId,
	departure: trip.departure,
	durationMs: trip.durationMs,
	changes: trip.changes,
	departureStation: trip.departureStation,
	...foreignPrice(trip),
})

/** The fare a day is recorded with: DB's, or the provider's when DB had none. */
interface ObservedFare {
	price: number
	departure: string | null
	connection: WatchConnection | null
	occupancy: number | null
	disrupted: boolean
	provider: OperatorTrip | null
}

const observedFare = (day: DayCheck, alt: OperatorTrip | undefined): ObservedFare | null => {
	if (day.price !== null) {
		return {
			price: day.price,
			departure: day.departure,
			connection: day.connection,
			occupancy: day.occupancy,
			disrupted: day.disrupted,
			provider: null,
		}
	}
	if (!alt) {
		return null
	}
	const providerConnection = operatorTripConnection(alt)
	return {
		price: alt.price,
		departure: alt.departure,
		connection: providerConnection ? watchConnectionFromConnection(providerConnection) : day.connection,
		occupancy: null,
		disrupted: false,
		provider: alt,
	}
}

const providerOf = (trip: OperatorTrip): NonNullable<DayObservation['provider']> => ({
	id: trip.providerId,
	name: trip.operator,
	...foreignPrice(trip),
})

const markCompleted = (stores: WatchStores, isoDay: string): void => {
	if (!stores.completedDays.includes(isoDay)) {
		stores.completedDays.push(isoDay)
	}
}

export interface DayRecording {
	watch: Watch
	base: AlertBase
	alertsOn: { everyLow: boolean, rises: boolean }
	stores: WatchStores
	nowMs: number
}

/**
 * Stores what one checked day found and returns the alert it earns, if any.
 * `alt` is the competing operator's best trip that day, used only when DB
 * priced nothing.
 */
export const recordDay = (day: DayCheck, alt: OperatorTrip | undefined, recording: DayRecording): FareAlert | null => {
	const { watch, stores, nowMs } = recording
	const { isoDay } = day
	const observed = observedFare(day, alt)
	if (day.completed && !observed?.provider) {
		markCompleted(stores, isoDay)
	}
	if (!observed) {
		return null
	}

	const previousPrice = stores.knownPrices[isoDay] ?? null
	stores.knownPrices[isoDay] = observed.price
	if (watch.options.firstClass && stores.firstClassVerifiedFrom[isoDay] === undefined) {
		stores.firstClassVerifiedFrom[isoDay] = nowMs
	}
	// Observation points only grow when a price moves. Freshness is different:
	// seeing the same complete fare again still makes this day's answer current.
	stores.lastSeenAt[isoDay] = nowMs
	// Every fare the run found, whether or not it is worth a notification.
	// Preise shows what was seen; a notification is a separate decision.
	stores.observations = appendObservation(stores.observations, isoDay, {
		at: nowMs,
		price: observed.price,
		connection: observed.connection,
		...(observed.provider ? { provider: providerOf(observed.provider) } : {}),
	})

	const reason = priceAlertReason({
		isoDay,
		price: observed.price,
		previousPrice,
		threshold: watch.threshold,
		alertsOn: recording.alertsOn,
	}, stores)
	if (!reason) {
		return null
	}
	const dayGuidance = bookingGuidance({
		...watch,
		observations: stores.observations,
		lastSeenAt: stores.lastSeenAt,
		firstClassVerifiedFrom: stores.firstClassVerifiedFrom,
	}, isoDay, nowMs)
	return {
		...recording.base,
		isoDay,
		price: observed.price,
		previousPrice,
		departure: observed.departure,
		reason,
		occupancy: observed.occupancy,
		disrupted: observed.disrupted,
		guidance: alertGuidance(dayGuidance),
		...operatorAlertFields(observed.provider),
	}
}
