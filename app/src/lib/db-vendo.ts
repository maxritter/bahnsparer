// Client for DB's "Vendo" backend - the DB Navigator app's own API
// (app.services-bahn.de/mob). It answers the things int.bahn.de's pricing API
// does not: a station's live departure board, and a single train's whole run
// with live delays, platform changes, occupancy per stop, and the exact track
// polyline DB draws on its own map.
//
// UI-ONLY. Unlike lib/db-api.ts this module is never imported by the Background
// Runner, so it may use `Date` and the full WebView fetch. Keep it that way -
// the runner budgets DB requests deliberately and has no business polling a live
// board.
//
// Reachability: proven from the app's native fetch on Android on 2026-08-12
// (location 200, board 200 with 172 rows, zuglauf 200 with a 1336-point
// polyline). The native stack clears the same TLS/CORS wall it clears for
// int.bahn.de. iOS still to confirm.
//
// Transport-injected exactly like db-api.ts, so the dev relay and the native
// fetch both work.

import { Capacitor } from '@capacitor/core'
import { RateLimitError, type Meter } from './throttle.js'
import { BlockedError } from './db-errors.js'
import { hasCancellationNote } from './train-cancellation.js'
import type { Notice, Occupancy, Transport } from './types.js'

// The nearby endpoint requires operatingSystem (it 400s without it). Send the
// device's REAL platform, not a hardcoded one - the same honest-identification
// stance the header recipe takes. iOS's exact enum value is unconfirmed (only
// Android is measured); re-check it in the Wave 3 iOS pass.
const operatingSystem = (): string => (Capacitor.getPlatform() === 'ios' ? 'IOS' : 'ANDROID')

const VENDO_BASE = 'https://app.services-bahn.de/mob'

// The Vendo edge exact-matches these media types (a charset suffix earns a 405),
// and a different type per endpoint family.
const MEDIA = {
	location: 'application/x.db.vendo.mob.location.v3+json',
	board: 'application/x.db.vendo.mob.bahnhofstafeln.v2+json',
	zuglauf: 'application/x.db.vendo.mob.zuglauf.v2+json',
} as const

// The DB Navigator protocol version. Measured 2026-08-12: the edge serves a
// request only when EITHER this header OR the DB Navigator User-Agent is present
// (without either it answers 405). We send this protocol header plus an honest
// Bahnsparer User-Agent, rather than mirror the Navigator's device fingerprint -
// that mirroring is a legal concern reserved for the (opt-in) account feature.
const VENDO_PROTOCOL_VERSION = '26.9.0'

const correlationId = (): string => {
	const uuid = (): string => (globalThis.crypto?.randomUUID?.()
		?? `${Date.now().toString(16)}-0000-4000-8000-000000000000`)
	return `${uuid()}_${uuid()}`
}

const vendoHeaders = (media: string, hasBody: boolean): Record<string, string> => {
	const headers: Record<string, string> = {
		Accept: media,
		'Accept-Language': 'de',
		'User-Agent': 'Bahnsparer',
		'X-App-Version': VENDO_PROTOCOL_VERSION,
		'X-Correlation-ID': correlationId(),
	}
	if (hasBody) headers['Content-Type'] = media
	return headers
}

// ---- Public models -------------------------------------------------------

export interface VendoStation {
	/** The long Vendo location id, e.g. "A=1@O=Berlin Hbf@...". */
	locationId: string
	name: string
	/** EVA number - what a board query is keyed by. Present only for stations. */
	evaNr: string | null
	lat: number | null
	lon: number | null
	kind: 'station' | 'address' | 'poi'
}

/** One row of a live departure or arrival board. */
export interface BoardRow {
	/** The train's run id, opens the full Zuglauf. Null if DB omitted it. */
	zuglaufId: string | null
	/** e.g. "ICE 846". */
	line: string
	/** Final destination (departures) or origin (arrivals). */
	towards: string
	platform: string | null
	/** Set only when the live platform differs from the planned one. */
	platformActual: string | null
	/** Planned time, ISO. */
	time: string
	/** Prognosed time, ISO, when the train is running. */
	timeActual: string | null
	delayMinutes: number | null
	cancelled: boolean
	notes: string[]
	/**
	 * Whether DB has a carriage order for THIS departure.
	 *
	 * Free with the board row, and the only way to know before asking:
	 * `wagenreihung.ts` talks to a third host, so a request for a train with no
	 * sequence is a request that can only 404. Measured 2026-08-17 at Berlin
	 * Hbf: 20 of 174 rows true, and true on all seven ICE/IC rows.
	 */
	hasCoachSequence: boolean
}

