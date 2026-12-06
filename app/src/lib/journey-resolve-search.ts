import type { DbApi } from './db-api.js'
import { berlinWallClock } from './shop-link.js'
import type { FareOptions, Leg, Station } from './types.js'
import type { LegDelays } from './journey-track.js'
import { closestWithinWindow, linesMatch } from './journey-resolve-match.js'

/**
 * Realtime for a leg the departure board cannot reach.
 *
 * ⛔ Measured 2026-09-01 against the live API: `bahnhofstafel/abfahrt` IGNORES
 * the requested time and always answers with roughly one hour from NOW - asking
 * for 12:21 and for 10:05 returns the identical 09:55-11:02 window, and asking
 * for tomorrow 14:00 returns tomorrow 10:02-11:02. Four alternative field names
 * (`zeit`, `anfrageZeitpunkt`, `abgangsDatum`, `uhrzeit`) change nothing, so it
 * is the endpoint and not our request shape. A train departing later today is
 * therefore never on the board.
 *
 * The connection search does carry realtime that far out (verified the same
 * day: a train four hours out came back with `arrivalRealtime`), so it answers
 * the one question that matters before boarding - when do I arrive, and is that
 * still true. It returns no stop list, so the next stop, platforms along the
 * run and the carriage order stay absent until the board can reach the train.
 */
const stationCache = new Map<string, Station>()

/** The DB location for a stored stop; cached for the lifetime of this module (one runner dispatch). */
export const stationFor = async (api: DbApi, name: string, extId: string | null): Promise<Station | null> => {
	const key = `${name}|${extId ?? ''}`
	const cached = stationCache.get(key)
	if (cached) {
		return cached
	}
	const found = await api.locations(name, { limit: extId ? 10 : 1 })
	const station = (extId ? found.find(one => one.extId === extId) : undefined) ?? found[0]
	if (!station) {
		return null
	}
	stationCache.set(key, station)
	return station
}

export const resolveLegViaSearch = async (
	api: DbApi,
	options: FareOptions,
	leg: Leg,
): Promise<LegDelays | null> => {
	if (!leg.fromExtId) {
		return null
	}
	try {
		const [from, to] = await Promise.all([
			stationFor(api, leg.from, leg.fromExtId),
			stationFor(api, leg.to, leg.toExtId),
		])
		if (!from || !to) {
			return null
		}
		// ⛔ Wall clock, not the stored zoned time: `journeysAt` reads the string
		// as Berlin local, so a trailing "+02:00" shifts the search by two hours
		// and the train is never in the answer.
		const found = await api.journeysAt(from.id, to.id, berlinWallClock(leg.departure), options)
		const sameTrain = found.filter(one => one.legs.length > 0 && linesMatch(one.legs[0].line, leg.line))
		const match = closestWithinWindow(sameTrain, one => one.departure, new Date(leg.departure).getTime())
		if (!match) {
			return null
		}
		const departureDelay = match.departureRealtime?.delayMinutes
		const arrivalDelay = match.arrivalRealtime?.delayMinutes
		return {
			...(departureDelay === undefined ? {} : { departureDelayMin: departureDelay }),
			...(arrivalDelay === undefined ? {} : { arrivalDelayMin: arrivalDelay }),
		}
	} catch {
		// One unreachable search must not break the whole companion.
		return null
	}
}
