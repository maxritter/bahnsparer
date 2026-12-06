// A weekly price alert derived from a travelled commute, for the paid part only
// (idea 2026-12-05, design approved 2026-12-06, "Preisalarm aus der gefahrenen
// Fahrt"). She rides RE 1 on her Deutschlandticket to Berlin Hbf and buys the
// ICE there every Monday; the alert watches Berlin Hbf -> destination, on the
// trip's weekday, around the booked ICE, in the trip's class and BahnCard.
//
// Why not the whole route: `tagesbestpreis` ignores `deutschlandTicketVorhanden`
// (docs/db-api-findings.md), so an alert from her door would watch the full
// fare she never pays.
//
// The result is an ordinary recurring watch. It costs no request to create and
// the same background budget as a weekday watch made by hand; partial prices
// stay excluded from alerts by the existing watch rules. Pure and Runner-safe.

import { berlinOffsetMs, weekdayIndex } from './calendar.js'
import { bookedJourneyLegs, type TrackedJourney, type TrackedLeg } from './journeys.js'
import { uicCountry } from './provider-network.js'
import { isDeutschlandTicketLeg } from './separate-tickets.js'
import {
	allTravellersHaveDeutschlandTicket, canHoldDeutschlandTicket, DEFAULT_REPEAT_WEEKS, defaultFareOptions,
	emptyWatchState, noFilters,
	type FareFilters, type FareOptions, type JourneyWatchOrigin, type Station, type Traveller, type Watch,
} from './types.js'
import { watchedDays } from './watch-check-days.js'

/** Minutes before and after the booked paid train's departure. */
export const JOURNEY_WATCH_WINDOW_MINUTES = 30

const LAST_MINUTE_OF_DAY = 23 * 60 + 59

/** The traveller's profile: the Deutschlandticket evidence and the fallback party. */
export interface JourneyWatchProfile {
	travellers: Traveller[]
	firstClass: boolean
}

export interface JourneyWatchPlan {
	/** Where the first train the Deutschlandticket does not cover departs. */
	node: Station
	destination: Station
	/** The covered trains before the node, in order. */
	feeder: TrackedLeg[]
	/** The first train the Deutschlandticket does not cover. */
	paidLeg: TrackedLeg
	/** The paid train's travel day, Monday-first weekday and departure time. */
	travelDay: string
	weekday: number
	departureMinutes: number
	options: FareOptions
	filters: FareFilters
	origin: JourneyWatchOrigin
}

const EVA = /^\d{7}$/
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/

/** DB's seven-digit station id carries the UIC country in its first two digits. */
const countryOf = (extId: string | null): string | null =>
	extId && EVA.test(extId) ? uicCountry(`00${extId}`) : null

const isGerman = (extId: string | null): boolean => countryOf(extId) === 'DE'

const isForeign = (extId: string | null): boolean => {
	const country = countryOf(extId)
	return country !== null && country !== 'DE'
}

/**
 * The feeder must run inside Germany: the Deutschlandticket stops at the
 * border, and a regional category says nothing about where a train goes. Its
 * first stop and the node must be positively German; no stop in between may be
 * positively foreign.
 */
const feederStaysInGermany = (feeder: TrackedLeg[]): boolean => {
	const first = feeder[0]
	const last = feeder.at(-1)
	if (!first || !last || !isGerman(first.fromExtId) || !isGerman(last.toExtId)) {
		return false
	}
	return feeder.every(leg => !isForeign(leg.fromExtId) && !isForeign(leg.toExtId))
}

/**
 * The profile tick is the evidence (decision 7 of the design): the alert only
 * chooses where future fares are watched, so what counts is whether the
 * traveller holds the ticket now. Every profile traveller who can hold one must.
 */
const profileHoldsDeutschlandTicket = (profile: JourneyWatchProfile): boolean => {
	const holders = profile.travellers.filter(canHoldDeutschlandTicket)
	return holders.length > 0 && allTravellersHaveDeutschlandTicket(holders)
}

/**
 * A HAFAS location id from the stored stop. A tracked leg keeps only DB's
 * station id and name, which is all the fare request needs.
 */
const stationOf = (name: string, extId: string): Station => ({
	id: `A=1@O=${name}@L=${extId}@`,
	extId,
	name,
})

/** The departure as a Europe/Berlin travel day and minutes after midnight, as the fare filters read it. */
const berlinDeparture = (iso: string): { day: string, minutes: number } | null => {
	const instant = new Date(iso)
	if (!LOCAL_TIME.test(iso) || Number.isNaN(instant.getTime())) {
		return null
	}
	const local = new Date(instant.getTime() + berlinOffsetMs(instant))
	return {
		day: local.toISOString().slice(0, 10),
		minutes: local.getUTCHours() * 60 + local.getUTCMinutes(),
	}
}

const windowFilters = (departureMinutes: number): FareFilters => ({
	...noFilters(),
	departureAfterMinutes: Math.max(0, departureMinutes - JOURNEY_WATCH_WINDOW_MINUTES),
	departureBeforeMinutes: Math.min(LAST_MINUTE_OF_DAY, departureMinutes + JOURNEY_WATCH_WINDOW_MINUTES),
})