/** One stop on a train's run. */
export interface RunStop {
	name: string
	evaNr: string | null
	arrival: string | null
	arrivalActual: string | null
	departure: string | null
	departureActual: string | null
	platform: string | null
	platformActual: string | null
	cancelled: boolean
	/** An unplanned extra stop DB added to this run. */
	additional: boolean
	occupancy: Occupancy | null
	/** Minutes behind schedule at this stop, whichever time DB prognosed. */
	delayMinutes: number | null
	/** Event-specific values keep a destination arrival separate from its departure. */
	arrivalDelayMinutes?: number | null
	departureDelayMinutes?: number | null
	/** Stop coordinates, for the on-device route map. Null when DB omitted them. */
	lat: number | null
	lon: number | null
}

/** A single train's whole run. */
export interface TrainRun {
	/** e.g. "ICE 846". */
	line: string
	number: string | null
	category: string | null
	/** Final destination, from the last stop. */
	destination: string | null
	stops: RunStop[]
	notices: Notice[]
	/** The exact track geometry DB draws, or [] when none was sent. */
	polyline: Array<{ lat: number, lon: number }>
}

// ---- Raw shapes ----------------------------------------------------------

interface RawLoc {
	locationId?: string
	name?: string
	locationType?: string
	evaNr?: string
	coordinates?: { latitude?: number, longitude?: number }
	position?: { latitude?: number, longitude?: number }
}

// `priority` is a string on disruption notes (himNotizen) but a numeric display
// order on attribute notes (attributNotizen) - so it is typed loosely and
// coerced, never called as a string.
interface RawNote { key?: string, text?: string, priority?: string | number }

interface RawBoardRow {
	zuglaufId?: string
	abgangsDatum?: string
	ezAbgangsDatum?: string
	ankunftsDatum?: string
	ezAnkunftsDatum?: string
	gleis?: string
	ezGleis?: string
	richtung?: string
	abgangsOrt?: { name?: string }
	mitteltext?: string
	kurztext?: string
	zugnummer?: string
	echtzeitNotizen?: RawNote[]
	wagenreihung?: boolean
}

interface RawLoad { klasse?: string, stufe?: number }

interface RawHalt {
	ort?: { name?: string, evaNr?: string, position?: { latitude?: number, longitude?: number } }
	abgangsDatum?: string
	ezAbgangsDatum?: string
	ankunftsDatum?: string
	ezAnkunftsDatum?: string
	gleis?: string
	ezGleis?: string
	ersatzhaltNotiz?: { typ?: string }
	istZusatzhalt?: boolean
	auslastungsInfos?: RawLoad[]
	echtzeitNotizen?: RawNote[]
}

interface RawZuglauf {
	produktGattung?: string
	zugnummer?: string
	mitteltext?: string
	kurztext?: string
	halte?: RawHalt[]
	attributNotizen?: RawNote[]
	himNotizen?: RawNote[]
	polylineGroup?: { polylineDesc?: Array<{ coordinates?: Array<{ latitude?: number, longitude?: number }> }> }
}

// ---- Parsing helpers -----------------------------------------------------

const delayMinutes = (planned?: string | null, actual?: string | null): number | null => {
	if (!planned || !actual) return null
	const diff = (new Date(actual).getTime() - new Date(planned).getTime()) / 60000
	return Number.isFinite(diff) ? Math.round(diff) : null
}

/** DB only marks a cancellation as HOCH; everything else is a lesser note. */
const priorityOf = (raw?: string | number): Notice['priority'] => {
	const value = String(raw ?? '').toUpperCase()
	if (value.includes('HOCH') || value === 'HIGH') return 'HOCH'
	if (value.includes('MITTEL') || value === 'MEDIUM') return 'MITTEL'
	return 'NIEDRIG'
}

