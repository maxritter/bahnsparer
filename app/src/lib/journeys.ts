// A journey the traveller is actually taking, and what it turned out to cost
// them in time.
//
// This is the second half of the app's arc. A `WatchConfig` asks a question
// about a PRICE on a day nobody has committed to; a `TrackedJourney` is a trip
// that has been booked, and the question about it is what actually happened.
// They are separate stored shapes on purpose: merging them would put a
// travelled journey into the runner's price-scan budget, and the two have
// nothing in common but a route.
//
// ⛔ Why the app must record this as it happens, rather than reconstructing it
// afterwards. Measured 2026-08-13 against DB's own Vendo arrival board at Berlin
// Hbf: the board for the current day carries `ezAnkunftsDatum` - the real
// arrival - while the boards for the three preceding days answer HTTP 200 with
// the plain timetable and no realtime field at all. DB serves history for today
// and no further. Competing tools reconstruct a past trip by mirroring the open
// IRIS dataset on a server; this app has no server (`bahnsparer-project.md`),
// so it captures the journey while it runs instead.
//
// That trade is worth naming in both directions. What it buys: the delay is
// DB's own realtime for the traveller's actual train, not a statistical match
// against an aggregate. What it costs: a journey the app never knew about
// cannot be recovered afterwards, at all. `nicht-erfasst` is therefore a real
// state this module reports rather than a gap it papers over - see
// `arrivalDelayMinutes`.

import { todayInBerlin } from './calendar.js'
import { DELAY_25_MIN, singleTicketCompensation, type Compensation } from './fahrgastrechte.js'
import { delayLabel, formatEuro } from './filters.js'
import type { Connection, FareOptions, Leg, Occupancy } from './types.js'

/**
 * How long after the scheduled arrival the app keeps trying to capture.
 *
 * Three hours covers a badly delayed arrival plus at least one Android runner
 * cycle. Past it, DB's realtime for that train is gone by the end of the day
 * anyway, so continuing to poll spends a traveller's request budget on a
 * question that no longer has an answer.
 */
export const CAPTURE_GRACE_MS = 3 * 60 * 60 * 1000

export type JourneyStatus = 'gebucht' | 'laeuft' | 'gefahren' | 'nicht-erfasst'

/** One leg as booked, plus what was observed of it. */
export interface TrackedLeg {
	line: string
	category: string | null
	number: string | null
	from: string
	to: string
	fromExtId: string | null
	toExtId: string | null
	/** Scheduled, as chosen. */
	departure: string
	arrival: string
	/** Booking details reused by the live companion; absent on older records. */
	fromPlatform?: string | null
	toPlatform?: string | null
	fromPlatformActual?: string | null
	toPlatformActual?: string | null
	samePlatformAfter?: boolean
	direction?: string | null
	/** Latest expected occupancy known for this train; absent on older records. */
	occupancy?: Occupancy | null
	/**
	 * The seat DB reserved for this leg, when the booking carries one.
	 *
	 * Only ever filled from the traveller's own DB-account response, which names
	 * the coach and DB's own seat wording per leg. Absent means unknown, never
	 * "no reservation" - the booking-level `seatReservation` flag answers that.
	 */
	reservation?: { coach: string | null, seats: string | null } | null
	/**
	 * What actually happened, or null when the app never saw it.
	 *
	 * Null is NOT zero delay. A surface that renders a missing capture as "0 min"
	 * tells the traveller their train was on time when the truth is that nobody
	 * looked, and on that basis it would withhold a compensation claim they are
	 * owed. Everything downstream returns null rather than a default.
	 *
	 * Only the ARRIVAL is recorded. A departure would cost a second board request
	 * per leg against a budget this feature deliberately keeps small
	 * (`bahnsparer-db-api.md`), and nothing reads it: compensation is measured at
	 * the destination, and the transfer maths a live journey needs already comes
	 * from `journey-track.ts` while the trip is running.
	 */
	actualArrival: string | null
	cancelled: boolean
}

/** Stable provenance for a journey imported from the traveller's DB account. */
export interface DbAccountJourneySource {
	kind: 'db-account'
	/** The primary order or saved-trip identity. */
	externalRef: string
	/** Schedule fingerprint used to match the same ride across DB representations. */
	fingerprint: string
	/** Other DB identities that resolved to the same ride. */
	externalRefs?: string[]
	/** Explicitly cancelled DB booking; retain local data but exclude it from active journeys. */
	bookingCancelled?: boolean
}

