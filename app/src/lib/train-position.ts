// The existing Zuglauf has stop forecasts and track geometry, not train GPS.
// Estimate a point on that geometry only while its response is fresh. Never
// extrapolate past a stop, across missing coordinates, or after a failed poll.
import type { RunStop, TrainRun } from './db-vendo.js'
import { arrivalMs, departureMs } from './live-trip.js'
import type { GeoPoint } from './route-map.js'

export const TRAIN_POSITION_FRESH_MS = 90_000

export interface TrainPosition {
	point: GeoPoint | null
	state: 'before' | 'between' | 'at-stop' | 'arrived' | 'unknown'
	previousIndex: number | null
	nextIndex: number | null
	stale: boolean
}

export const validGeoPoint = (point: GeoPoint): boolean =>
	Number.isFinite(point.lat) && Number.isFinite(point.lon)
	&& Math.abs(point.lat) <= 90 && Math.abs(point.lon) <= 180
	&& !(point.lat === 0 && point.lon === 0)

const location = (stop: RunStop | undefined): GeoPoint | null => {
	if (!stop || stop.lat === null || stop.lon === null) return null
	const point = { lat: stop.lat, lon: stop.lon }
	return validGeoPoint(point) ? point : null
}

const distance = (a: GeoPoint, b: GeoPoint): number =>
	Math.hypot((b.lon - a.lon) * Math.cos((a.lat + b.lat) * Math.PI / 360), b.lat - a.lat)

/** Snap a halt to the nearest segment, then interpolate by distance on the track. */
const betweenOnTrack = (polyline: GeoPoint[], from: GeoPoint, to: GeoPoint, fraction: number): GeoPoint | null => {
	if (polyline.length < 2 || polyline.some(point => !validGeoPoint(point))) return null
	const forward = distance(polyline[0], from) + distance(polyline[polyline.length - 1], to)
	const reverse = distance(polyline[0], to) + distance(polyline[polyline.length - 1], from)
	const line = forward <= reverse ? polyline : [...polyline].reverse()
	const lengths = [0]
	for (let i = 1; i < line.length; i++) lengths.push(lengths[i - 1] + distance(line[i - 1], line[i]))
	const snap = (point: GeoPoint, after: number): number | null => {
		let bestGap = Infinity
		let best: number | null = null
		const cosine = Math.cos(point.lat * Math.PI / 180)
		for (let i = 1; i < line.length; i++) {
			const a = line[i - 1], b = line[i]
			const x = (b.lon - a.lon) * cosine, y = b.lat - a.lat
			const denominator = x * x + y * y
			const t = denominator ? Math.max(0, Math.min(1,
				((point.lon - a.lon) * cosine * x + (point.lat - a.lat) * y) / denominator)) : 0
			const offset = lengths[i - 1] + t * (lengths[i] - lengths[i - 1])
			if (offset < after) continue
			const gap = distance(point, { lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) })
			if (gap < bestGap) { bestGap = gap; best = offset }
		}
		// A coordinate far from the supplied track cannot establish a position.
		return bestGap < 0.03 ? best : null
	}
	const start = snap(from, 0)
	const end = start === null ? null : snap(to, start)
	if (start === null || end === null || end <= start) return null
	const target = start + fraction * (end - start)
	for (let i = 1; i < line.length; i++) {
		if (lengths[i] < target) continue
		const segment = lengths[i] - lengths[i - 1]
		const t = segment ? (target - lengths[i - 1]) / segment : 0
		return { lat: line[i - 1].lat + t * (line[i].lat - line[i - 1].lat), lon: line[i - 1].lon + t * (line[i].lon - line[i - 1].lon) }
	}
	return line[line.length - 1]
}

export const estimateTrainPosition = (run: TrainRun, nowMs: number, receivedAt: number | null): TrainPosition => {
	const stale = receivedAt === null || !Number.isFinite(receivedAt) || nowMs - receivedAt > TRAIN_POSITION_FRESH_MS
	// Update only with a successful rail response. A clock tick must never
	// invent further motion while a poll is pending or failing.
	const at = receivedAt
	const unknown: TrainPosition = { point: null, state: 'unknown', previousIndex: null, nextIndex: null, stale }
	if (at === null || !Number.isFinite(at)) return unknown
	const indices = run.stops.flatMap((stop, index) => stop.cancelled ? [] : [index])
	if (!indices.length) return unknown
	for (let n = 0; n < indices.length; n++) {
		const index = indices[n], stop = run.stops[index]
		const arrival = arrivalMs(stop), departure = departureMs(stop)
		if (arrival !== null && Number.isFinite(arrival) && at < arrival) {
			if (n === 0) return { ...unknown, state: 'before', nextIndex: index }
			const previousIndex = indices[n - 1], previous = run.stops[previousIndex]
			const left = departureMs(previous)
			if (left === null || !Number.isFinite(left) || arrival <= left) return unknown
			if (at <= left) return { point: location(previous), state: 'at-stop', previousIndex, nextIndex: previousIndex, stale }
			const from = location(previous), to = location(stop)
			const hasForecast = previous.departureActual !== null || stop.arrivalActual !== null
			const point = from && to && hasForecast
				? betweenOnTrack(run.polyline, from, to, Math.max(0, Math.min(1, (at - left) / (arrival - left))))
				: null
			return { point, state: 'between', previousIndex, nextIndex: index, stale }
		}
		if (departure !== null && Number.isFinite(departure) && at < departure) {
			return { point: location(stop), state: n === 0 && arrival === null ? 'before' : 'at-stop', previousIndex: index, nextIndex: index, stale }
		}
		if (n === indices.length - 1 && arrival !== null && Number.isFinite(arrival) && at >= arrival) {
			return { point: location(stop), state: 'arrived', previousIndex: index, nextIndex: index, stale }
		}
		if (arrival === null && departure === null) return unknown
	}
	return unknown
}
