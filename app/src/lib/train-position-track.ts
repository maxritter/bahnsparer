// Track geometry for the train position estimate: snapping stops onto the
// supplied polyline and interpolating between them by distance along it.
import type { GeoPoint } from './route-map.js'

const withinRange = (point: GeoPoint): boolean =>
	Math.abs(point.lat) <= 90 && Math.abs(point.lon) <= 180

const isNullIsland = (point: GeoPoint): boolean => point.lat === 0 && point.lon === 0

export const validGeoPoint = (point: GeoPoint): boolean =>
	Number.isFinite(point.lat) && Number.isFinite(point.lon)
	&& withinRange(point) && !isNullIsland(point)

const distance = (a: GeoPoint, b: GeoPoint): number =>
	Math.hypot((b.lon - a.lon) * Math.cos((a.lat + b.lat) * Math.PI / 360), b.lat - a.lat)

export const clamp01 = (value: number): number => Math.max(0, Math.min(1, value))

const interpolate = (a: GeoPoint, b: GeoPoint, t: number): GeoPoint =>
	({ lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) })

/** The polyline in the direction that runs from `from` to `to`. */
const orientedLine = (polyline: GeoPoint[], first: GeoPoint, last: GeoPoint, from: GeoPoint, to: GeoPoint): GeoPoint[] => {
	const forward = distance(first, from) + distance(last, to)
	const reverse = distance(first, to) + distance(last, from)
	return forward <= reverse ? polyline : [...polyline].reverse()
}

/** Distance along the line up to each vertex. */
const cumulativeLengths = (line: GeoPoint[]): number[] => {
	const lengths = [0]
	for (let i = 1; i < line.length; i++) {
		lengths.push(lengths[i - 1] + distance(line[i - 1], line[i]))
	}
	return lengths
}

/** Where `point` projects onto segment a-b, as a fraction of that segment. */
const projection = (point: GeoPoint, a: GeoPoint, b: GeoPoint): number => {
	const cosine = Math.cos(point.lat * Math.PI / 180)
	const x = (b.lon - a.lon) * cosine
	const y = b.lat - a.lat
	const denominator = x * x + y * y
	if (!denominator) {
		return 0
	}
	return clamp01(((point.lon - a.lon) * cosine * x + (point.lat - a.lat) * y) / denominator)
}

/** Offset along the track of the segment nearest `point`, at or after `after`. */
const snapOffset = (line: GeoPoint[], lengths: number[], point: GeoPoint, after: number): number | null => {
	let bestGap = Infinity
	let best: number | null = null
	for (let i = 1; i < line.length; i++) {
		const a = line[i - 1]
		const b = line[i]
		const t = projection(point, a, b)
		const offset = lengths[i - 1] + t * (lengths[i] - lengths[i - 1])
		if (offset < after) {
			continue
		}
		const gap = distance(point, interpolate(a, b, t))
		if (gap < bestGap) {
			bestGap = gap
			best = offset
		}
	}
	// A coordinate far from the supplied track cannot establish a position.
	return bestGap < 0.03 ? best : null
}

/** The point `target` along the track, or its last vertex past the end. */
const pointAtOffset = (line: GeoPoint[], lengths: number[], target: number, last: GeoPoint): GeoPoint => {
	for (let i = 1; i < line.length; i++) {
		if (lengths[i] < target) {
			continue
		}
		const segment = lengths[i] - lengths[i - 1]
		const t = segment ? (target - lengths[i - 1]) / segment : 0
		return interpolate(line[i - 1], line[i], t)
	}
	return last
}

/** Snap a halt to the nearest segment, then interpolate by distance on the track. */
export const betweenOnTrack = (polyline: GeoPoint[], from: GeoPoint, to: GeoPoint, fraction: number): GeoPoint | null => {
	const first = polyline[0]
	const last = polyline.at(-1)
	if (polyline.length < 2 || !last || polyline.some(point => !validGeoPoint(point))) {
		return null
	}
	const line = orientedLine(polyline, first, last, from, to)
	const lengths = cumulativeLengths(line)
	const start = snapOffset(line, lengths, from, 0)
	const end = start === null ? null : snapOffset(line, lengths, to, start)
	if (start === null || end === null || end <= start) {
		return null
	}
	const lineEnd = line === polyline ? last : first
	return pointAtOffset(line, lengths, start + fraction * (end - start), lineEnd)
}
