// What DB's current plan says about a tracked journey before its travel day,
// and the one notification that reports it. The Background Runner pass that
// reads the plan lives in `journey-plan-check.ts`.
//
// Runner boundary: no DOM, Intl or URL here (`bahnsparer-android.md`). The
// Berlin day comes from `calendar-dates.ts`, which computes it by hand.

import { berlinOffsetMs, todayInBerlin } from './calendar-dates.js'
import { MIN_TRANSFER_MIN } from './journey-delay-alert.js'
import { negativeNotificationId } from './journeys-notification-id.js'

/** Most severe first: the order the notification title and the card use. */
const DEPARTURE_TIME = 'departure-time'

export const PLAN_CHANGE_ORDER = ['cancelled', 'message', DEPARTURE_TIME, 'arrival-time', 'platform'] as const

export type JourneyPlanChangeKind = typeof PLAN_CHANGE_ORDER[number]

/** One fact in DB's current plan that differs from the tracked journey. */
export interface JourneyPlanChange {
	kind: JourneyPlanChangeKind
	/** The booked train the fact belongs to. */
	line: string
	/** `line:departure` of the booked leg, so a route change leaves the fact behind. */
	legKey: string
	/** Where it applies: the leg's start, or the stop whose time or platform changed. */
	station: string
	/** The leg's end, for a cancelled section. */
	to?: string
	/** Booked and current value: a time (ISO) or a platform. */
	previous?: string
	current?: string
	/** DB's own HOCH text, verbatim. */
	text?: string
}

/** Runner-owned: the last read of DB's plan before the travel day. */
export interface JourneyPlanCheck {
	/** The legs that were read, so a later route change makes the result stale. */
	route: string
	/** Last attempt, epoch ms. */
	attemptedAt: number
	/** Last read in which every leg got an answer, epoch ms; null until one did. */
	checkedAt: number | null
	/** When the facts below were read, epoch ms. */
	readAt: number | null
	changes: JourneyPlanChange[]
	/** Changes already announced, so each one notifies once. */
	notified: string[]
}

export const legKeyOf = (leg: { line: string, departure: string }): string => `${leg.line}:${leg.departure}`

/** The route a plan check belongs to; any change of train or time is a new one. */
export const planRouteOf = (legs: ReadonlyArray<{ line: string, departure: string }>): string =>
	legs.map(legKeyOf).join('|')

/** Stable identity of one change for the once-only notification. */
export const planChangeKey = (change: JourneyPlanChange): string =>
	[change.kind, change.legKey, change.station, change.current ?? change.text ?? ''].join('|')

/** Platform changes stay on the card; they never notify (design decision 3). */
export const isNotifiable = (change: JourneyPlanChange): boolean => change.kind !== 'platform'

const severity = (change: JourneyPlanChange): number => PLAN_CHANGE_ORDER.indexOf(change.kind)

export const bySeverity = (changes: JourneyPlanChange[]): JourneyPlanChange[] =>
	[...changes].sort((left, right) => severity(left) - severity(right))

/** The changes a card still shows: the latest read, for the journey's current route only. */
export const currentPlanChanges = (
	check: JourneyPlanCheck | undefined, legs: ReadonlyArray<{ line: string, departure: string }>,
): JourneyPlanChange[] =>
	check?.route === planRouteOf(legs) ? bySeverity(check.changes) : []

export const planNotificationId = (journeyId: string): number => negativeNotificationId(`plan:${journeyId}`)

/** Resolve a tapped plan notification against the locally stored journeys. */
export const resolvePlanNotification = (id: number, journeys: ReadonlyArray<{ id: string }>): string | null =>
	journeys.find(journey => planNotificationId(journey.id) === id)?.id ?? null

export const hhmm = (iso: string | undefined): string => (iso ? wallClock(iso).slice(11, 16) : '')

const HAS_ZONE = /(?:Z|[+-]\d{2}:?\d{2})$/

/**
 * `YYYY-MM-DDTHH:MM:SS` in Berlin time. DB writes its times without a zone,
 * stored legs usually with one; comparing them as instants would depend on
 * the device's own zone.
 */
