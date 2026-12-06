// The existing Zuglauf has stop forecasts and track geometry, not train GPS.
// Estimate a point on that geometry only while its response is fresh. Never
// extrapolate past a stop, across missing coordinates, or after a failed poll.
import type { RunStop, TrainRun } from './db-vendo.js'
import { arrivalMs, departureMs } from './live-trip.js'
import type { GeoPoint } from './route-map.js'
import { betweenOnTrack, clamp01, validGeoPoint } from './train-position-track.js'

export { validGeoPoint } from './train-position-track.js'

export const TRAIN_POSITION_FRESH_MS = 90_000

export interface TrainPosition {
	point: GeoPoint | null
	state: 'before' | 'between' | 'at-stop' | 'arrived' | 'unknown'
	previousIndex: number | null
	nextIndex: number | null
	stale: boolean
}

const location = (stop: RunStop | undefined): GeoPoint | null => {
	const lat = stop?.lat ?? null
	const lon = stop?.lon ?? null
	if (lat === null || lon === null) {
		return null
	}
	const point = { lat, lon }
	return validGeoPoint(point) ? point : null
}

const finite = (value: number | null): value is number => value !== null && Number.isFinite(value)

interface PositionContext {
	run: TrainRun
	/** When the rail response arrived; the only clock the estimate moves with. */
	at: number
	/** Indices of the stops the train still calls at. */
	indices: number[]
	unknown: TrainPosition
	stale: boolean
}

/** The train is due at stop `n` but has not reached it yet. */
const approachingPosition = (context: PositionContext, n: number, arrival: number): TrainPosition => {
	const { run, at, indices, unknown, stale } = context
	const index = indices[n]
	if (n === 0) {
		return { ...unknown, state: 'before', nextIndex: index }
	}
	const previousIndex = indices[n - 1]
	const previous = run.stops[previousIndex]
	const left = departureMs(previous)
	if (!finite(left) || arrival <= left) {
		return unknown
	}
	if (at <= left) {
		return { point: location(previous), state: 'at-stop', previousIndex, nextIndex: previousIndex, stale }
	}
	const stop = run.stops[index]
	const from = location(previous)
	const to = location(stop)
	const hasForecast = previous.departureActual !== null || stop.arrivalActual !== null
	const point = from && to && hasForecast
		? betweenOnTrack(run.polyline, from, to, clamp01((at - left) / (arrival - left)))
		: null
	return { point, state: 'between', previousIndex, nextIndex: index, stale }
}

/** At a stop: a train that has no arrival there is waiting to start its run. */
const dwellState = (n: number, arrival: number | null): TrainPosition['state'] =>
	n === 0 && arrival === null ? 'before' : 'at-stop'

/** The position decided by stop `n`, or null when a later stop decides it. */
const positionAtStop = (context: PositionContext, n: number): TrainPosition | null => {
	const { run, at, indices, unknown, stale } = context
	const index = indices[n]
	const stop = run.stops[index]
	const arrival = arrivalMs(stop)
	const departure = departureMs(stop)
	if (finite(arrival) && at < arrival) {
		return approachingPosition(context, n, arrival)
	}
	if (finite(departure) && at < departure) {
		return { point: location(stop), state: dwellState(n, arrival), previousIndex: index, nextIndex: index, stale }
	}
	if (n === indices.length - 1 && finite(arrival)) {
		return { point: location(stop), state: 'arrived', previousIndex: index, nextIndex: index, stale }
	}
	if (arrival === null && departure === null) {
		return unknown
	}
	return null
}

export const estimateTrainPosition = (run: TrainRun, nowMs: number, receivedAt: number | null): TrainPosition => {
	const stale = !finite(receivedAt) || nowMs - receivedAt > TRAIN_POSITION_FRESH_MS
	const unknown: TrainPosition = { point: null, state: 'unknown', previousIndex: null, nextIndex: null, stale }
	// Update only with a successful rail response. A clock tick must never
	// invent further motion while a poll is pending or failing.
	if (!finite(receivedAt)) {
		return unknown
	}
	const indices = run.stops.flatMap((stop, index) => stop.cancelled ? [] : [index])
	const context: PositionContext = { run, at: receivedAt, indices, unknown, stale }
	for (let n = 0; n < indices.length; n++) {
		const position = positionAtStop(context, n)
		if (position) {
			return position
		}
	}
	return unknown
}
