import type { TrainRun } from './db-vendo.js'
import type { GeoPoint } from './route-map.js'
import { validGeoPoint, type TrainPosition } from './train-position.js'

export const trainRoutePoints = (run: TrainRun): GeoPoint[] => {
	const stops = run.stops.flatMap(stop => stop.lat !== null && stop.lon !== null
		&& validGeoPoint({ lat: stop.lat, lon: stop.lon }) ? [{ lat: stop.lat, lon: stop.lon }] : [])
	if (run.polyline.length < 2 || !run.polyline.every(validGeoPoint)) return stops
	const line = run.polyline
	if (stops.length < 2) return line
	const gap = (a: GeoPoint, b: GeoPoint) => Math.hypot(a.lat - b.lat, a.lon - b.lon)
	const forward = gap(line[0], stops[0]) + gap(line[line.length - 1], stops[stops.length - 1])
	const reverse = gap(line[0], stops[stops.length - 1]) + gap(line[line.length - 1], stops[0])
	return forward <= reverse ? line : [...line].reverse()
}

/** Solid travelled track and a dashed remaining track, both in run order. */
export const trainRouteData = (run: TrainRun, position: TrainPosition) => {
	const line = trainRoutePoints(run)
	const feature = (points: GeoPoint[], phase: 'past' | 'ahead') => ({
		type: 'Feature' as const, properties: { phase },
		geometry: { type: 'LineString' as const, coordinates: points.map(point => [point.lon, point.lat]) },
	})
	if (!position.point || line.length < 2) return { type: 'FeatureCollection' as const, features: line.length >= 2 ? [feature(line, 'ahead')] : [] }
	const point = position.point
	const cosine = Math.cos(point.lat * Math.PI / 180)
	let best = { index: 1, point: line[0], gap: Infinity }
	for (let i = 1; i < line.length; i++) {
		const a = line[i - 1], b = line[i]
		const x = (b.lon - a.lon) * cosine, y = b.lat - a.lat
		const denominator = x * x + y * y
		const t = denominator ? Math.max(0, Math.min(1, ((point.lon - a.lon) * cosine * x + (point.lat - a.lat) * y) / denominator)) : 0
		const snapped = { lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) }
		const gap = Math.hypot((snapped.lon - point.lon) * cosine, snapped.lat - point.lat)
		if (gap < best.gap) best = { index: i, point: snapped, gap }
	}
	return { type: 'FeatureCollection' as const, features: [
		feature([...line.slice(0, best.index), best.point], 'past'),
		feature([best.point, ...line.slice(best.index)], 'ahead'),
	] }
}