/** What DB itself says about a passenger-rights claim for this order. */
export interface JourneyClaimStatus {
	/** DB's own verdict that a claim is possible; absent when it said nothing. */
	possible?: boolean
	/** How many claims already exist for this order. */
	filedCount?: number
	/** Whether DB allows a further submission alongside an existing one. */
	multipleAllowed?: boolean
}

/** Stable booking facts that remain useful after live service data has aged. */
export interface JourneyBookingDetails {
	offerName?: string
	travelClass?: 'first' | 'second'
	travellerCount?: number
	seatReservation?: boolean
	/** DB's order number - the first thing its claim form asks for. */
	orderNumber?: string
	/** When the ticket is valid, ISO; useful once a delay lifts the Zugbindung. */
	validFrom?: string
	validUntil?: string
	/** Outbound or return, only when DB's own wording says so unambiguously. */
	direction?: 'outbound' | 'return'
	/** Wheelchair spaces booked; absent means DB said nothing. */
	wheelchairSpaces?: number
	/** DB's own passenger-rights answer for this order. */
	claim?: JourneyClaimStatus
}

/** A ticket that was bought before the traveller chose the train to record. */
export interface ExistingTicket {
	kind: 'flex'
	/** Whether DB proved the booking or the traveller entered it locally. */
	source: 'db-account' | 'manual'
	/** Manual entries stay explicit about the traveller's own validity check. */
	validity: 'db-booking' | 'self-confirmed'
	/** Used only to explain BahnBonus context; points are never priced here. */
	boughtWithDb: boolean
}

export interface TrackJourneyDetails {
	/** The whole ticket price, independent of fares on the chosen train. */
	farePaidEur: number | null
	existingTicket: ExistingTicket
}

export type JourneyConnectionChangeKind =
	| 'stop-cancelled'
	| 'stop-missing'
	| 'departure-time'
	| 'arrival-time'
	| 'departure-platform'
	| 'arrival-platform'

/** One current DB fact that differs from the stored booked connection. */
export interface JourneyConnectionChange {
	kind: JourneyConnectionChangeKind
	legIndex: number
	station: string
	previous?: string | null
	current?: string | null
}

/** Result of the traveller explicitly re-reading a stored connection. */
export interface JourneyConnectionCheck {
	checkedAt: number
	resolvedLegs: number
	totalLegs: number
	changes: JourneyConnectionChange[]
}

export interface TrackedJourney {
	id: string
	/** When the traveller added it, epoch ms. */
	createdAt: number
	/** When DB says the booking was made, epoch ms; absent for local additions. */
	bookedAt?: number
	legs: TrackedLeg[]
	/** Original booked route, set when the traveller takes another connection. */
	bookedLegs?: TrackedLeg[]
	/** Last explicit route choice, so stale runner or cloud copies cannot undo it. */
	routeUpdatedAt?: number
	/** Why the route changed: only disruption rescue preserves a booked baseline. */
	routeChangeKind?: 'disruption-rescue' | 'ticket-choice'
	/**
	 * Best known fare for the single journey, in EUR.
	 *
	 * A complete price can come from the selected search connection or an
	 * attributable DB-account booking. It stays editable because the traveller
	 * may have bought another offer, while partial and ambiguous totals remain
	 * unknown rather than being presented as the price for the whole journey.
	 */
	farePaidEur: number | null
	/** Where the current fare came from; absent on older and unknown records. */
	fareSource?: 'search' | 'db-account' | 'manual'
	/** Per-field clock so cloud/account refreshes cannot overwrite a later edit. */
	fareUpdatedAt?: number
	/** A flexible ticket that already covers the selected train. */
	existingTicket?: ExistingTicket
	/** Money the traveller says has actually reached them, not a claim estimate. */
	compensationReceivedEur?: number | null
	/** Per-field clock so a stale device cannot undo a reimbursement entry. */
	compensationUpdatedAt?: number
	/** Last capture attempt, epoch ms, or null when none has run. */
	lastCheckedAt: number | null
	/** Runner-owned: last announced-delay board check, epoch ms. */
	delayCheckedAt?: number | null
	/** Runner-owned: last notified announced delay per leg (line:departure). */
	notifiedDelays?: Record<string, number>
	/** Search options used for this booking, needed for suitable rescue trains. */
	options?: FareOptions
	/** Product, class and reservation facts supplied by a paid DB order. */
	booking?: JourneyBookingDetails
	/** Present only when this record is linked to an imported DB-account journey. */
	source?: DbAccountJourneySource
	/** Current DB comparison, kept separate so booked times remain the baseline. */
	connectionCheck?: JourneyConnectionCheck
}

