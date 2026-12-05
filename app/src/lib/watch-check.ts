// Fare-drop detection. Runs unchanged in the Background Runner and in the
// foreground ("check now"), so there is one definition of when an alert fires.
//
// Request budget is the design constraint. A watch covering 28 days cannot be
// rescanned every 15 minutes - that would be 112 requests/hour against an API
// whose 429 bucket starts complaining after a few hundred requests a day. So
// each run checks a rotating slice of `daysPerRun` days and advances a cursor.
// At the default (6 days, 15 min) a watch costs ~24 requests/hour and a full
// 28-day window refreshes about every 75 minutes.

import { addDays, upcomingDays, todayInBerlin, weekdayIndex } from './calendar.js'
import { cheapestUnderFilters, formatClock, OCCUPANCY_ATTRIBUTIVE } from './filters.js'
import { createRequestPool, runPool, type RequestPool } from './throttle.js'
import {
	activeOperators, filterHiddenOperatorIntervals, scanOperatorDays,
} from './operator-registry.js'
import { operatorTripEndpointMatch, type OperatorProvider, type OperatorTrip } from './operators.js'
import { operatorTripConnection } from './operator-trip-connection.js'
import {
	appendObservation, pruneStaleDays, watchConnection, watchConnectionFromConnection,
} from './watch-history.js'
import { bookingGuidance, SIGNIFICANT_PRICE_GAP_RATIO } from './booking-guidance.js'
import { fareForTravelDay } from './travel-day.js'
import { FIRST_CLASS_BACKGROUND_REQUESTS } from './first-class-fares.js'
import type { DbApi } from './db-api.js'
import {
	hasDeutschlandTicket, MAX_REPEAT_WEEKS, noFilters,
	type FareFilters, type Watch, type WatchConfig, type WeekdayRule,
} from './types.js'

export const DEFAULT_DAYS_PER_RUN = 6

/**
 * How far a fare must climb before it counts as the cheap contingent selling out.
 *
 * Relative rather than a euro amount, because a Sparpreis moves in buckets and
 * the buckets scale with the route: 5 EUR is a whole price step on a 19.90 fare
 * and a rounding difference on a 119 EUR one. At 20 % the measured 29.90 -> 69.90
 * fires and a different train happening to be cheapest does not.
 */
export const RISE_ALERT_RATIO = SIGNIFICANT_PRICE_GAP_RATIO

export interface FareAlert {
	watchId: string
	route: string
	isoDay: string
	price: number
	/** Previous price for that day, when one was known. */
	previousPrice: number | null
	threshold: number | null
	/**
	 * Departure of the connection this price belongs to, when one is known.
	 *
	 * A day carries six time-of-day intervals and the traveller is rarely free
	 * across all of them. "27.99 EUR on Monday" that turns out to mean the 11:04
	 * is not wrong, it just answers a different question than the one the person
	 * with a 09:00 meeting asked - and after the second such alert they stop
	 * believing the third.
	 */
	departure: string | null
	/**
	 * Why this alert fired. A fare under the limit, a fare that merely got
	 * cheaper and a fare that climbed out of reach are three different pieces of
	 * news, and a notification that conflates them tells the traveller to buy
	 * when it only meant "keep watching".
	 */
	reason: 'threshold' | 'drop' | 'rise' | 'operator'
	/**
	 * The competing operator's fare and who runs it, on an operator alert only.
	 *
	 * The operator is carried rather than assumed: measured on one Berlin->Koeln
	 * day, half the bookable train itineraries Flix sells run under a partner
	 * brand, so a notification hardcoding "FlixTrain" would name the wrong
	 * company as often as the right one.
	 */
	operatorPrice: number | null
	operatorName: string | null
	operatorOriginalPrice?: { amount: number, currency: string }
	operatorApproximation?: { source: 'ECB', observedOn: string, unitsPerEuro: number }
	/**
	 * Expected occupancy of that same connection, 0-4, or null when DB has no
	 * forecast. Rides in the response the price came from, so it costs nothing.
	 */
	occupancy: number | null
	/**
	 * DB reports a MAJOR disruption for that connection.
	 *
	 * `HOCH` only. A NIEDRIG notice rides on every connection of a Bauarbeiten
	 * weekend and names lines the journey never touches, so honouring it would
	 * put a warning on every alert the app ever sends.
	 */
	disrupted: boolean
	/** Exact-day history context for the booking decision; never a forecast. */
	guidance?:
		| { kind: 'returned-low' }
		| { kind: 'above-prior-low', difference: number }
		| null
}