const noticesOf = (raw?: RawNote[]): Notice[] => (raw ?? [])
	.map(note => ({ text: (note.text ?? '').trim(), priority: priorityOf(note.priority) }))
	.filter(note => note.text.length > 0)

const occupancyOf = (loads?: RawLoad[]): Occupancy | null => {
	if (!loads || loads.length === 0) return null
	let first = 0
	let second = 0
	for (const load of loads) {
		const klasse = (load.klasse ?? '').toUpperCase()
		if (klasse.includes('1')) first = load.stufe ?? 0
		else if (klasse.includes('2')) second = load.stufe ?? 0
	}
	return { first, second }
}

const stationKind = (type?: string): VendoStation['kind'] => {
	if (type === 'ADR') return 'address'
	if (type === 'POI') return 'poi'
	return 'station'
}

const parseLocation = (raw: RawLoc): VendoStation => {
	const coord = raw.coordinates ?? raw.position
	return {
		locationId: raw.locationId ?? '',
		name: raw.name ?? '',
		evaNr: raw.evaNr ?? null,
		lat: typeof coord?.latitude === 'number' ? coord.latitude : null,
		lon: typeof coord?.longitude === 'number' ? coord.longitude : null,
		kind: stationKind(raw.locationType),
	}
}

const parseBoardRow = (raw: RawBoardRow, arrival: boolean): BoardRow => {
	const planned = arrival ? raw.ankunftsDatum : raw.abgangsDatum
	const actual = arrival ? raw.ezAnkunftsDatum : raw.ezAbgangsDatum
	return {
		zuglaufId: raw.zuglaufId ?? null,
		line: (raw.mitteltext ?? raw.kurztext ?? raw.zugnummer ?? '').trim(),
		towards: (arrival ? raw.abgangsOrt?.name : raw.richtung) ?? '',
		platform: raw.gleis ?? null,
		platformActual: raw.ezGleis && raw.ezGleis !== raw.gleis ? raw.ezGleis : null,
		time: planned ?? '',
		timeActual: actual && actual !== planned ? actual : null,
		delayMinutes: delayMinutes(planned, actual),
		cancelled: hasCancellationNote(raw.echtzeitNotizen),
		notes: noticesOf(raw.echtzeitNotizen).map(note => note.text),
		hasCoachSequence: raw.wagenreihung === true,
	}
}

const parseHalt = (raw: RawHalt): RunStop => ({
	name: raw.ort?.name ?? '',
	evaNr: raw.ort?.evaNr ?? null,
	arrival: raw.ankunftsDatum ?? null,
	arrivalActual: raw.ezAnkunftsDatum && raw.ezAnkunftsDatum !== raw.ankunftsDatum ? raw.ezAnkunftsDatum : null,
	departure: raw.abgangsDatum ?? null,
	departureActual: raw.ezAbgangsDatum && raw.ezAbgangsDatum !== raw.abgangsDatum ? raw.ezAbgangsDatum : null,
	platform: raw.gleis ?? null,
	platformActual: raw.ezGleis && raw.ezGleis !== raw.gleis ? raw.ezGleis : null,
	cancelled: raw.ersatzhaltNotiz?.typ === 'GECANCELT' || hasCancellationNote(raw.echtzeitNotizen),
	additional: raw.istZusatzhalt === true,
	occupancy: occupancyOf(raw.auslastungsInfos),
	// Pair planned and actual by the SAME event, never mixing planned-departure
	// with live-arrival (that invents a delay). Prefer the departure delay, but
	// fall back to the arrival delay when the departure has no realtime yet - a
	// train dwelling 15 min late has its arrival delay in but not its departure
	// one, and committing to the departure pair would drop that known delay.
	delayMinutes: delayMinutes(raw.abgangsDatum, raw.ezAbgangsDatum)
		?? delayMinutes(raw.ankunftsDatum, raw.ezAnkunftsDatum),
	arrivalDelayMinutes: delayMinutes(raw.ankunftsDatum, raw.ezAnkunftsDatum),
	departureDelayMinutes: delayMinutes(raw.abgangsDatum, raw.ezAbgangsDatum),
	lat: typeof raw.ort?.position?.latitude === 'number' ? raw.ort.position.latitude : null,
	lon: typeof raw.ort?.position?.longitude === 'number' ? raw.ort.position.longitude : null,
})