export const wallClock = (iso: string): string => {
	if (!HAS_ZONE.test(iso)) {
		return iso.slice(0, 19)
	}
	const instant = new Date(iso)
	return new Date(instant.getTime() + berlinOffsetMs(instant)).toISOString().slice(0, 19)
}

/** Minutes on one Berlin clock, comparable whatever zone either string carries. */
export const wallMs = (iso: string): number => Date.parse(`${wallClock(iso)}Z`)

type PlannedLeg = { line: string, to: string, departure: string, arrival: string }

const plannedTime = (
	changes: JourneyPlanChange[], leg: PlannedLeg, kind: typeof DEPARTURE_TIME | 'arrival-time',
): number => {
	const moved = changes.find(change => change.kind === kind && change.legKey === legKeyOf(leg))
	return wallMs(moved?.current ?? (kind === DEPARTURE_TIME ? leg.departure : leg.arrival))
}

/**
 * Stations whose transfer no longer works after DB's new planned times: less
 * than `MIN_TRANSFER_MIN` left, or less than the booked transfer when that
 * was already shorter.
 */
export const brokenTransfers = (changes: JourneyPlanChange[], legs: ReadonlyArray<PlannedLeg>): string[] =>
	legs.slice(0, -1).flatMap((leg, index) => {
		const next = legs[index + 1]
		const booked = (wallMs(next.departure) - wallMs(leg.arrival)) / 60_000
		const planned = (plannedTime(changes, next, DEPARTURE_TIME) - plannedTime(changes, leg, 'arrival-time')) / 60_000
		return planned < booked && planned < Math.min(MIN_TRANSFER_MIN, booked) ? [leg.to] : []
	})

/** DB's text without the closing full stop, so the quote can end the sentence. */
const quoted = (text: string): string => `\u201e${text.trim().replace(/[.\s]+$/, '')}\u201c`

const dayWord = (departure: string, nowMs: number): string =>
	wallClock(departure).slice(0, 10) === todayInBerlin(new Date(nowMs)) ? 'Heute' : 'Morgen'

const titleOf = (change: JourneyPlanChange): string => {
	switch (change.kind) {
		case 'cancelled':
			return `${change.line} f\u00e4llt aus`
		case 'message':
			return `DB-Meldung zu ${change.line}`
		case DEPARTURE_TIME:
			return `${change.line} ab ${hhmm(change.current)} statt ${hhmm(change.previous)}`
		default:
			return `${change.line} an ${hhmm(change.current)} statt ${hhmm(change.previous)}`
	}
}

const bodyOf = (change: JourneyPlanChange): string => {
	switch (change.kind) {
		case 'cancelled':
			return `Laut DB zwischen ${change.station} und ${change.to ?? ''}. \u00d6ffne die Fahrt f\u00fcr eine Alternative.`
		case 'message':
			return `${quoted(change.text ?? '')}. \u00d6ffne die Fahrt f\u00fcr Details.`
		default:
			return `In ${change.station}, laut DB-Fahrplan.`
	}
}

const moreSentence = (count: number): string =>
	count === 1 ? 'Dazu 1 weitere \u00c4nderung.' : `Dazu ${count} weitere \u00c4nderungen.`

export interface PlanAlert {
	id: number
	title: string
	body: string
}

/**
 * One notification for a journey's new plan changes, or null without any.
 * The title names the most severe change; further ones are counted, never
 * listed, so the notification stays one line on the lock screen.
 */
export const planAlertFor = (
	journeyId: string, departure: string, changes: JourneyPlanChange[], nowMs: number,
): PlanAlert | null => {
	const [first, ...rest] = bySeverity(changes.filter(isNotifiable))
	if (!first) {
		return null
	}
	const body = rest.length > 0 ? `${bodyOf(first)} ${moreSentence(rest.length)}` : bodyOf(first)
	return { id: planNotificationId(journeyId), title: `${dayWord(departure, nowMs)}: ${titleOf(first)}`, body }
}