const tripFirstClass = (journey: TrackedJourney, profile: JourneyWatchProfile): boolean => {
	if (journey.options) {
		return journey.options.firstClass
	}
	const travelClass = journey.booking?.travelClass
	return travelClass ? travelClass === 'first' : profile.firstClass
}

/**
 * The trip's class and party, BahnCards included. A journey recorded without
 * its search options (manual or DB-account entries) falls back to the profile
 * party, which is what a hand-made alert would start from.
 */
const tripOptions = (journey: TrackedJourney, profile: JourneyWatchProfile): FareOptions => ({
	...defaultFareOptions(),
	firstClass: tripFirstClass(journey, profile),
	travellers: (journey.options?.travellers ?? profile.travellers).map(traveller => ({ ...traveller })),
	bikeCarriage: journey.options?.bikeCarriage ?? false,
})

interface PaidSplit {
	feeder: TrackedLeg[]
	paidLeg: TrackedLeg
	last: TrackedLeg
}

/**
 * The covered trains in front of the first paid one, or null without a covered
 * train before it or with a feeder that is not provably German.
 */
const paidSplit = (legs: TrackedLeg[]): PaidSplit | null => {
	const paidIndex = legs.findIndex(leg => !isDeutschlandTicketLeg(leg))
	const last = legs.at(-1)
	const feeder = legs.slice(0, Math.max(paidIndex, 0))
	if (paidIndex < 1 || !last || !feederStaysInGermany(feeder)) {
		return null
	}
	return { feeder, paidLeg: legs[paidIndex], last }
}

const isEva = (extId: string | null): extId is string => extId !== null && EVA.test(extId)

/** The node and the destination as stations, when both carry a distinct DB station id. */
const watchedEnds = (paidLeg: TrackedLeg, last: TrackedLeg): { node: Station, destination: Station } | null => {
	const nodeId = paidLeg.fromExtId
	const destinationId = last.toExtId
	if (!isEva(nodeId) || !isEva(destinationId) || nodeId === destinationId) {
		return null
	}
	return { node: stationOf(paidLeg.from, nodeId), destination: stationOf(last.to, destinationId) }
}

/**
 * The alert a travelled journey yields, or null when it has no node.
 *
 * Fail closed throughout: no node without the profile's Deutschlandticket, a
 * covered train before a paid one, a German feeder and DB station ids at both
 * ends of the watched part. A train whose category proves nothing counts as
 * paid, so an unknown feeder moves the node back to before it - and with no
 * covered train left in front, there is no alert to offer.
 */
export const journeyWatchPlan = (
	journey: TrackedJourney,
	profile: JourneyWatchProfile,
): JourneyWatchPlan | null => {
	const legs = bookedJourneyLegs(journey)
	const split = profileHoldsDeutschlandTicket(profile) ? paidSplit(legs) : null
	const ends = split && watchedEnds(split.paidLeg, split.last)
	const departure = ends && berlinDeparture(split.paidLeg.departure)
	if (!split || !ends || !departure) {
		return null
	}
	const { feeder, paidLeg, last } = split
	const { node, destination } = ends
	const { day: travelDay, minutes: departureMinutes } = departure
	return {
		node,
		destination,
		feeder,
		paidLeg,
		travelDay,
		weekday: weekdayIndex(travelDay),
		departureMinutes,
		options: tripOptions(journey, profile),
		filters: windowFilters(departureMinutes),
		origin: {
			origin: legs[0].from,
			destination: last.to,
			feeder: feeder.map(leg => leg.line),
			node: node.name,
		},
	}
}

/**
 * The recurring watch itself: the node as origin, the chosen weekdays, eight
 * weeks ahead like a hand-made rule. `dates` keeps the days the rule covers
 * today, so removing every weekday on the card leaves those days rather than a
 * rolling window - the same fallback a rule added to a dated watch has.
 */
export const journeyWatch = (plan: JourneyWatchPlan, fields: {
	id: string
	createdAt: number
	today: string
	weekdays?: number[]
	threshold?: number | null
}): Watch => {
	const weekdays = [...new Set(fields.weekdays ?? [plan.weekday])].sort((a, b) => a - b)
	const repeat = { weekdays, weeks: DEFAULT_REPEAT_WEEKS }
	const config = {
		id: fields.id,
		origin: plan.node,
		destination: plan.destination,
		options: plan.options,
		filters: plan.filters,
		threshold: fields.threshold ?? null,
		days: DEFAULT_REPEAT_WEEKS * 7,
		repeat,
		createdAt: fields.createdAt,
		fromJourney: plan.origin,
	}
	const dates = watchedDays(config, fields.today)
	return { ...config, days: dates.length || config.days, dates, ...emptyWatchState() }
}

/** A stored origin line, read defensively: it is synced and shown, never trusted. */
export const journeyWatchOrigin = (value: unknown): JourneyWatchOrigin | null => {
	if (typeof value !== 'object' || value === null) {
		return null
	}
	const origin = value as Partial<JourneyWatchOrigin>
	const { origin: start, destination, node, feeder } = origin
	if (!isText(start) || !isText(destination) || !isText(node) || !isLineList(feeder)) {
		return null
	}
	return { origin: start, destination, node, feeder }
}

const isText = (part: unknown): part is string => typeof part === 'string' && part.length > 0

const isLineList = (lines: unknown): lines is string[] =>
	Array.isArray(lines) && lines.length > 0 && lines.every(isText)
