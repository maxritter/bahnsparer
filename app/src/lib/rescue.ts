// Connection-Rescue: when a transfer is at risk, search onward connections from
// the transfer station to the destination and rank them by how much earlier they
// get the traveller there than riding the planned (now-late) train. Builds on the
// journey companion - it is the "get off / change here instead" answer.
//
// The planned onward train is EXCLUDED from the alternatives: an option that IS
// the train you might miss can never beat itself and would drown the real
// alternatives. Ranking is by arrival at the destination, soonest first.

import type { DbApi } from './db-api.js'
import { berlinWallClock } from './shop-link.js'
import type { Connection, FareOptions, Leg, Station } from './types.js'

export interface RescueOption {
	/** The first train of the alternative. */
	line: string
	departure: string
	arrival: string
	changes: number
	price: number | null
	/** Complete journey, retained so the traveller can continue tracking it. */
	connection: Connection
	/** Minutes earlier at the destination than the planned onward train; may be <= 0. */
	gainMinutes: number
}

export interface RescueResult {
	/** When the planned (late) onward train reaches the destination, ISO. */
	baselineArrival: string | null
	/** Alternatives, soonest arrival first, the planned train removed. */
	options: RescueOption[]
	/** False when a station or the search could not be resolved - "we don't know". */
	complete: boolean
}

const ms = (iso: string): number => new Date(iso).getTime()
const sameMinute = (a: string, b: string): boolean => Math.abs(ms(a) - ms(b)) < 60_000
const normLine = (line: string): string => line.toLowerCase().replaceAll(/\s+/g, '')
const sameLine = (a: string, b: string): boolean => normLine(a) === normLine(b)

/** DB expects the search time as Berlin wall clock, without a UTC suffix. */
export const rescueSearchTime = (arrivalISO: string, delayMinutes: number): string =>
	berlinWallClock(new Date(ms(arrivalISO) + delayMinutes * 60_000).toISOString())

export interface RescueStationIds {
	transfer: string | null
	destination: string | null
	/**
	 * A station the caller already holds skips its lookup - the summary's
	 * pre-trip preview knows the search's own destination Station, so asking
	 * DB's location endpoint for it again would spend a pooled request on a
	 * question the app has already answered.
	 */
	resolvedTransfer?: Station
	resolvedDestination?: Station
}

export interface PlannedTrain {
	line: string
	departure: string
}

/** One onward search: from the transfer station to the destination, after the delayed arrival. */
export interface RescueRequest {
	transferName: string
	destName: string
	/** The delayed arrival at the transfer; alternatives leave after it. */
	afterISO: string
	/** When the planned onward train reaches the destination, for the minutes-saved figure. */
	baselineArrivalISO: string | null
	/** The planned onward train, dropped from the alternatives. */
	exclude: PlannedTrain
	options: FareOptions
	stationIds?: RescueStationIds
}

const NO_STATION_IDS: RescueStationIds = { transfer: null, destination: null }

const stationByExtId = (stations: Station[], extId: string | null): Station | undefined =>
	extId ? stations.find(station => station.extId === extId) : stations[0]

const isPlannedTrain = (first: Leg, exclude: PlannedTrain): boolean =>
	sameLine(first.line, exclude.line) && sameMinute(first.departure, exclude.departure)

/**
 * Ranks the alternatives against the planned onward train. `exclude` identifies
 * that train (first line + its departure) so it is dropped. `baselineArrivalISO`
 * is when it would reach the destination, for the minutes-saved figure.
 */
export const rescueOptions = (
	alternatives: Connection[],
	baselineArrivalISO: string | null,
	exclude: PlannedTrain,
): RescueOption[] => {
	const baseMs = baselineArrivalISO ? ms(baselineArrivalISO) : null
	return alternatives
		.flatMap((connection): RescueOption[] => {
			const firstTrain = connection.legs.find(leg => leg.product !== 'WALK')
			if (!firstTrain || isPlannedTrain(firstTrain, exclude)) {
				return []
			}
			return [{
				line: firstTrain.line,
				departure: firstTrain.departure,
				arrival: connection.arrival,
				changes: connection.changes,
				price: connection.price,
				connection,
				gainMinutes: baseMs === null ? 0 : Math.round((baseMs - ms(connection.arrival)) / 60_000),
			}]
		})
		.sort((a, b) => ms(a.arrival) - ms(b.arrival))
}

/**
 * Searches onward connections from `transferName` to `destName`, leaving after
 * `afterISO` (the delayed arrival at the transfer), and ranks them. Resolves the
 * two station ids through the fare lookup first. `complete` is false when a
 * lookup or the search fails, so the UI can say "couldn't check" rather than
 * "nothing better exists".
 */
export const findRescue = async (api: DbApi, request: RescueRequest): Promise<RescueResult> => {
	const {
		transferName, destName, afterISO, baselineArrivalISO, exclude, options,
		stationIds = NO_STATION_IDS,
	} = request
	try {
		const [fromStations, toStations] = await Promise.all([
			stationIds.resolvedTransfer
				? [stationIds.resolvedTransfer]
				: api.locations(transferName, { limit: stationIds.transfer ? 10 : 1 }),
			stationIds.resolvedDestination
				? [stationIds.resolvedDestination]
				: api.locations(destName, { limit: stationIds.destination ? 10 : 1 }),
		])
		const from = stationIds.resolvedTransfer ?? stationByExtId(fromStations, stationIds.transfer)
		const to = stationIds.resolvedDestination ?? stationByExtId(toStations, stationIds.destination)
		if (!from || !to) {
			return { baselineArrival: baselineArrivalISO, options: [], complete: false }
		}
		const alternatives = await api.journeysAt(from.id, to.id, afterISO, options)
		return { baselineArrival: baselineArrivalISO, options: rescueOptions(alternatives, baselineArrivalISO, exclude), complete: true }
	} catch {
		return { baselineArrival: baselineArrivalISO, options: [], complete: false }
	}
}