// ---- The client ----------------------------------------------------------

export interface VendoApi {
	searchStations (query: string, opts?: { limit?: number }): Promise<VendoStation[]>
	nearbyStations (lat: number, lon: number, opts?: { radius?: number, limit?: number }): Promise<VendoStation[]>
	departures (evaNr: string, when?: Date): Promise<BoardRow[]>
	arrivals (evaNr: string, when?: Date): Promise<BoardRow[]>
	trainRun (zuglaufId: string): Promise<TrainRun>
}

const pad = (n: number): string => String(n).padStart(2, '0')

// The board is asked in GERMAN wall clock, which is not the device's clock.
// Reading `when.getHours()` / `getDate()` renders the instant in the phone's own
// zone, so a traveller whose phone is not on Berlin time queried the wrong hour -
// or, around midnight, the wrong day - and got a board an offset away from now.
// `journey-capture.ts` avoids the same trap by reading the wall clock straight
// off DB's ISO string; here there is no ISO to read, so the zone is applied
// explicitly. Intl is fine in this module: it is UI-only and never reaches the
// Background Runner (see the header).
const BERLIN_PARTS = new Intl.DateTimeFormat('en-CA', {
	timeZone: 'Europe/Berlin',
	year: 'numeric', month: '2-digit', day: '2-digit',
	hour: '2-digit', minute: '2-digit', hour12: false,
})

/** `when` as Berlin wall clock: `{ datum: "YYYY-MM-DD", zeit: "HH:MM" }`. */
const berlinWallClock = (when: Date): { datum: string, zeit: string } => {
	const parts: Record<string, string> = {}
	for (const part of BERLIN_PARTS.formatToParts(when)) parts[part.type] = part.value
	return {
		datum: `${parts.year}-${parts.month}-${parts.day}`,
		// Intl renders midnight as "24" in some engines; normalise it to "00".
		zeit: `${pad(Number(parts.hour) % 24)}:${parts.minute}`,
	}
}

