// DB's departure board, read for the announced delay of one tracked leg.

import { boardHeaders, matchRow } from './journey-capture.js'
import type { TrackedLeg } from './journeys.js'
import { hasCancellationNote } from './train-cancellation.js'
import type { Transport } from './types.js'
import { ms, type LiveDeparture } from './journey-delay-alert.js'

const VENDO_BASE = 'https://app.services-bahn.de/mob'

/** One departure-board row, as much of it as this module reads. */
interface DepartureRow {
	zugnummer?: string
	verkehrsmittelNummer?: string
	abgangsDatum?: string
	ezAbgangsDatum?: string
	abfrageOrt?: { evaNr?: string }
	echtzeitNotizen?: Array<{ prio?: string, text?: string }>
}

/**
 * What DB's departure board currently announces for this leg, or null when the
 * train is not on the board yet - which is "nothing announced", never "on
 * time". Throws only on a transport failure.
 */
export const liveDepartureOf = async (transport: Transport, leg: TrackedLeg): Promise<LiveDeparture | null> => {
	const eva = leg.fromExtId?.replace(/^0+/, '')
	if (!eva) {
		return null
	}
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
	if (response.status !== 200) {
		throw new Error(`board -> HTTP ${response.status}`)
	}
	const data = JSON.parse(response.body) as { bahnhofstafelAbfahrtPositionen?: DepartureRow[] }
	const row = matchRow(data.bahnhofstafelAbfahrtPositionen ?? [], leg, 'departure')
	if (!row) {
		return null
	}
	const delayMinutes = row.abgangsDatum && row.ezAbgangsDatum
		? Math.round((ms(row.ezAbgangsDatum) - ms(row.abgangsDatum)) / 60_000)
		: 0
	return { delayMinutes: Math.max(0, delayMinutes), cancelled: hasCancellationNote(row.echtzeitNotizen) }
}
