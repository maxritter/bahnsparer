// Announced-delay alerts for tracked journeys, run by the Background Runner.
//
// One departure-board request per journey that is about to run or under way,
// at most every ten minutes (`bahnsparer-db-api.md`: background checks stay
// small and rotate; a run with no near-term journey spends nothing here). The
// alternative search costs its own bounded requests and runs only when a
// notification is actually going out for an endangered transfer or a
// cancellation - never on a quiet check.
//
// Runner boundary: everything here must work without DOM, Intl, URL and the
// score models (`score.ts` is UI-only). Delay evidence is therefore DB's own
// announced prognosis, not the local uncertainty model - the model refines the
// picture in the open companion, the notification reports what DB announced.

import type { DbApi } from './db-api.js'
import { boardHeaders, matchRow } from './journey-capture.js'
import {
	isCancelledDbBooking, journeyStatus,
	type TrackedJourney, type TrackedLeg,
} from './journeys.js'
import { findRescue, type RescueOption } from './rescue.js'
import { hasCancellationNote } from './train-cancellation.js'
import { defaultFareOptions, type Transport } from './types.js'

const VENDO_BASE = 'https://app.services-bahn.de/mob'

/** DB announces a run's delays only once it is near; asking earlier is wasted. */
export const DELAY_LOOKAHEAD_MS = 90 * 60_000
/** How long a check's answer is considered current. */
export const DELAY_RECHECK_MS = 10 * 60_000
/** Below this an announced delay is not worth a notification. */
export const DELAY_NOTIFY_MIN = 5
/** A known delay re-notifies only once it worsened by this much. */
export const DELAY_RENOTIFY_STEP_MIN = 5
/** A transfer with less than this left is treated as endangered. */
const MIN_TRANSFER_MIN = 5
/** Ranks a cancellation above every minute figure in the notified record. */
const CANCELLED_RANK = 10_000

const ms = (iso: string): number => Date.parse(iso)
const hhmm = (iso: string): string => (iso ? iso.slice(11, 16) : '')

/**
 * The wall-clock time `min` minutes after `iso`, in the ISO's OWN offset - the
 * same arithmetic the companion uses, because `Date#toISOString` would render
 * Berlin times in UTC.
 */
