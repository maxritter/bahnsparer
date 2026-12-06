// The Background Runner's look at DB's plan for a tracked journey before its
// travel day (idea 2026-12-05, design pendler-vorher-nachher/faehrt-morgen).
//
// Once per journey whose first train departs within the next day, but not yet
// inside the 90-minute delay window (`DELAY_LOOKAHEAD_MS`): DB has no realtime
// for a train that has not started (5 of 5 probes, docs/db-api-findings.md),
// so this reads only what DB already plans - a cancelled section, a HOCH
// message, a changed planned time or platform. NIEDRIG notes hang on every
// connection of the day and never count.
//
// Unknown stays silent: a train missing from DB's answer is not a
// cancellation, and a failed request leaves the card as it was. A journey
// with a successful read spends nothing more; a failed one is retried at most
// every `PLAN_RETRY_MS` until the delay window takes over.
//
// Request cost per tracked journey and check: one connection search per train
// plus a station lookup for each distinct station - 3 for a direct train, 5
// with one change. Zero without a journey departing within the next day.
//
// Runner boundary: `DbApi.journeysAt`, never `db-vendo.ts` (it uses Intl).

import type { DbApi } from './db-api.js'
import { DELAY_LOOKAHEAD_MS } from './journey-delay.js'
import {
	isNotifiable, legKeyOf, planAlertFor, planChangeKey, planRouteOf,
	wallClock, wallMs,
	type JourneyPlanChange, type JourneyPlanCheck, type PlanAlert,
} from './journey-plan-change.js'
import { stationFor } from './journey-resolve-search.js'
import { closestWithinWindow, linesMatch, MATCH_WINDOW_MS } from './journey-resolve-match.js'
import { isCancelledDbBooking, journeyStatus, type TrackedJourney, type TrackedLeg } from './journeys.js'
import { defaultFareOptions, type Connection, type FareOptions, type Leg } from './types.js'

/** How far ahead the plan is read: the next day, not the week. */
export const PLAN_LOOKAHEAD_MS = 24 * 60 * 60_000
/** A read that failed may be tried again after this long. */
export const PLAN_RETRY_MS = 3 * 60 * 60_000
/** At most this many journeys per wake; the rest follow on the next one. */
export const PLAN_JOURNEYS_PER_RUN = 2

const ms = (iso: string): number => Date.parse(iso)

/** Berlin wall clock to the minute, whether the string carries a zone or not. */
const wallMinute = (iso: string): string => wallClock(iso).slice(0, 16)

/** Wall-clock time as a zone-free instant, so matching ignores the device's zone. */
const asWallInstant = (iso: string): string => `${wallClock(iso)}Z`

const needsRead = (journey: TrackedJourney, nowMs: number): boolean => {
	const check = journey.planCheck
	if (!check || check.route !== planRouteOf(journey.legs)) {
		return true
	}
	return check.checkedAt === null && check.attemptedAt + PLAN_RETRY_MS <= nowMs
}

/** Booked journeys departing within the next day but before the delay window. */
export const dueForPlanCheck = (journeys: TrackedJourney[], nowMs: number): TrackedJourney[] =>
	journeys.filter(journey => {
		if (isCancelledDbBooking(journey) || journeyStatus(journey, nowMs) !== 'gebucht') {
			return false
		}
		const ahead = ms(journey.legs[0].departure) - nowMs
		return ahead > DELAY_LOOKAHEAD_MS && ahead <= PLAN_LOOKAHEAD_MS && needsRead(journey, nowMs)
	})

/** Every train, direct only: the answer then belongs to exactly this train. */
const searchOptionsFor = (journey: TrackedJourney): FareOptions => ({
	...(journey.options ?? defaultFareOptions()),
	products: defaultFareOptions().products,
	bikeCarriage: false,
	deutschlandTicketOnly: false,
	maxTransfers: 0,
	minTransferMinutes: null,
	via: [],
	arriveBy: false,
})

type Found = { connection: Connection, leg: Leg }

const trainLegOf = (connection: Connection, booked: TrackedLeg): Leg | undefined =>
	connection.legs.find(leg => leg.product !== 'WALK' && linesMatch(leg.line, booked.line))

/** The booked train in DB's answer, or null when it is not there. */
const findTrain = (connections: Connection[], booked: TrackedLeg): Found | null => {
	const found = connections
		.map(connection => ({ connection, leg: trainLegOf(connection, booked) }))
		.filter((one): one is Found => one.leg !== undefined)
	return closestWithinWindow(found, one => asWallInstant(one.leg.departure), wallMs(booked.departure)) ?? null
}

/**
 * Searches from half an hour before the booked departure, so a train DB has
 * moved earlier is still in the first page of the answer.
 */
const readLeg = async (
	api: DbApi, options: FareOptions, booked: TrackedLeg,
): Promise<Found | null> => {
	const [from, to] = await Promise.all([
		stationFor(api, booked.from, booked.fromExtId),
		stationFor(api, booked.to, booked.toExtId),
	])
	if (!from || !to) {
		return null
	}
	// `journeysAt` reads a zone-free string as Berlin local time.
	const at = new Date(wallMs(booked.departure) - MATCH_WINDOW_MS).toISOString().slice(0, 19)
	return findTrain(await api.journeysAt(from.id, to.id, at, options), booked)
}