/**
 * Days a recurring rule covers, always counted from today.
 *
 * Re-expanded on every run rather than stored, which is the whole point: a rule
 * that reached eight weeks when it was created still reaches eight weeks two
 * months later, where a stored list would have run out and gone quiet.
 */
const repeatDays = ({ weekdays, weeks }: WeekdayRule, today: string): string[] => {
	const wanted = weekdays.filter(day => day >= 0 && day <= 6)
	if (wanted.length === 0) return []
	const span = Math.max(1, Math.min(MAX_REPEAT_WEEKS, Math.round(weeks))) * 7
	const days: string[] = []
	for (let i = 0; i <= span; i++) {
		const isoDay = addDays(today, i)
		if (wanted.indexOf(weekdayIndex(isoDay)) !== -1) days.push(isoDay)
	}
	return days
}

/**
 * The days one watch monitors: its recurring rule if it has one, else its exact
 * dates, else the rolling window. Dates that have passed are dropped rather than
 * requested - DB prices nothing for them and the watch would burn a request per
 * run.
 *
 * The one place that answers this question. The watch list renders from it too,
 * so a card can never claim to cover days the background run does not check.
 */
/**
 * The notification id for one alert.
 *
 * Must be a 32-bit int, and must be stable per (watch, day, direction) so a
 * repeated alert replaces the old one instead of stacking up - while "der Preis
 * ist gefallen" and "der Preis ist gestiegen" keep separate ids, because they
 * are opposite messages about the same day and a shared id lets whichever
 * arrives second silently erase the other.
 *
 * Defined once and used by BOTH the runner and the foreground path. They used
 * to carry a copy each and had already drifted - the foreground copy omitted
 * the rise suffix - which is exactly the bug this comment describes.
 */
export const alertNotificationId = (watchId: string, isoDay: string, reason: string): number => {
	const key = reason === 'rise' || reason === 'operator' || reason === 'flix'
		? `${watchId}:${isoDay}:${reason}`
		: `${watchId}:${isoDay}`
	let hash = 0
	for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) | 0
	return Math.abs(hash) % 2147483647
}

/**
 * Which watch and day a tapped notification belongs to.
 *
 * The id is a one-way hash, so it is resolved by hashing the candidates rather
 * than by decoding it. That is deliberate: the alternative is attaching a
 * payload to the notification, and the Background Runner's own
 * `CapacitorNotifications.schedule` is not documented to carry one - a guess
 * there would fail silently on one platform, which is the failure mode this
 * whole file exists to avoid.
 */
export const resolveAlertNotification = (
	id: number,
	watches: WatchConfig[],
	today: string,
): { watchId: string, isoDay: string, reason: string } | null => {
	for (const watch of watches) {
		for (const isoDay of watchedDays(watch, today)) {
			// `flix` keeps taps on notifications scheduled by older builds working.
			for (const reason of ['drop', 'rise', 'operator', 'flix']) {
				if (alertNotificationId(watch.id, isoDay, reason) === id) {
					// The reason travels with the hit (11a, 2026-09-18): a drop is
					// good news and a rise is not, and the caller may care.
					return { watchId: watch.id, isoDay, reason }
				}
			}
		}
	}
	return null
}

/**
 * What this watch reports, derived from what it is.
 *
 * Two checkboxes used to ask this, and neither could be answered without
 * knowing how the detection works. The shape of the watch already contains the
 * answer, and the watch list renders its description from this same function -
 * so the card can never promise something the background run does not do.
 *
 * `everyLow` - a limit is a statement about which prices are worth a message,
 * so a new low still above it is not one. Without a limit there is nothing else
 * the watch could ever say, so every new low is reported; that is the traveller
 * who named a travel day and cannot name a fair price for it.
 *
 * `rises` - a Sparpreis is a contingent, and the move that costs money is the
 * cheap one selling out rather than the fare falling. On a fixed travel day
 * that is the most actionable thing that can happen, because the day cannot be
 * swapped. On a rolling window there is always another day, so the same message
 * is noise - which is exactly why it used to be off by default and why nobody
 * could tell when to switch it on.
 */
export const alertsOn = (watch: WatchConfig): { everyLow: boolean, rises: boolean } => ({
	everyLow: watch.threshold === null,
	rises: (watch.dates !== undefined && watch.dates.length > 0) || watch.repeat !== undefined,
})

