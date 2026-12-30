// Client for DB's "vendo"/movas pricing API, as used by bahn.de itself.
//
// Transport-injected on purpose: the identical module runs in the WebView (via
// CapacitorHttp's patched fetch), inside the Background Runner (its own fetch),
// and behind the dev relay in a browser. Request shapes were captured from
// bahn.de's own frontend in Chrome DevTools, then each option below was
// re-verified against the live API on 2026-08-05 - see docs/db-api-findings.md
// for the measurements.

import type { Meter } from './throttle.js'
import { createVendoFareApi } from './db-vendo-fares.js'
import { BlockedError } from './db-errors.js'
import {
	clearWebRecoveryCooldown,
	isNamedError,
	noteWebRecovery,
	requestJson,
	retryOnceUnblocked,
	retryRateLimited,
	withWebRecoveryCooldown,
	type JsonClient,
} from './db-api-call.js'
import { jsonHeaders, type JourneyRequestExtras } from './db-api-request.js'
import { createWebDbApi, type DbCall } from './db-api-web.js'
import type { FlixTicketQuote } from './flix-ticket-quote.js'
import type { Connection, DayFares, FareOffer, FareOptions, Station, Transport } from './types.js'
import { cachedFareLadder, shareFareLadderCache } from './first-class-fares.js'

export { BlockedError } from './db-errors.js'
export {
	fareRequestBody,
	groupTravellers,
	toShortLid,
	type FareRequestExtras,
	type JourneyRequestExtras,
} from './db-api-request.js'

/** With `rejectionsMayHideBlock`: any transport rejection except a deadline is read as a block. */
const hiddenBlock = (error: unknown): unknown =>
	isNamedError(error, 'RequestTimeoutError') ? error : new BlockedError()

export interface DbApi {
	locations (query: string, opt?: { limit?: number }): Promise<Station[]>
	bestPriceForDay (from: string, to: string, isoDay: string, options: FareOptions): Promise<DayFares>
	/**
	 * Priced journeys departing around a specific time. Needed for split
	 * ticketing: tagesbestpreis returns a whole-day minimum, which may belong to
	 * a different train than the one being split. Also the only endpoint that
	 * honours `deutschlandTicketOwned`.
	 */
	journeysAt (
		from: string,
		to: string,
		isoDateTime: string,
		options: FareOptions,
		extras?: JourneyRequestExtras,
	): Promise<Connection[]>
	/**
	 * Every purchasable fare for one exact connection. The journeys endpoint
	 * always returns `reiseAngebote: []`; recon is the only source of the fare
	 * names, their conditions, and DB's own BahnCard saving figure.
	 */
	fareLadder (refreshToken: string, isoDateTime: string, options: FareOptions): Promise<FareOffer[]>
	/** DB's ticket evidence for a Flix-bearing journey, including indicative quotes. */
	flixTicketQuote? (
		refreshToken: string, isoDateTime: string, options: FareOptions, expected?: Connection,
	): Promise<FlixTicketQuote | null>
	/** DB's live fee for reserving this exact selected connection, when bookable. */
	reservationPrice? (connection: Connection, options: FareOptions): Promise<number | null>
	/** Resolve the exact connection carried by a DB Navigator share. */
	journeyFromShare (sharedText: string, options: FareOptions): Promise<Connection | null>
}

/** How long a session stays on Vendo after `int.bahn.de` rejects this client. */
export const VENDO_LATCH_TTL_MS = 30 * 60 * 1000

let vendoLatchedUntil = 0

const isVendoLatched = (now = Date.now()): boolean => now < vendoLatchedUntil

const latchVendo = (now = Date.now()): void => {
	vendoLatchedUntil = now + VENDO_LATCH_TTL_MS
}

/** Test hook: clear the session-wide Vendo fallback latch and web-recovery cooldown. */
export const resetVendoSession = (): void => {
	vendoLatchedUntil = 0
	clearWebRecoveryCooldown()
}

/** The two API families. */
interface Backends {
	web: DbApi
	vendo: DbApi
}

const withVendoFallback = async <T>(
	backends: Backends,
	request: (backend: DbApi) => Promise<T>,
	latch = true,
): Promise<T> => {
	if (isVendoLatched()) {
		return await request(backends.vendo)
	}
	try {
		return await request(backends.web)
	} catch (error) {
		if (!isNamedError(error, 'BlockedError')) {
			throw error
		}
		// The cookie recovery already retried the web host once. Verify the
		// Vendo request succeeds before latching the session so a Vendo outage
		// or a no-network fallback (reservationPrice) never strands later calls.
		const result = await request(backends.vendo)
		if (latch) {
			latchVendo()
		}
		return result
	}
}