const timeChange = (
	kind: 'departure-time' | 'arrival-time', booked: TrackedLeg, station: string, previous: string, current: string,
): JourneyPlanChange | null =>
	current && wallMinute(current) !== wallMinute(previous)
		? { kind, line: booked.line, legKey: legKeyOf(booked), station, previous, current }
		: null

const platformChange = (booked: TrackedLeg, found: Leg): JourneyPlanChange | null => {
	const previous = booked.fromPlatform ?? null
	const current = found.fromPlatformActual ?? found.fromPlatform ?? null
	return previous && current && previous !== current
		? { kind: 'platform', line: booked.line, legKey: legKeyOf(booked), station: booked.from, previous, current }
		: null
}

/** What DB's answer for one booked train changes about it. */
const changesOf = (booked: TrackedLeg, { connection, leg }: Found): JourneyPlanChange[] => {
	const at = { line: booked.line, legKey: legKeyOf(booked) }
	if (leg.cancelled) {
		return [{ kind: 'cancelled', ...at, station: booked.from, to: booked.to }]
	}
	const messages: JourneyPlanChange[] = connection.notices
		.filter(notice => notice.priority === 'HOCH')
		.map(notice => ({ kind: 'message', ...at, station: booked.from, text: notice.text }))
	return [
		...messages,
		timeChange('departure-time', booked, booked.from, booked.departure, leg.departure),
		timeChange('arrival-time', booked, booked.to, booked.arrival, leg.arrival),
		platformChange(booked, leg),
	].filter((change): change is JourneyPlanChange => change !== null)
}

interface JourneyRead {
	changes: JourneyPlanChange[]
	/** Every leg got an answer, even if a train was not in it. */
	complete: boolean
}

const readJourney = async (api: DbApi, journey: TrackedJourney): Promise<JourneyRead> => {
	const options = searchOptionsFor(journey)
	const changes: JourneyPlanChange[] = []
	let complete = true
	for (const booked of journey.legs) {
		try {
			const found = await readLeg(api, options, booked)
			if (found) {
				changes.push(...changesOf(booked, found))
			}
		} catch (error) {
			complete = false
			console.error('[runner] could not read the plan for a leg', error)
		}
	}
	// DB hangs the same message on every train it concerns; it is one change.
	const seen = new Set<string>()
	const distinct = changes.filter(change => {
		if (change.kind !== 'message') {
			return true
		}
		const fresh = !seen.has(change.text ?? '')
		seen.add(change.text ?? '')
		return fresh
	})
	return { changes: distinct, complete }
}

const checkedJourney = (
	journey: TrackedJourney, read: JourneyRead, nowMs: number,
): { journey: TrackedJourney, alert: PlanAlert | null } => {
	const route = planRouteOf(journey.legs)
	const previous = journey.planCheck?.route === route ? journey.planCheck : undefined
	const notified = previous?.notified ?? []
	const fresh = read.changes.filter(change => isNotifiable(change) && !notified.includes(planChangeKey(change)))
	// A failed read keeps what an earlier read found rather than wiping it.
	const keepEarlier = !read.complete && read.changes.length === 0 && previous
	const planCheck: JourneyPlanCheck = {
		route,
		attemptedAt: nowMs,
		checkedAt: read.complete ? nowMs : null,
		readAt: keepEarlier ? previous.readAt : nowMs,
		changes: keepEarlier ? previous.changes : read.changes,
		notified: [...notified, ...fresh.map(planChangeKey)],
	}
	return {
		journey: { ...journey, planCheck },
		alert: planAlertFor(journey.id, journey.legs[0].departure, fresh, nowMs),
	}
}

/**
 * One plan pass over the tracked journeys. Failures are per journey: one
 * unreachable search must not stop the delay and price checks of this run.
 */
export const checkJourneyPlans = async (
	api: DbApi, journeys: TrackedJourney[], nowMs: number,
): Promise<{ journeys: TrackedJourney[], alerts: PlanAlert[] }> => {
	const due = new Set(dueForPlanCheck(journeys, nowMs)
		.sort((left, right) => ms(left.legs[0].departure) - ms(right.legs[0].departure))
		.slice(0, PLAN_JOURNEYS_PER_RUN)
		.map(journey => journey.id))
	if (due.size === 0) {
		return { journeys, alerts: [] }
	}
	const alerts: PlanAlert[] = []
	const updated: TrackedJourney[] = []
	for (const journey of journeys) {
		if (!due.has(journey.id)) {
			updated.push(journey)
			continue
		}
		const result = checkedJourney(journey, await readJourney(api, journey), nowMs)
		if (result.alert) {
			alerts.push(result.alert)
		}
		updated.push(result.journey)
	}
	return { journeys: updated, alerts }
}