const ms = (iso: string): number => new Date(iso).getTime()

/** The train legs of a connection - the ones a journey is actually made of. */
const riddenLegs = (connection: Connection): Connection['legs'] =>
	connection.legs.filter(one => one.product !== 'WALK')

const trackedLeg = (one: Leg): TrackedLeg => ({
	line: one.line,
	category: one.category,
	number: one.number,
	from: one.from,
	to: one.to,
	fromExtId: one.fromExtId,
	toExtId: one.toExtId,
	departure: one.departure,
	arrival: one.arrival,
	fromPlatform: one.fromPlatform,
	toPlatform: one.toPlatform,
	fromPlatformActual: one.fromPlatformActual,
	toPlatformActual: one.toPlatformActual,
	samePlatformAfter: one.samePlatformAfter,
	direction: one.direction,
	occupancy: one.occupancy,
	actualArrival: null,
	cancelled: false,
})

/**
 * The identity of the journey a connection would be recorded as.
 *
 * ⛔ Read it from HERE on both sides. A recorded journey drops the walking
 * sections, so its first leg's departure is not `connection.departure` whenever
 * the connection opens with a Fussweg - and comparing the two made the "already
 * recording" check miss, which let one trip be recorded twice and offer two
 * claims for the same delay.
 *
 * Null when there is no train to record.
 */
export const trackingKey = (connection: Connection): string | null =>
	riddenLegs(connection)[0]?.departure ?? null

/**
 * Turn the connection the traveller just booked into a journey to record.
 *
 * Walking sections are dropped: they have no train to observe and no arrival to
 * be late. Everything else is kept as SCHEDULED, with the observed fields empty
 * - filling them is the capture's job, and pre-filling them from the plan is
 * precisely the "0 min late" lie this module exists to prevent.
 */
/**
 * The fare a tracked journey starts with: the search price, when it is real.
 *
 * Null - a covered, unpriced or partial fare - is what makes the summary ask
 * the traveller instead: the claim estimate needs a stated amount, and a
 * partial price is wrong by the unsold rest of the route.
 */
export const searchFareOf = (connection: Connection): number | null =>
	connection.price !== null && connection.price > 0 && !connection.hasPartialPrice
		? connection.price
		: null

/**
 * Reads a typed fare ("89,90"): the number, null for an empty field, NaN for
 * anything unreadable. One parser for every surface that asks, so the comma
 * rule and the two-decimal cap cannot drift between them.
 */
export const parseFareDraft = (draft: string): number | null => {
	const normalized = draft.trim().replace(',', '.')
	if (normalized === '') return null
	return /^\d+(?:\.\d{1,2})?$/.test(normalized) ? Number.parseFloat(normalized) : Number.NaN
}

export const trackJourney = (
	connection: Connection,
	nowMs: number,
	options?: FareOptions,
	details?: TrackJourneyDetails,
): TrackedJourney => {
	const farePaidEur = details ? details.farePaidEur : searchFareOf(connection)
	return {
		id: globalThis.crypto?.randomUUID?.() ?? `j${nowMs}`,
		createdAt: nowMs,
		legs: riddenLegs(connection).map(trackedLeg),
		farePaidEur,
		...(farePaidEur !== null
			? { fareSource: details ? 'manual' as const : 'search' as const, fareUpdatedAt: nowMs }
			: {}),
		...(details ? { existingTicket: details.existingTicket } : {}),
		lastCheckedAt: null,
		...(options ? { options } : {}),
	}
}

/** The route that was booked, before any missed-connection replacement. */
export const bookedJourneyLegs = (journey: TrackedJourney): TrackedLeg[] =>
	journey.bookedLegs ?? journey.legs

/**
 * Continue a tracked journey on the connection the traveller actually took.
 *
 * `transferIndex` is the last leg that is still ridden; everything after it is
 * replaced. -1 replaces the whole route - a single cancelled train has no
 * travelled prefix to keep.
 */
export const takeRescueConnection = (
	journey: TrackedJourney,
	transferIndex: number,
	connection: Connection,
	nowMs: number,
): TrackedJourney | null => {
	const replacement = riddenLegs(connection).map(trackedLeg)
	if (transferIndex < -1 || transferIndex >= journey.legs.length || replacement.length === 0) return null
	return {
		...journey,
		bookedLegs: (journey.bookedLegs ?? journey.legs).map(one => ({ ...one })),
		legs: [
			...journey.legs.slice(0, transferIndex + 1).map(one => ({ ...one })),
			...replacement,
		],
		routeUpdatedAt: nowMs,
		routeChangeKind: 'disruption-rescue',
		lastCheckedAt: null,
	}
}