const shift = (iso: string, min: number): string => {
	if (!min) return hhmm(iso)
	const [hours, minutes] = iso.slice(11, 16).split(':').map(Number)
	const total = ((hours * 60 + minutes + min) % 1440 + 1440) % 1440
	return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

export interface DelayAlert {
	id: number
	title: string
	body: string
}

/** Stable local notification id for one journey's delay alerts - a newer
 * announcement replaces the previous notification instead of stacking. */
export const delayNotificationId = (journeyId: string): number => {
	let hash = 0
	for (const char of `delay:${journeyId}`) hash = (hash * 31 + char.charCodeAt(0)) | 0
	return -(Math.abs(hash) % 2147483646) - 1
}

/** Resolve a tapped delay notification against the locally stored journeys. */
export const resolveDelayNotification = (id: number, journeys: TrackedJourney[]): string | null =>
	journeys.find(journey => delayNotificationId(journey.id) === id)?.id ?? null

const legKeyOf = (leg: TrackedLeg): string => `${leg.line}:${leg.departure}`

/** The leg the traveller still has ahead of them, or -1 once all are done. */
const upcomingLegIndex = (legs: TrackedLeg[], nowMs: number): number =>
	legs.findIndex(leg => leg.actualArrival === null && ms(leg.arrival) > nowMs)

/**
 * The journeys worth a board request right now: booked and inside the
 * announcement window, or under way - and not asked in the last ten minutes.
 */
export const dueForDelayCheck = (journeys: TrackedJourney[], nowMs: number): TrackedJourney[] =>
	journeys.filter(journey => {
		if (isCancelledDbBooking(journey)) return false
		const status = journeyStatus(journey, nowMs)
		if (status !== 'gebucht' && status !== 'laeuft') return false
		if (ms(journey.legs[0].departure) - nowMs > DELAY_LOOKAHEAD_MS) return false
		if (upcomingLegIndex(journey.legs, nowMs) < 0) return false
		return (journey.delayCheckedAt ?? 0) + DELAY_RECHECK_MS <= nowMs
	})

/** One departure-board row, as much of it as this module reads. */
interface DepartureRow {
	zugnummer?: string
	verkehrsmittelNummer?: string
	abgangsDatum?: string
	ezAbgangsDatum?: string
	abfrageOrt?: { evaNr?: string }
	echtzeitNotizen?: Array<{ prio?: string, text?: string }>
}

interface LiveDeparture {
	delayMinutes: number
	cancelled: boolean
}

/**
 * What DB's departure board currently announces for this leg, or null when the
 * train is not on the board yet - which is "nothing announced", never "on
 * time". Throws only on a transport failure.
 */
const liveDepartureOf = async (transport: Transport, leg: TrackedLeg): Promise<LiveDeparture | null> => {
	const eva = leg.fromExtId?.replace(/^0+/, '')
	if (!eva) return null
	const body = JSON.stringify({
		anfrageZeit: leg.departure.slice(11, 16),
		datum: leg.departure.slice(0, 10),
		ursprungsBahnhofId: eva,
		verkehrsmittel: ['ALL'],
	})
	const response = await transport({
		url: `${VENDO_BASE}/bahnhofstafel/abfahrt`,
		method: 'POST',
		headers: boardHeaders(true),
		body,
	})
	if (response.status !== 200) throw new Error(`board -> HTTP ${response.status}`)
	const data = JSON.parse(response.body) as { bahnhofstafelAbfahrtPositionen?: DepartureRow[] }
	const row = matchRow(data.bahnhofstafelAbfahrtPositionen ?? [], leg, 'departure')
	if (!row) return null
	const delayMinutes = row.abgangsDatum && row.ezAbgangsDatum
		? Math.round((ms(row.ezAbgangsDatum) - ms(row.abgangsDatum)) / 60_000)
		: 0
	return { delayMinutes: Math.max(0, delayMinutes), cancelled: hasCancellationNote(row.echtzeitNotizen) }
}

/** The one alternative worth naming, or null when none was found or needed. */
const alternativeFor = async (
	api: DbApi, journey: TrackedJourney, legs: TrackedLeg[], legIndex: number, live: LiveDeparture,
): Promise<{ option: RescueOption, station: string } | null> => {
	const leg = legs[legIndex]
	const next = legs[legIndex + 1] ?? null
	const options = journey.options ?? defaultFareOptions()
	const destination = legs[legs.length - 1].to
	if (live.cancelled) {
		const result = await findRescue(
			api, leg.from, destination,
			new Date(ms(leg.departure)).toISOString(), null,
			{ line: leg.line, departure: leg.departure }, options,
			{ transfer: leg.fromExtId, destination: legs[legs.length - 1].toExtId },
		)
		return result.complete && result.options.length > 0
			? { option: result.options[0], station: leg.from }
			: null
	}
	if (!next) return null
	const transferMin = Math.round((ms(next.departure) - ms(leg.arrival)) / 60_000)
	if (transferMin - live.delayMinutes >= MIN_TRANSFER_MIN) return null
	const result = await findRescue(
		api, leg.to, destination,
		new Date(ms(leg.arrival) + live.delayMinutes * 60_000).toISOString(), null,
		{ line: next.line, departure: next.departure }, options,
		{ transfer: leg.toExtId, destination: legs[legs.length - 1].toExtId },
	)
	return result.complete && result.options.length > 0
		? { option: result.options[0], station: leg.to }
		: null
}

/**
 * The notification text (N1, 2026-08 design). One notification per journey,
 * its title reading the worst thing DB announced: a cancellation, a transfer
 * that is gone, or plainly the delay. Every time in it is DB's own announced
 * time; the model window never reaches an alarm.
 */
const alertFor = (
	journey: TrackedJourney, legs: TrackedLeg[], legIndex: number, live: LiveDeparture,
	alternative: { option: RescueOption, station: string } | null,
): DelayAlert => {
	const leg = legs[legIndex]
	const next = legs[legIndex + 1] ?? null
	const finalLeg = legs[legs.length - 1]
	const transferMin = next ? Math.round((ms(next.departure) - ms(leg.arrival)) / 60_000) : null
	const remaining = transferMin === null ? null : transferMin - live.delayMinutes
	const lost = !live.cancelled && next !== null && remaining !== null && remaining < 0
	const tight = !live.cancelled && next !== null && remaining !== null && remaining >= 0
		&& remaining < MIN_TRANSFER_MIN
	const alternativeSentence = alternative
		? `N\u00e4chste erreichbare Verbindung: ${alternative.option.line}, ` +
			`Ankunft ${hhmm(alternative.option.arrival)}. Ob dein Ticket gilt, entscheidet die DB.`
		: '\u00d6ffne die Fahrt f\u00fcr erreichbare Alternativen.'
	const id = delayNotificationId(journey.id)
	if (live.cancelled) {
		return {
			id,
			title: `${leg.line} f\u00e4llt aus`,
			body: `Zwischen ${leg.from} und ${leg.to}. ${alternativeSentence}`,
		}
	}
	if (lost && next) {
		return {
			id,
			title: `Anschluss in ${leg.to} gef\u00e4hrdet`,
			body: `${next.line} ist nach aktuellem Stand nicht erreichbar. ${alternativeSentence}`,
		}
	}
	const parts = [
		`Neue Ankunft ${finalLeg.to} ${shift(finalLeg.arrival, live.delayMinutes)}.`,
		tight ? `Dein Umstieg in ${leg.to} wird knapp (${remaining} min).` : null,
		tight && alternative ? alternativeSentence : null,
	].filter(Boolean)
	return { id, title: `${leg.line}: +${live.delayMinutes} min`, body: parts.join(' ') }
}

/**
 * One delay pass over the tracked journeys.
 *
 * Failures are swallowed per journey, exactly like the capture pass: an
 * unreachable board must not stop the price checks, and an unasked journey
 * stays unasked (`delayCheckedAt` untouched) rather than silently "fine".
 */
export const checkJourneyDelays = async (
	transport: Transport, api: DbApi, journeys: TrackedJourney[], nowMs: number,
): Promise<{ journeys: TrackedJourney[], alerts: DelayAlert[] }> => {
	const due = new Set(dueForDelayCheck(journeys, nowMs).map(journey => journey.id))
	if (due.size === 0) return { journeys, alerts: [] }
	const alerts: DelayAlert[] = []
	const updated: TrackedJourney[] = []
	for (const journey of journeys) {
		if (!due.has(journey.id)) { updated.push(journey); continue }
		try {
			const legs = journey.legs
			const legIndex = upcomingLegIndex(legs, nowMs)
			const live = legIndex < 0 ? null : await liveDepartureOf(transport, legs[legIndex])
			let next: TrackedJourney = { ...journey, delayCheckedAt: nowMs }
			if (live && legIndex >= 0) {
				const key = legKeyOf(legs[legIndex])
				const rank = live.cancelled ? CANCELLED_RANK : live.delayMinutes
				const notified = journey.notifiedDelays?.[key] ?? 0
				if (rank >= DELAY_NOTIFY_MIN && rank >= notified + DELAY_RENOTIFY_STEP_MIN) {
					const alternative = await alternativeFor(api, journey, legs, legIndex, live)
						.catch(() => null)
					alerts.push(alertFor(journey, legs, legIndex, live, alternative))
					next = { ...next, notifiedDelays: { ...journey.notifiedDelays, [key]: rank } }
				}
			}
			updated.push(next)
		} catch (error) {
			console.error('[runner] could not check a journey for delays', error)
			updated.push(journey)
		}
	}
	return { journeys: updated, alerts }
}