// A station lookup is the one request with no page to fall back on: when it
// fails, the field shows no list at all and the form then asks for a pick
// from a list nobody saw (report, 2026-09-21). So any failure, not only a
// block, gets one try on the other backend before the field gives up.
const lookupStations = async (
	backends: Backends, query: string, options: { limit?: number } | undefined,
): Promise<Station[]> => {
	const startedOnVendo = isVendoLatched()
	let triedVendo = startedOnVendo
	try {
		return await withVendoFallback(backends, backend => {
			if (backend === backends.vendo) {
				triedVendo = true
			}
			return backend.locations(query, options)
		})
	} catch (error) {
		if (isNamedError(error, 'RateLimitError')) {
			throw error
		}
		if (!startedOnVendo && triedVendo) {
			throw error
		}
		const other = startedOnVendo ? backends.web : backends.vendo
		return await other.locations(query, options)
	}
}

export const createDbApi = ({ transport, meter, retries = 3, onBlocked, onVendoBlocked, rejectionsMayHideBlock = false }: {
	transport: Transport
	meter?: Meter
	retries?: number
	/**
	 * Clears a block DB's bot manager has stored on this device, returning
	 * whether anything was cleared. Injected rather than imported because this
	 * module also runs in the Background Runner, whose engine ships no plugins
	 * and would die on the import - see `db-cookies.ts` for what it does.
	 */
	onBlocked?: () => Promise<boolean>
	/**
	 * Optional separate recovery latch for Vendo so an initial `int.bahn.de` 403
	 * on Android does not consume Vendo's own one-shot Cronet cookie reset.
	 */
	onVendoBlocked?: () => Promise<boolean>
	/**
	 * The Background Runner's Android fetch rejects every HTTP error status with
	 * nothing but the URL ("KOTLIN FETCH ERROR: FileNotFoundException"), so an
	 * OPS_BLOCKED 403 never reaches the check below and the Vendo fallback never
	 * ran: on a blocked network every alert day failed (Pixel 7a, 2026-09-18).
	 * With this set, a rejection other than a deadline counts as a block.
	 */
	rejectionsMayHideBlock?: boolean
}): DbApi => {
	const client: JsonClient = {
		transport,
		meter,
		// The Android edge response changed from the JSON OPS_BLOCKED body to a
		// plain 403. These public offer endpoints have no authorization contract,
		// so a 403 is the same client verdict and must reach the Vendo fallback.
		isBlocked: response => response.status === 403 || response.status === 452,
		rejection: rejectionsMayHideBlock ? hiddenBlock : undefined,
	}
	const callOnce = (url: string, method = 'GET', body: string | null = null): Promise<unknown> =>
		requestJson(client, { url, method, headers: jsonHeaders(), body })

	const onWebBlocked = onBlocked
		? async (): Promise<boolean> => {
			const cleared = await onBlocked()
			if (cleared) {
				noteWebRecovery()
			}
			return cleared
		}
		: undefined
	const onVendoCallBlocked = withWebRecoveryCooldown(onVendoBlocked ?? onBlocked)

	// Covers one-off calls such as locations(), which do not go through runPool.
	// A cleared block is retried once without spending a 429 attempt - see
	// `retryOnceUnblocked`.
	const call: DbCall = (url, method, body) => retryRateLimited(
		() => retryOnceUnblocked(() => callOnce(url, method, body), onWebBlocked),
		retries,
		800,
	)

	const backends: Backends = {
		web: createWebDbApi(call, transport),
		vendo: createVendoFareApi({
			transport,
			meter,
			retries,
			onBlocked: onVendoCallBlocked,
			onSuccess: clearWebRecoveryCooldown,
		}),
	}
	const api: DbApi = {
		locations: (query, options) => lookupStations(backends, query, options),
		bestPriceForDay: (from, to, isoDay, options) => withVendoFallback(
			backends, backend => backend.bestPriceForDay(from, to, isoDay, options),
		),
		journeysAt: (from, to, isoDateTime, options, extras) => withVendoFallback(
			backends, backend => backend.journeysAt(from, to, isoDateTime, options, extras),
		),
		fareLadder: (refreshToken, isoDateTime, options) => withVendoFallback(
			backends, backend => backend.fareLadder(refreshToken, isoDateTime, options),
		),
		flixTicketQuote: (token, at, options, expected) => withVendoFallback(
			backends, backend => backend.flixTicketQuote?.(token, at, options, expected) ?? Promise.resolve(null),
		),
		reservationPrice: (connection, options) => withVendoFallback(
			backends,
			backend => backend.reservationPrice?.(connection, options) ?? Promise.resolve(null),
			false,
		),
		journeyFromShare: (sharedText, options) => withVendoFallback(
			backends, backend => backend.journeyFromShare(sharedText, options),
		),
	}
	const requestFareLadder = api.fareLadder
	shareFareLadderCache(api, transport)
	api.fareLadder = (token, at, options) => cachedFareLadder(api, token, at, options, requestFareLadder)
	return api
}