/**
 * Pick a different train for a ticket that is flexible by design.
 *
 * Unlike disruption rescue, this is not a deviation from a booked timetable:
 * the new selection becomes the only compensation baseline. Ticket provenance,
 * paid fare and account identity stay attached to the journey.
 */
export const replaceExistingTicketConnection = (
	journey: TrackedJourney,
	connection: Connection,
	nowMs: number,
): TrackedJourney | null => {
	if (!journey.existingTicket) return null
	const replacement = riddenLegs(connection).map(trackedLeg)
	if (replacement.length === 0) return null
	const { bookedLegs: _bookedLegs, connectionCheck: _connectionCheck,
		delayCheckedAt: _delayCheckedAt, notifiedDelays: _notifiedDelays, ...stable } = journey
	return {
		...stable,
		legs: replacement,
		routeUpdatedAt: nowMs,
		routeChangeKind: 'ticket-choice',
		lastCheckedAt: null,
	}
}

/** Rebuilds the train legs the live companion needs from a stored journey. */
export const trackedJourneyLegs = (journey: TrackedJourney): Leg[] => journey.legs.map(one => ({
	line: one.line,
	product: one.category ?? 'TRAIN',
	category: one.category,
	number: one.number,
	from: one.from,
	to: one.to,
	fromExtId: one.fromExtId,
	toExtId: one.toExtId,
	fromUic: null,
	toUic: null,
	departure: one.departure,
	arrival: one.arrival,
	fromPlatform: one.fromPlatform ?? null,
	toPlatform: one.toPlatform ?? null,
	fromPlatformActual: one.fromPlatformActual ?? null,
	toPlatformActual: one.toPlatformActual ?? null,
	departureRealtime: null,
	arrivalRealtime: one.actualArrival
		? { actual: one.actualArrival, delayMinutes: Math.round((ms(one.actualArrival) - ms(one.arrival)) / 60_000) }
		: null,
	samePlatformAfter: one.samePlatformAfter ?? false,
	direction: one.direction ?? null,
	amenities: [],
	occupancy: one.occupancy ?? null,
	cancelled: one.cancelled,
}))

/**
 * Whether a value read back from storage is a journey the rest of this module
 * can answer questions about.
 *
 * ⛔ Every accessor below indexes `legs[0]` and `legs[legs.length - 1]`, so a
 * record with no legs throws - and the first thing a background run does is walk
 * this list, which would take the whole price check down with it. Both loaders
 * only checked `Array.isArray` on the outer list, so a record from an older
 * shape (or a connection that was all Fussweg) got that far. Filter here, once.
 */
export const isTrackedJourney = (value: unknown): value is TrackedJourney => {
	const journey = value as TrackedJourney | null
	return !!journey && typeof journey.id === 'string'
		&& Array.isArray(journey.legs) && journey.legs.length > 0
}

/** Discard invalid records and future arrivals persisted as final by older versions. */
export const readableJourneys = (value: unknown, nowMs = Date.now()): TrackedJourney[] =>
	(Array.isArray(value) ? value : []).filter(isTrackedJourney).map(journey => {
		const pending = (leg: TrackedLeg): boolean =>
			leg.actualArrival !== null && !(ms(leg.actualArrival) <= nowMs)
		return journey.legs.some(pending)
			? { ...journey, legs: journey.legs.map(leg => pending(leg) ? { ...leg, actualArrival: null } : leg) }
			: journey
	})

/**
 * Merge observations from another copy without changing the incoming list.
 *
 * The WebView owns that list and the fare, while both the WebView and runner can
 * observe a journey. Once either side has seen an arrival or cancellation, a
 * stale copy from the other side must never turn it back into "nicht erfasst".
 */