export const createVendoApi = ({ transport, meter, retries = 3, onBlocked }: {
	transport: Transport
	meter?: Meter
	retries?: number
	/** Same stored-block recovery `createDbApi` takes; see `db-cookies.ts`. */
	onBlocked?: () => Promise<boolean>
}): VendoApi => {
	const callOnce = async (path: string, media: string, method = 'GET', body: string | null = null): Promise<unknown> => {
		const url = `${VENDO_BASE}${path}`
		const startedAt = Date.now()
		let response
		try {
			response = await transport({ url, method, headers: vendoHeaders(media, body !== null), body })
		} catch (error) {
			if (meter) meter.failed++
			throw error
		}
		if (meter) {
			if (response.status === 429) meter.rateLimited++
			meter.record(Date.now() - startedAt)
		}
		if (response.status === 429) throw new RateLimitError(response.status)
		if (response.status === 403 && response.body.includes('OPS_BLOCKED')) throw new BlockedError()
		if (response.status !== 200 && response.status !== 201) {
			throw new Error(`${url} -> HTTP ${response.status}: ${response.body.slice(0, 160)}`)
		}
		try {
			return JSON.parse(response.body)
		} catch {
			throw new Error(`${url} -> unparseable response (${response.body.length} bytes)`)
		}
	}

	// A bounded retry for a TRANSIENT 429 (2s, 4s, 8s), harder than db-api.ts's
	// 800ms base because Vendo's bucket clears slower than int.bahn.de's. It does
	// NOT try to outlast a genuinely-stuck bucket - Besser-Bahn's comments claim
	// that can take minutes, and a minutes-long spinner on an interactive board is
	// worse than a clear "gerade nicht erreichbar". After the attempts it rethrows,
	// and the caller shows that message. (The exact hot-window is unmeasured here;
	// if it proves long in practice, measure it and document it like the other DB
	// hosts in docs/db-api-findings.md rather than widening this blindly.)
	// One retry after a cleared cookie jar, for the same reason db-api.ts has it:
	// a stored bot-manager verdict is not transient and outlives every relaunch.
	const callOnceUnblocking = async (path: string, media: string, method?: string, body?: string | null): Promise<unknown> => {
		try {
			return await callOnce(path, media, method, body)
		} catch (error) {
			if (!(error instanceof Error) || error.name !== 'BlockedError') throw error
			if (!onBlocked || !(await onBlocked())) throw error
			return await callOnce(path, media, method, body)
		}
	}

	const call = async (path: string, media: string, method?: string, body?: string | null): Promise<unknown> => {
		for (let attempt = 0; ; attempt++) {
			try {
				return await callOnceUnblocking(path, media, method, body)
			} catch (error) {
				const isRateLimit = error instanceof Error && error.name === 'RateLimitError'
				if (!isRateLimit || attempt >= retries) throw error
				await new Promise(resolve => setTimeout(resolve, 2000 * (2 ** attempt)))
			}
		}
	}

	const board = async (kind: 'abfahrt' | 'ankunft', evaNr: string, when: Date): Promise<BoardRow[]> => {
		const { datum, zeit } = berlinWallClock(when)
		const body = JSON.stringify({
			anfrageZeit: zeit,
			datum,
			ursprungsBahnhofId: evaNr,
			verkehrsmittel: ['ALL'],
		})
		const data = await call(`/bahnhofstafel/${kind}`, MEDIA.board, 'POST', body) as Record<string, unknown>
		const rows = (data[kind === 'abfahrt' ? 'bahnhofstafelAbfahrtPositionen' : 'bahnhofstafelAnkunftPositionen'] ?? []) as RawBoardRow[]
		return rows.map(row => parseBoardRow(row, kind === 'ankunft'))
	}

	const fetchRun = async (zuglaufId: string): Promise<TrainRun> => {
		const data = await call(`/zuglauf/${encodeURIComponent(zuglaufId)}`, MEDIA.zuglauf) as RawZuglauf
		const stops = (data.halte ?? []).map(parseHalt)
		const polyline = (data.polylineGroup?.polylineDesc ?? [])
			.flatMap(desc => desc.coordinates ?? [])
			.filter(point => typeof point.latitude === 'number' && typeof point.longitude === 'number')
			.map(point => ({ lat: point.latitude as number, lon: point.longitude as number }))
		return {
			line: (data.mitteltext ?? data.kurztext ?? data.zugnummer ?? '').trim(),
			number: data.zugnummer ?? null,
			category: data.produktGattung ?? null,
			destination: stops.length > 0 ? stops[stops.length - 1].name : null,
			stops,
			notices: [...noticesOf(data.himNotizen), ...noticesOf(data.attributNotizen)],
			polyline,
		}
	}

	return {
		async searchStations (query, { limit = 8 } = {}) {
			const body = JSON.stringify({ locationTypes: ['ALL'], searchTerm: query })
			const results = await call('/location/search', MEDIA.location, 'POST', body) as RawLoc[]
			return results.slice(0, limit).map(parseLocation)
		},

		async nearbyStations (lat, lon, { radius = 2000, limit = 8 } = {}) {
			const body = JSON.stringify({
				area: { coordinates: { latitude: lat, longitude: lon }, radius },
				maxResults: limit,
				operatingSystem: operatingSystem(),
				products: ['ALL'],
				types: ['ST'],
			})
			const data = await call('/location/nearby/bytypes', MEDIA.location, 'POST', body) as { fahrplanAuskunftLocations?: RawLoc[] }
			return (data.fahrplanAuskunftLocations ?? []).slice(0, limit).map(parseLocation)
		},

		departures (evaNr, when = new Date()) { return board('abfahrt', evaNr, when) },
		arrivals (evaNr, when = new Date()) { return board('ankunft', evaNr, when) },

		trainRun (zuglaufId) { return fetchRun(zuglaufId) },
	}
}