/**
 * The filters a watch may keep: the ones the background run can actually apply.
 *
 * `minPunctualPercent` and `minScore` are not among them. Both need the roughly 0.5 MB
 * delay table, which the Background Runner deliberately does not ship, and
 * `cheapestUnderFilters` has no parameter to pass a lookup through even in the
 * foreground - so a stored one matched every connection while the day view hid
 * some of them. The watch alerted on a train its own search result would not
 * have shown.
 *
 * Dropping them here rather than hiding the controls is the honest fix: they
 * work where the table is loaded, and a watch simply never claims them. Same
 * rule as `watchedDays` - a card may not promise something the run does not do.
 * Lift this once a route-scoped slice of the table can reach the runner.
 */
export const watchableFilters = (filters: FareFilters): FareFilters =>
	({ ...filters, minPunctualPercent: null, minScore: null })

export const watchedDays = (
	watch: WatchConfig & { completedDays?: string[] },
	today: string,
): string[] => {
	const completed = new Set(watch.completedDays ?? [])
	if (watch.repeat) {
		const days = repeatDays(watch.repeat, today)
		if (days.length > 0) return days.filter(isoDay => !completed.has(isoDay))
	}
	const days = watch.dates && watch.dates.length > 0
		? watch.dates.filter(isoDay => isoDay >= today).sort((a, b) => a.localeCompare(b))
		: upcomingDays(watch.days, today)
	return days.filter(isoDay => !completed.has(isoDay))
}

export interface CheckOptions {
	pool?: RequestPool
	daysPerRun?: number
	concurrency?: number
	spacingMs?: number
	now?: Date
	/**
	 * Competing operators to price alongside DB. Omitted or empty, the run
	 * behaves exactly as it did before this existed - which is also what a watch
	 * on a route nobody else serves gets.
	 */
	operators?: OperatorProvider[]
}

/**
 * How much cheaper the other operator has to be before it is worth waking
 * somebody up.
 *
 * A euro would be noise: the traveller would swap operator, seat comfort and
 * BahnCard validity to save less than a coffee, and after two such alerts they
 * stop reading the third. Five is the smallest gap that survived that test.
 */
export const OPERATOR_ALERT_MIN_SAVING = 5

const routeLabel = (watch: Watch): string => `${watch.origin.name} \u2192 ${watch.destination.name}`

/**
 * Checks one slice of each watch and returns the watches with updated state
 * plus any alerts that should be shown. Pure with respect to storage and
 * notifications - the caller persists and notifies.
 */