export const mergeJourneyObservations = (
	incoming: TrackedJourney[], existing: TrackedJourney[],
): TrackedJourney[] => {
	const known = new Map(existing.map(one => [one.id, one]))
	return incoming.map(one => {
		const captured = known.get(one.id)
		if (!captured) return one
		const oneRouteAt = one.routeUpdatedAt ?? 0
		const capturedRouteAt = captured.routeUpdatedAt ?? 0
		const route = capturedRouteAt > oneRouteAt ? captured : one
		const sameRoute = oneRouteAt === capturedRouteAt
		const sameLeg = (left: TrackedLeg, right: TrackedLeg): boolean =>
			left.departure === right.departure && left.arrival === right.arrival
			&& left.from === right.from && left.to === right.to && left.line === right.line
		const observed = (leg: TrackedLeg): TrackedLeg => {
			const candidates = [one, captured]
				.flatMap(candidate => candidate.legs)
				.filter(candidate => sameLeg(candidate, leg))
			return {
				...leg,
				actualArrival: candidates.find(candidate => candidate.actualArrival !== null)?.actualArrival ?? null,
				cancelled: candidates.some(candidate => candidate.cancelled),
			}
		}
		return {
			...one,
			legs: route.legs.map(observed),
			...(route.bookedLegs ? { bookedLegs: route.bookedLegs.map(leg => ({ ...leg })) } : {}),
			...(route.routeUpdatedAt !== undefined ? { routeUpdatedAt: route.routeUpdatedAt } : {}),
			routeChangeKind: route.routeChangeKind,
			lastCheckedAt: sameRoute
				? Math.max(one.lastCheckedAt ?? 0, captured.lastCheckedAt ?? 0) || null
				: route.lastCheckedAt,
			// The delay-alert bookkeeping is runner-owned like the captures; a
			// route change resets it, because it describes different trains.
			...(sameRoute && captured.delayCheckedAt !== undefined
				? { delayCheckedAt: captured.delayCheckedAt }
				: {}),
			...(sameRoute && captured.notifiedDelays
				? { notifiedDelays: captured.notifiedDelays }
				: {}),
		}
	})
}

/** The legs in order; the journey's own departure and arrival are its ends. */
export const scheduledDeparture = (journey: TrackedJourney): number =>
	ms(bookedJourneyLegs(journey)[0].departure)

export const scheduledArrival = (journey: TrackedJourney): number =>
	ms(bookedJourneyLegs(journey)[bookedJourneyLegs(journey).length - 1].arrival)

/**
 * Where this journey is in its life.
 *
 * `nicht-erfasst` is reached only after the capture window has closed WITHOUT a
 * final arrival being observed. Before that the journey is still `laeuft`,
 * because a capture may yet land - reporting "not recorded" while the train is
 * still running would be wrong in the same way reporting zero delay is.
 */
export const journeyStatus = (journey: TrackedJourney, nowMs: number): JourneyStatus => {
	const last = journey.legs[journey.legs.length - 1]
	if (nowMs < scheduledDeparture(journey)) return 'gebucht'
	if (last.actualArrival !== null && ms(last.actualArrival) <= nowMs || last.cancelled) return 'gefahren'
	if (nowMs < ms(last.arrival) + CAPTURE_GRACE_MS) return 'laeuft'
	return 'nicht-erfasst'
}

/**
 * The journey the Fahrten tab opens by itself on its travel day (2026-09
 * design): the running journey first, else the day's next booked departure.
 * The travel day is read in Europe/Berlin, like every fahrplan date.
 */
export const isCancelledDbBooking = (journey: TrackedJourney): boolean =>
	journey.source?.kind === 'db-account' && journey.source.bookingCancelled === true

export const travelDayCompanionJourney = (
	journeys: TrackedJourney[], nowMs: number,
): TrackedJourney | null => {
	const today = todayInBerlin(new Date(nowMs))
	const candidates = journeys
		.filter(journey => {
			if (isCancelledDbBooking(journey)) return false
			const status = journeyStatus(journey, nowMs)
			if (status === 'laeuft') return true
			return status === 'gebucht' && journey.legs[0].departure.slice(0, 10) === today
		})
		.sort((left, right) => left.legs[0].departure.localeCompare(right.legs[0].departure))
	return candidates.find(journey => journeyStatus(journey, nowMs) === 'laeuft') ?? candidates[0] ?? null
}

/**
 * How many minutes late the traveller actually arrived, or null.
 *
 * Null means the app did not observe the arrival - never that it was punctual.
 * This is the single function every claim and every surface reads, so the
 * distinction cannot be lost at one call site and kept at another.
 *
 * A negative value (an early arrival) is reported as 0 rather than as a
 * negative: no compensation follows from arriving early, and "-3 min zu spaet"
 * is not a sentence.
 */
export const arrivalDelayMinutes = (journey: TrackedJourney): number | null => {
	const last = journey.legs[journey.legs.length - 1]
	if (last.actualArrival === null) return null
	const minutes = Math.round((ms(last.actualArrival) - scheduledArrival(journey)) / 60_000)
	return Math.max(0, minutes)
}

