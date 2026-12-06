// Capturing what a tracked journey actually did, from DB's own arrival board.
//
// ⛔ Why this is not `db-vendo.ts`. That module is marked UI-ONLY and says so in
// its header: "never imported by the Background Runner ... the runner budgets DB
// requests deliberately and has no business polling a live board." That rule is
// kept. This module is not a live board - it is one request per tracked journey
// per cycle, made only while that journey is actually running (`needsCapture`
// in `journeys.ts` enforces the window and a ten-minute floor), and it parses
// exactly two fields. A traveller with no journey in progress spends nothing.
//
// ⛔ Why it has to run at all, rather than reconstructing afterwards. Measured
// 2026-08-13 against `app.services-bahn.de/mob/bahnhofstafel/ankunft` at Berlin
// Hbf: the board for the CURRENT day carries `ezAnkunftsDatum`, the real
// arrival. The boards for 2026-08-12, 2026-08-11 and 2026-08-06 all answered
// HTTP 200 with the plain timetable and no realtime field at all. DB serves
// history for today and no further, so an arrival not captured on the day is
// gone - which is exactly what `nicht-erfasst` reports.
//
// Runner-safe: no Intl, no URL, no URLSearchParams, no DOM. See
// `bahnsparer-android.md` for why a single module-level reference to any of
// those kills the runner for every event, not just this one.

import type { TrackedJourney, TrackedLeg } from './journeys.js'
import { hasCancellationNote } from './train-cancellation.js'
import type { Transport } from './types.js'

const VENDO_BASE = 'https://app.services-bahn.de/mob'
const BOARD_MEDIA = 'application/x.db.vendo.mob.bahnhofstafeln.v2+json'
/** The DB Navigator protocol version the edge requires; see `db-vendo.ts`. */
const PROTOCOL_VERSION = '26.9.0'

/** One arrival-board row, as much of it as this module reads. */
interface BoardIdentity {
	zugnummer?: string
	verkehrsmittelNummer?: string
	ankunftsDatum?: string
	abgangsDatum?: string
	abfrageOrt?: { evaNr?: string }
}

interface BoardRow extends BoardIdentity {
	/** Realtime arrival: a forecast until this instant has passed. */
	ezAnkunftsDatum?: string
	echtzeitNotizen?: Array<{ prio?: string, text?: string }>
}

/**
 * The row for this leg's train, or null.
 *
 * Matched on the train NUMBER rather than on the line text: `mitteltext` is
 * "ICE 691" on one board and "ICE  691" on another, and a leg's own `line` is
 * formatted by the fare API, which is a different service. The number is the
 * shared field. The planned event and, when supplied, EVA must also match:
 * one board can include the same train at several neighbouring stops.
 */
export const matchRow = <Row extends BoardIdentity>(
	rows: Row[], leg: TrackedLeg, event: 'arrival' | 'departure',
): Row | null => {
	if (!leg.number) {
		return null
	}
	const wanted = leg.number.replace(/^0+/, '')
	const planned = Date.parse(event === 'arrival' ? leg.arrival : leg.departure)
	const eva = (event === 'arrival' ? leg.toExtId : leg.fromExtId)?.replace(/^0+/, '')
	return rows.find(row => {
		const number = (row.zugnummer ?? row.verkehrsmittelNummer ?? '').replace(/^0+/, '')
		const time = event === 'arrival' ? row.ankunftsDatum : row.abgangsDatum
		return number === wanted && time !== undefined && Date.parse(time) === planned
			&& (!row.abfrageOrt?.evaNr || row.abfrageOrt.evaNr.replace(/^0+/, '') === eva)
	}) ?? null
}

/** What one capture attempt learned about one leg. */
export interface LegOutcome {
	actualArrival: string | null
	cancelled: boolean
}

export const boardHeaders = (hasBody: boolean): Record<string, string> => headers(hasBody)