export const checkWatches = async (api: DbApi, watches: Watch[], {
	daysPerRun = DEFAULT_DAYS_PER_RUN,
	concurrency = 2,
	spacingMs = 500,
	now = new Date(),
	operators = [],
	pool,
}: CheckOptions = {}): Promise<{ watches: Watch[], alerts: FareAlert[], checkedDays: number, failedDays: number }> => {
	const today = todayInBerlin(now)
	const alerts: FareAlert[] = []
	const updated: Watch[] = []
	const pricePool = pool ?? createRequestPool({ concurrency, spacingMs })
	let checkedDays = 0
	let failedDays = 0

	for (const watch of watches) {
		if (watch.paused) {
			updated.push(watch)
			continue
		}
		const alerts$ = alertsOn(watch)
		const allDays = watchedDays(watch, today)
		const validDays = new Set(allDays)
		// The watch's own filters decide this too, so a traveller who switched a
		// provider off does not get alerts from it.
		const active = hasDeutschlandTicket(watch.options.travellers) ? [] : activeOperators(
			operators, watch.origin, watch.destination, watch.options,
			watch.filters?.hiddenOperators ?? [], 'background',
		)
		// SNCF needs a measured 12-second gap between anonymous sessions. Two
		// days keep the whole native run inside the platform budget; advancing the
		// same cursor by two still visits every watched day rather than sampling a
		// fixed subset forever.
		const pacedDaysPerRun = watch.options.firstClass
			// One day quote plus two possible tariffs stays within the old run budget.
			? Math.max(1, Math.floor(daysPerRun / (1 + FIRST_CLASS_BACKGROUND_REQUESTS)))
			: active.some(entry =>
			(entry.provider.scanPolicy?.spacingMs ?? 0) >= 5_000)
			? Math.min(2, daysPerRun)
			: daysPerRun

		// Rotating slice, wrapping around the end of the window.
		const start = allDays.length ? watch.cursor % allDays.length : 0
		const slice = Array.from(
			{ length: Math.min(pacedDaysPerRun, allDays.length) },
			(_, i) => allDays[(start + i) % allDays.length],
		)

		/*
		 * The competing operator, priced over the SAME slice and therefore on the
		 * same rotating budget: at most `daysPerRun` extra requests per watch per
		 * run, against a host with its own rate-limit bucket. A route Flix does
		 * not serve resolves to null from a shipped list and costs nothing.
		 */
		const hiddenOperators = watch.filters?.hiddenOperators ?? []
		/** Per ISO day, the cheapest competing departure the run found. */
		const altDays: Record<string, OperatorTrip> = {}

		const firstClassVerifiedFrom = pruneStaleDays(watch.firstClassVerifiedFrom ?? {}, validDays)
		// Legacy first-class amounts may be bare regional supplements. Keep the
		// observation history, but never compare fresh whole-ticket fares with
		// unverified legacy amounts or reuse their notification suppression.
		const trustedPriceDays = watch.options.firstClass ? new Set(Object.keys(firstClassVerifiedFrom)) : validDays
		const knownPrices = pruneStaleDays(watch.knownPrices, trustedPriceDays)
		const notifiedPrices = pruneStaleDays(watch.notifiedPrices, trustedPriceDays)
		const notifiedRises = pruneStaleDays(watch.notifiedRises ?? {}, trustedPriceDays)
		const notifiedFlix = pruneStaleDays(watch.notifiedFlix ?? {}, validDays)
		const altFares = pruneStaleDays(watch.altFares ?? {}, validDays)
		// Per-day freshness was added after watches were already stored, so absence
		// is unknown rather than permission to borrow the watch-wide check time.
		const lastSeenAt = pruneStaleDays(watch.lastSeenAt ?? {}, validDays)
		// A watch stored before this existed has none; it reads as an empty store
		// and refills over the next couple of runs.
		let observations = pruneStaleDays(watch.observations ?? {}, validDays)
		const completedDays = (watch.completedDays ?? []).filter(isoDay => isoDay >= today)

		const results = await runPool(
			slice.map(isoDay => async () => {
				const day = await fareForTravelDay(
					api, watch.origin.id, watch.destination.id, isoDay, watch.options, now,
					{ maxFareRequests: FIRST_CLASS_BACKGROUND_REQUESTS, paceFareRequest: pricePool.pace, filters: watch.filters },
				)
				const intervals = filterHiddenOperatorIntervals(
					day.intervals, operators, hiddenOperators,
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
			}),
			{ concurrency, spacingMs, pool: pricePool },
		)

		if (active.length > 0) {
			// The SAME rotating slice as DB, so a watch cannot multiply its own
			// request load. A failure here must not take the DB half down with
			// it: the price drop the traveller is waiting for matters more than
			// the comparison, and a day that fails is simply absent - which is
			// not the same as a day with no train.
			await scanOperatorDays(active, slice, watch.options, {
				accept: trip => operatorTripEndpointMatch(
					trip, watch.origin, watch.destination,
				).comparable,
				onDay: (isoDay, best) => {
					altDays[isoDay] = best
					altFares[isoDay] = {
						price: best.price,
						operator: best.operator,
						departure: best.departure,
						durationMs: best.durationMs,
						changes: best.changes,
						departureStation: best.departureStation,
						...(best.originalPrice ? { originalPrice: best.originalPrice } : {}),
						...(best.priceApproximation ? {
							approximation: {
								source: best.priceApproximation.source,
								observedOn: best.priceApproximation.observedOn,
								unitsPerEuro: best.priceApproximation.unitsPerEuro,
							},
						} : {}),
					}
				},
				defaultPolicy: { concurrency, spacingMs },
			})
		}

		let watchCheckedDays = 0
		for (const [index, result] of results.entries()) {
			if (!result.ok) {
				failedDays++
				const reason = result.error instanceof Error ? result.error.message : String(result.error)
				console.warn(`[watch] ${watch.origin.name} -> ${watch.destination.name} ${slice[index]}: ${reason}`)
				continue
			}
			watchCheckedDays++
			const { isoDay, price, departure, occupancy, disrupted, connection, completed } = result.value
			const providerOnly = price === null ? altDays[isoDay] ?? null : null
			if (completed && !providerOnly && !completedDays.includes(isoDay)) completedDays.push(isoDay)
			if (price === null && !providerOnly) continue
			const observedPrice = providerOnly?.price ?? price as number
			const observedDeparture = providerOnly?.departure ?? departure
			const providerConnection = providerOnly ? operatorTripConnection(providerOnly) : null
			const observedConnection = providerConnection
				? watchConnectionFromConnection(providerConnection)
				: connection
			const observedOccupancy = providerOnly ? null : occupancy
			const observedDisrupted = providerOnly ? false : disrupted

			const previousPrice = knownPrices[isoDay] ?? null
			knownPrices[isoDay] = observedPrice
			if (watch.options.firstClass && firstClassVerifiedFrom[isoDay] === undefined) firstClassVerifiedFrom[isoDay] = now.getTime()
			// Observation points only grow when a price moves. Freshness is different:
			// seeing the same complete fare again still makes this day's answer current.
			lastSeenAt[isoDay] = now.getTime()
			// Every fare the run found, whether or not it is worth a notification.
			// Preise shows what was seen; a notification is a separate decision.
			observations = appendObservation(observations, isoDay, {
				at: now.getTime(), price: observedPrice, connection: observedConnection,
				...(providerOnly ? {
					provider: {
						id: providerOnly.providerId,
						name: providerOnly.operator,
						...(providerOnly.originalPrice ? { originalPrice: providerOnly.originalPrice } : {}),
						...(providerOnly.priceApproximation ? {
							approximation: {
								source: providerOnly.priceApproximation.source,
								observedOn: providerOnly.priceApproximation.observedOn,
								unitsPerEuro: providerOnly.priceApproximation.unitsPerEuro,
							},
						} : {}),
					},
				} : {}),
			})
			const dayGuidance = bookingGuidance(
				{ ...watch, observations, lastSeenAt, firstClassVerifiedFrom }, isoDay, now.getTime(),
			)
			const alertGuidance: FareAlert['guidance'] = dayGuidance?.kind === 'returned-low'
				? { kind: 'returned-low' }
				: dayGuidance?.kind === 'above-prior-low'
					? { kind: 'above-prior-low', difference: dayGuidance.difference }
					: null
			const announce = (reason: FareAlert['reason']): void => {
				alerts.push({
					watchId: watch.id,
					route: routeLabel(watch),
					isoDay,
					price: observedPrice,
					previousPrice,
					departure: observedDeparture,
					threshold: watch.threshold,
					reason,
					occupancy: observedOccupancy,
					disrupted: observedDisrupted,
					guidance: alertGuidance,
					operatorPrice: providerOnly?.price ?? null,
					operatorName: providerOnly?.operator ?? null,
					...(providerOnly?.originalPrice ? {
						operatorOriginalPrice: providerOnly.originalPrice,
					} : {}),
					...(providerOnly?.priceApproximation ? {
						operatorApproximation: {
							source: providerOnly.priceApproximation.source,
							observedOn: providerOnly.priceApproximation.observedOn,
							unitsPerEuro: providerOnly.priceApproximation.unitsPerEuro,
						},
					} : {}),
				})
			}

			const underThreshold = watch.threshold !== null && observedPrice <= watch.threshold
			// A limit is a statement about which prices are worth a message, so a
			// new low still above it is not one. Without a limit every new low is
			// exactly what the watch is for.
			//
			// A move is only news against a price we actually observed. On the first
			// run every day is "new", and alerting then would fire once per watched
			// day for nothing.
			const dropped = alerts$.everyLow && previousPrice !== null && observedPrice < previousPrice
			const risen = alerts$.rises && previousPrice !== null &&
				observedPrice >= previousPrice * RISE_ALERT_RATIO

			// One message per step up, not one per observation.
			if (risen && (notifiedRises[isoDay] === undefined || observedPrice > notifiedRises[isoDay])) {
				notifiedRises[isoDay] = observedPrice
				// Move the "already announced" mark up to the risen price, so the
				// fare coming back down is news again while the fare merely sitting
				// at its new height is not.
				notifiedPrices[isoDay] = observedPrice
				announce('rise')
				// A price that just climbed is not also a new low, whatever the
				// limit happens to be.
				continue
			}

			if (!underThreshold && !dropped) continue
			// Only alert on a genuinely new low, so a fare that simply stays
			// below the threshold is not announced on every run.
			const alreadyNotified = notifiedPrices[isoDay]
			if (alreadyNotified !== undefined && observedPrice >= alreadyNotified) continue

			notifiedPrices[isoDay] = observedPrice
			announce(underThreshold ? 'threshold' : 'drop')
		}

		/*
		 * The competing-operator pass, separate from the loop above so a day can
		 * report a DB drop AND a cheaper operator without one suppressing the
		 * other - they are different pieces of news about the same day.
		 *
		 * Only days the DB half actually priced are considered: without a DB
		 * fare there is no saving to state, and a provider price with
		 * nothing to compare it to is not an alert, it is a fact.
		 */
		for (const isoDay of Object.keys(altDays)) {
			const summary = altDays[isoDay]
			const dbPrice = knownPrices[isoDay]
			if (dbPrice === undefined) continue
			const saving = dbPrice - summary.price
			if (saving < OPERATOR_ALERT_MIN_SAVING) continue
			// One message per new best competing fare, not one per run.
			const already = notifiedFlix[isoDay]
			if (already !== undefined && summary.price >= already) continue
			notifiedFlix[isoDay] = summary.price
			alerts.push({
				watchId: watch.id,
				route: routeLabel(watch),
				isoDay,
				price: dbPrice,
				previousPrice: null,
				departure: summary.departure,
				threshold: watch.threshold,
				reason: 'operator',
				occupancy: null,
				disrupted: false,
				guidance: null,
					operatorPrice: summary.price,
					operatorName: summary.operator,
					...(summary.originalPrice ? { operatorOriginalPrice: summary.originalPrice } : {}),
					...(summary.priceApproximation ? {
						operatorApproximation: {
							source: summary.priceApproximation.source,
							observedOn: summary.priceApproximation.observedOn,
							unitsPerEuro: summary.priceApproximation.unitsPerEuro,
						},
					} : {}),
			})
		}

		checkedDays += watchCheckedDays
		updated.push({
			...watch,
			completedDays,
			firstClassVerifiedFrom,
			knownPrices,
			notifiedPrices,
			notifiedRises,
			notifiedFlix,
			altFares,
			lastSeenAt,
			observations,
			cursor: allDays.length ? (start + slice.length) % allDays.length : 0,
			lastCheckedAt: watchCheckedDays > 0 ? now.getTime() : watch.lastCheckedAt,
		})
	}

	return { watches: updated, alerts, checkedDays, failedDays }
}

// Formatted by hand: the Background Runner's JS engine has no Intl, and this
// module is loaded there. Building an Intl.DateTimeFormat at module level threw
// "'Intl' is not defined" and took the entire runner down with it.
const WEEKDAYS_DE = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa']
const MONTHS_DE = ['Jan.', 'Feb.', 'M\u00e4rz', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sept.', 'Okt.', 'Nov.', 'Dez.']

const formatDay = (isoDay: string): string => {
	const date = new Date(`${isoDay}T12:00:00Z`)
	return `${WEEKDAYS_DE[date.getUTCDay()]}, ${date.getUTCDate()}. ${MONTHS_DE[date.getUTCMonth()]}`
}

const formatEuro = (value: number): string => `${value.toFixed(2).replace('.', ',')} \u20ac`
const formatNative = (value: { amount: number, currency: string }): string => {
	const amount = Number.isInteger(value.amount)
		? String(value.amount)
		: value.amount.toFixed(2).replace('.', ',')
	return `${amount} ${value.currency}`
}

/**
 * The title is the news, the body the facts (PN1, 2026-08 design).
 *
 * A rise leads with what happened and how far, because a price-first title is
 * the shape of good news and reads as one until the body is opened. A drop
 * says what kind of drop it is: a fare that came back is not a new low, and a
 * fall that stays above the earlier low is not one either. The route moves to
 * the body, where a collapsed notification still shows it after the price.
 */
export const formatAlertTitle = (alert: FareAlert): string => {
	if (alert.reason === 'rise') {
		const rise = alert.previousPrice !== null && alert.previousPrice > 0
			? ` (+${Math.round((alert.price / alert.previousPrice - 1) * 100)} %)`
			: ''
		return `Preis steigt: ${formatEuro(alert.price)}${rise}`
	}
	// The competing fare leads, because it IS the news - the DB price is what
	// the traveller already knew. The operator is named rather than assumed:
	// Flix sells partner-brand trains alongside FlixTrain, so "FlixTrain" here
	// would be wrong about half the time.
	if (typeof alert.operatorPrice === 'number') {
		const who = alert.operatorName ?? 'Anderer Anbieter'
		const price = alert.operatorOriginalPrice
			? `${formatNative(alert.operatorOriginalPrice)} (ca. ${formatEuro(alert.operatorPrice)})`
			: formatEuro(alert.operatorPrice)
		return `${price} bei ${who}`
	}
	const lead = alert.guidance?.kind === 'returned-low'
		? 'Wieder am Tiefstpreis'
		: alert.guidance?.kind === 'above-prior-low' ? 'Preis gefallen' : 'Neuer Tiefstpreis'
	return `${lead}: ${formatEuro(alert.price)}`
}

/**
 * The one circumstance that changes the decision, or nothing at all.
 *
 * ONE clause, never two: both platforms truncate a collapsed notification, and
 * the price has to survive that cut - so context is appended, never prepended.
 * A reported disruption outranks an occupancy figure, because it is the only
 * one of the two that can make the journey not happen.
 *
 * Past tense for the occupancy, deliberately. `DEFAULT_DAYS_PER_RUN` and
 * Android's 15-minute floor mean this message can be hours old, so it reports
 * what DB expected when the price was found rather than claiming a train is
 * empty right now.
 *
 * It labels, it does not suppress: the cheap disrupted day is still announced,
 * because whether the fare is worth a diversion is the traveller's decision.
 */
const contextOf = (alert: FareAlert): string => {
	if (alert.disrupted) return ' DB meldet eine St\u00f6rung.'
	// A number or nothing. 0 is DB's own "no forecast" and `undefined` is an
	// alert stored before this field existed - both say nothing rather than
	// printing a level that was never measured.
	const level = alert.occupancy
	if (typeof level !== 'number' || level < 1 || level >= OCCUPANCY_ATTRIBUTIVE.length) return ''
	return ` DB erwartete ${OCCUPANCY_ATTRIBUTIVE[level]} Auslastung.`
}

/** "0,01 EUR unter deinem Limit." - or "genau dein Limit.", never a zero distance. */
const limitClause = (price: number, threshold: number): string | null => {
	const under = Math.round((threshold - price) * 100) / 100
	if (under > 0) return `${formatEuro(under)} unter deinem Limit.`
	if (under === 0) return 'genau dein Limit.'
	return null
}

export const formatAlertBody = (alert: FareAlert): string => {
	// The departure, so it is clear which train the price belongs to. A watch
	// with a time window narrows the day to a couple of intervals, and without
	// the clock the alert cannot say whether it landed inside the window.
	const at = alert.departure ? `, ${formatClock(alert.departure)}` : ''
	const where = `${alert.route}, ${formatDay(alert.isoDay)}${at}`

	if (alert.reason === 'rise') {
		const before = alert.previousPrice === null ? '' : ` \u00b7 vorher ${formatEuro(alert.previousPrice)}`
		return `${where}${before}.${contextOf(alert)}`
	}

	if (alert.reason === 'operator' && typeof alert.operatorPrice === 'number') {
		// Both figures, because the saving is the whole message and a single
		// number cannot carry it. No occupancy or disruption clause: those
		// describe the DB connection, and this alert is about a different train.
		const saved = `${alert.operatorApproximation ? 'ca. ' : ''}${formatEuro(alert.price - alert.operatorPrice)}`
		return `${where} \u00b7 ${saved} g\u00fcnstiger als die ${formatEuro(alert.price)} bei der DB.`
	}

	const dropped = alert.previousPrice !== null && alert.previousPrice > alert.price
	const before = dropped ? ` \u00b7 vorher ${formatEuro(alert.previousPrice as number)}` : ''
	// A disruption can make the cheap journey not happen, so it outranks the
	// history hint in the one-clause notification body.
	const guidance = alert.disrupted ? null : alert.guidance
	const limit = alert.reason === 'threshold' && alert.threshold !== null
		? limitClause(alert.price, alert.threshold)
		: null
	const why = guidance?.kind === 'returned-low'
		? 'Wieder beim beobachteten Tiefstpreis; keine Prognose.'
		: guidance?.kind === 'above-prior-low'
			? `${formatEuro(guidance.difference)} \u00fcber fr\u00fcherem Tiefstpreis; keine Prognose.`
			: limit ?? (dropped ? null : 'Preis gefallen.')
	return `${where}${before}${why ? ` \u00b7 ${why}` : '.'}${guidance ? '' : contextOf(alert)}`
}
