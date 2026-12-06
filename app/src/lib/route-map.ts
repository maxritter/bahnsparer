// Fully-local route geometry for the on-device Streckenverlauf: project a
// train's track polyline and its stops to SVG coordinates. No map tiles, no
// basemap, no third-party host. This remains the offline route overview and
// fallback beside the optional geographic train map. It draws data DB already
// sent with the Zuglauf (the polyline and each stop's lat/lon).
//
// Projection: equirectangular with a cosine(latitude) correction on longitude,
// so at Germany's latitudes one degree east covers the right screen distance
// against one degree north. Good enough for a single route's shape; this is not
// a navigation map.

export interface GeoPoint {
	lat: number
	lon: number
}

export interface StopPoint extends GeoPoint {
	/** Index back into the original stop list, so the caller can label/colour it. */
	index: number
}

export interface RouteGeometry {
	/** The SVG path `d` for the track line. */
	path: string
	/** Projected stop positions, in journey order. */
	stops: Array<{ x: number, y: number, index: number }>
	width: number
	height: number
}

/**
 * How many polyline points a 320px-wide box can actually show.
 *
 * DB sends the real track geometry - 1336 points on one measured run - and the
 * live views re-fetch it every 30 seconds, so the whole polyline was projected
 * and re-serialised into a ~20KB `d` string four times a minute for a drawing
 * where most of those points land on the same pixel. Sampling evenly keeps the
 * shape and the two endpoints. `Math.min(...points)` further down also spreads
 * the array, which this keeps well clear of the argument limit.
 */
const MAX_LINE_POINTS = 400

/** `line`, thinned to at most `MAX_LINE_POINTS`, both ends kept. */
const thin = (line: GeoPoint[]): GeoPoint[] => {
	if (line.length <= MAX_LINE_POINTS) {
		return line
	}
	const step = (line.length - 1) / (MAX_LINE_POINTS - 1)
	return Array.from({ length: MAX_LINE_POINTS }, (_, i) => line[Math.round(i * step)])
}

const projectRaw = (p: GeoPoint, lat0: number): { x: number, y: number } => ({
	x: p.lon * Math.cos((lat0 * Math.PI) / 180),
	// Screen y grows downward, latitude grows upward: negate so north is up.
	y: -p.lat,
})

/**
 * Projects `polyline` and `stops` into one shared SVG box. The track line uses
 * the polyline when DB sent one, else it connects the stops directly. Returns
 * null when there is nothing to draw (fewer than two positioned points).
 */
export const projectRoute = (
	polyline: GeoPoint[],
	stops: StopPoint[],
	options: { width?: number, height?: number, padding?: number } = {},
): RouteGeometry | null => {
	const width = options.width ?? 320
	const height = options.height ?? 200
	const padding = options.padding ?? 16

	const positioned = stops.filter(s => Number.isFinite(s.lat) && Number.isFinite(s.lon))
	const line = thin(polyline.length >= 2 ? polyline : positioned)
	if (line.length < 2 && positioned.length < 2) {
		return null
	}

	// One transform for everything, from the union of every point, so the stop
	// dots land exactly on the track line.
	const all: GeoPoint[] = [...line, ...positioned]
	const lat0 = all.reduce((sum, p) => sum + p.lat, 0) / all.length
	const raw = all.map(p => projectRaw(p, lat0))
	const minX = Math.min(...raw.map(p => p.x))
	const maxX = Math.max(...raw.map(p => p.x))
	const minY = Math.min(...raw.map(p => p.y))
	const maxY = Math.max(...raw.map(p => p.y))

	const spanX = maxX - minX
	const spanY = maxY - minY
	// A dead-straight north-south or east-west route has zero span on one axis;
	// guard the divide and let the other axis set the scale.
	const scale = Math.min(
		spanX > 0 ? (width - 2 * padding) / spanX : Infinity,
		spanY > 0 ? (height - 2 * padding) / spanY : Infinity,
	)
	const usableScale = Number.isFinite(scale) ? scale : 1
	// Centre the drawn extent within the box.
	const drawnW = spanX * usableScale
	const drawnH = spanY * usableScale
	const offsetX = padding + (width - 2 * padding - drawnW) / 2
	const offsetY = padding + (height - 2 * padding - drawnH) / 2

	const toScreen = (p: GeoPoint): { x: number, y: number } => {
		const r = projectRaw(p, lat0)
		return {
			x: offsetX + (r.x - minX) * usableScale,
			y: offsetY + (r.y - minY) * usableScale,
		}
	}

	const round = (n: number): number => Math.round(n * 10) / 10
	const path = line
		.map((p, i) => {
			const s = toScreen(p)
			return `${i === 0 ? 'M' : 'L'}${round(s.x)} ${round(s.y)}`
		})
		.join(' ')

	return {
		path,
		stops: positioned.map(s => {
			const screen = toScreen(s)
			return { x: round(screen.x), y: round(screen.y), index: s.index }
		}),
		width,
		height,
	}
}