/**
 * The possible statutory compensation for this journey, or null.
 *
 * Null when the arrival was never observed, or when the traveller has not said
 * what they paid. Both are genuinely unknown rather than zero, and a "0,00 EUR"
 * shown for either would read as "you are owed nothing".
 */
export const journeyCompensation = (journey: TrackedJourney): Compensation | null => {
	if (isCancelledDbBooking(journey)) return null
	const delay = arrivalDelayMinutes(journey)
	if (delay === null || journey.farePaidEur === null) return null
	return singleTicketCompensation(journey.farePaidEur, delay)
}

/** The net ticket cost, only after the traveller records money received. */
export const effectiveJourneyPrice = (journey: TrackedJourney): number | null => {
	if (isCancelledDbBooking(journey)) return null
	if (journey.farePaidEur === null || typeof journey.compensationReceivedEur !== 'number') return null
	return Math.max(0, Math.round((journey.farePaidEur - journey.compensationReceivedEur) * 100) / 100)
}

export interface ClaimNotification {
	id: number
	title: string
	body: string
}

/** Stable local notification id for one completed journey claim. */
export const claimNotificationId = (journeyId: string): number => {
	let hash = 0
	for (const char of `claim:${journeyId}`) hash = (hash * 31 + char.charCodeAt(0)) | 0
	return -(Math.abs(hash) % 2147483646) - 1
}

/** A captured delay below this is not worth a notification - the same floor as
 * the announced-delay alerts, so the two streams agree on what "late" means. */
export const CAPTURED_NOTIFY_MIN = 5

/**
 * The one notification for the first capture of a journey's arrival: the
 * possible claim from 60 minutes of CAPTURED delay (N2, 2026-08 design), the
 * plain fact below it. Never for an arrival nobody observed - a missed
 * capture is missing data, not a punctual train, and gets no notice at all.
 */
export const claimNotificationFor = (
	previous: TrackedJourney,
	current: TrackedJourney,
): ClaimNotification | null => {
	if (previous.legs[previous.legs.length - 1]?.actualArrival !== null) return null
	const delay = arrivalDelayMinutes(current)
	if (delay === null || delay < CAPTURED_NOTIFY_MIN) return null
	const id = claimNotificationId(current.id)
	if (delay < DELAY_25_MIN) {
		return {
			id,
			title: `Ankunft erfasst: +${delay} min`,
			body: `Unter ${DELAY_25_MIN} min \u2013 kein Anspruch nach Fahrgastrechten. Deine Bilanz ist aktualisiert.`,
		}
	}
	const booked = bookedJourneyLegs(current)
	const compensation = journeyCompensation(current)
	return {
		id,
		title: compensation && !compensation.belowMinimum
			? `M\u00f6gliche Entsch\u00e4digung: ${formatEuro(compensation.gross)} \u20ac`
			: `Fahrgastrechte pr\u00fcfen: ${booked[0].from} \u2192 ${booked[booked.length - 1].to}`,
		body: `${delayLabel(delay)} Versp\u00e4tung erfasst. Die Fakten f\u00fcr den DB-Antrag liegen bereit.`,
	}
}

/** Resolve a tapped claim notification against the locally stored journeys. */
export const resolveClaimNotification = (id: number, journeys: TrackedJourney[]): string | null =>
	journeys.find(journey => claimNotificationId(journey.id) === id)?.id ?? null

/**
 * Whether a capture attempt is worth spending a request on right now.
 *
 * The request budget in `bahnsparer-db-api.md` is not suspended for this
 * feature: a tracked journey costs requests only inside its own travel window,
 * never on every background run. Outside that window this returns false and the
 * runner moves on to the price checks it exists for.
 */
export const needsCapture = (journey: TrackedJourney, nowMs: number): boolean => {
	if (isCancelledDbBooking(journey)) return false
	const status = journeyStatus(journey, nowMs)
	if (status !== 'laeuft') return false
	// One attempt per leg is not enough - a leg's arrival is only final once the
	// train has got there - but re-asking within a few minutes buys nothing.
	return journey.lastCheckedAt === null || nowMs - journey.lastCheckedAt >= 10 * 60_000
}

/** The journeys a run should look at, cheapest test first. */
export const dueForCapture = (journeys: TrackedJourney[], nowMs: number): TrackedJourney[] =>
	journeys.filter(journey => needsCapture(journey, nowMs))