const headers = (hasBody: boolean): Record<string, string> => {
	const out: Record<string, string> = {
		Accept: BOARD_MEDIA,
		'Accept-Language': 'de',
		'User-Agent': 'Bahnsparer',
		'X-App-Version': PROTOCOL_VERSION,
		'X-Correlation-ID': `${globalThis.crypto?.randomUUID?.() ?? 'bahnsparer'}_capture`,
	}
	if (hasBody) {
		out['Content-Type'] = BOARD_MEDIA
	}
	return out
}

/**
 * Ask DB's arrival board what this leg actually did.
 *
 * Returns `{ actualArrival: null, cancelled: false }` when the board answers but
 * has nothing realtime for the train - which is the honest reading of "the train
 * has not arrived yet", not of "it was on time". Throws only on a transport
 * failure, so a caller can tell "no answer" from "no delay".
 */
export const captureLeg = async (
	transport: Transport, leg: TrackedLeg, nowMs = Date.now(),
): Promise<LegOutcome> => {
	const eva = leg.toExtId?.replace(/^0+/, '')
	if (!eva) {
		return { actualArrival: null, cancelled: false }
	}

	// The board is asked around the SCHEDULED arrival, and DB returns a window
	// around it - which is what lets a train that is already an hour late still
	// be found.
	//
	// Read straight off the ISO string rather than through `Date`: DB states its
	// times as German wall clock with an offset ("2026-08-13T11:47:00+02:00"),
	// and that wall clock is exactly what the board wants. Going via `Date`
	// getters would re-render it in the DEVICE's zone, so the same journey would
	// query the wrong hour - or the wrong day - for a traveller whose phone is
	// not on Berlin time. `calendar.ts` hand-rolls its DST maths for the same
	// reason.
	const body = JSON.stringify({
		anfrageZeit: leg.arrival.slice(11, 16),
		datum: leg.arrival.slice(0, 10),
		ursprungsBahnhofId: eva,
		verkehrsmittel: ['ALL'],
	})

	const response = await transport({
		url: `${VENDO_BASE}/bahnhofstafel/ankunft`,
		method: 'POST',
		headers: headers(true),
		body,
	})
	if (response.status !== 200) {
		throw new Error(`board -> HTTP ${response.status}`)
	}

	const data = JSON.parse(response.body) as { bahnhofstafelAnkunftPositionen?: BoardRow[] }
	const row = matchRow(data.bahnhofstafelAnkunftPositionen ?? [], leg, 'arrival')
	if (!row) {
		return { actualArrival: null, cancelled: false }
	}
	const arrival = row.ezAnkunftsDatum ?? null
	return {
		actualArrival: arrival !== null && Date.parse(arrival) <= nowMs ? arrival : null,
		cancelled: hasCancellationNote(row.echtzeitNotizen),
	}
}

/**
 * One capture pass over one journey, returning the updated journey.
 *
 * Legs already observed are not re-asked - their arrival is final and the
 * request would be spent for nothing. A leg whose request FAILS is left
 * untouched rather than written as "not late": a transport error is not an
 * observation, and recording it as one would turn a dropped connection into a
 * permanent claim that the train was punctual.
 */
export const captureJourney = async (
	transport: Transport, journey: TrackedJourney, nowMs: number,
): Promise<TrackedJourney> => {
	const legs: TrackedLeg[] = []
	for (const leg of journey.legs) {
		if (leg.actualArrival !== null && Date.parse(leg.actualArrival) <= nowMs || leg.cancelled) {
			legs.push(leg)
			continue
		}
		const pending = leg.actualArrival === null ? leg : { ...leg, actualArrival: null }
		try {
			const outcome = await captureLeg(transport, leg, nowMs)
			legs.push({ ...pending, ...outcome })
		} catch (error) {
			console.warn('[capture] leg could not be read', error)
			legs.push(pending)
		}
	}
	return { ...journey, legs, lastCheckedAt: nowMs }
}
