// Recognising a coordinate or a map-service share link pasted into the station
// field, so "start from where I am standing" works without knowing the nearest
// station's name. Ported from Besser-Bahn's geo_query.dart.
//
// Pure and Runner-safe (no URL, no DOM): it is regex over a string. The nearest
// stations for a recognised point come from the Vendo nearby endpoint at the
// call site; this module only turns text into a point.

export interface GeoQuery {
	lat: number
	lon: number
	/** What the dropdown says it is showing stations near. */
	label: string
}

const DEFAULT_LABEL = 'dieser Koordinate'

const within = (value: number, min: number, max: number): boolean => value >= min && value <= max

const isFiniteAbsAtMost = (value: number, limit: number): boolean =>
	Number.isFinite(value) && Math.abs(value) <= limit

// 0,0 is the null island - a share link that failed to fill in a real point,
// never a place a traveller means.
const isNullIsland = (lat: number, lon: number): boolean => lat === 0 && lon === 0

const inRange = (lat: number, lon: number): boolean =>
	isFiniteAbsAtMost(lat, 90) && isFiniteAbsAtMost(lon, 180) && !isNullIsland(lat, lon)

const at = (lat: number, lon: number, label = DEFAULT_LABEL): GeoQuery | null =>
	(inRange(lat, lon) ? { lat, lon, label } : null)

/**
 * A bare "lat, lon" pair.
 *
 * BOTH parts must carry a decimal point, so a platform pair like "8 12" or a
 * house number is never misread as a coordinate.
 */
/** A German date+time written with dots, e.g. "12.08 14.30" (day.month hour.minute). */
const looksLikeDateTime = (a: string, b: string): boolean => {
	const af = a.split('.')[1] ?? ''
	const bf = b.split('.')[1] ?? ''
	if (af.length !== 2 || bf.length !== 2) {
		return false
	}
	const day = Math.trunc(Math.abs(Number(a)))
	const hour = Math.trunc(Math.abs(Number(b)))
	const isDate = within(day, 1, 31) && within(Number(af), 1, 12)
	const isTime = within(hour, 0, 23) && within(Number(bf), 0, 59)
	return isDate && isTime
}

/** Expects trimmed text, as `parseGeoQuery` passes it. */
const parseBare = (text: string): GeoQuery | null => {
	const match = /^(-?\d+\.\d+)(?:\s*[,;]\s*|\s+)(-?\d+\.\d+)$/.exec(text)
	if (!match) {
		return null
	}
	// The same shape as a German date+time; reject that reading. Real coordinates
	// anywhere near Germany have a latitude above 31, so this never rejects one.
	if (looksLikeDateTime(match[1], match[2])) {
		return null
	}
	return at(Number(match[1]), Number(match[2]))
}

// `.` in the original `.*$` tail never crossed a line terminator.
const LINE_BREAK = /[\n\r\u2028\u2029]/

/**
 * The text of a final `(...)` group, as `/\(([^)]+)\)$/` would capture it:
 * from the first `(` after any earlier `)` up to the closing one.
 */
const trailingParenthesis = (text: string): string | undefined => {
	if (!text.endsWith(')')) {
		return undefined
	}
	const body = text.slice(0, -1)
	const open = body.indexOf('(', body.lastIndexOf(')') + 1)
	const inner = open < 0 ? '' : body.slice(open + 1)
	return inner || undefined
}

/** `geo:53.4,14.5` and the `geo:0,0?q=53.4,14.5(Label)` form Android's share sheet emits. */
const parseGeoUri = (text: string): GeoQuery | null => {
	const uri = /^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/i.exec(text)
	if (!uri || LINE_BREAK.test(text)) {
		return null
	}
	// A q= override wins over a 0,0 placeholder.
	const q = /[?&]q=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/i.exec(text)
	const label = decodeLabel(trailingParenthesis(text) ?? (/[?&]q=[^(]*\(([^)]+)\)/.exec(text))?.[1])
	if (q) {
		return at(Number(q[1]), Number(q[2]), label)
	}
	return at(Number(uri[1]), Number(uri[2]), label)
}

const decodeLabel = (raw: string | undefined): string => {
	if (!raw) {
		return DEFAULT_LABEL
	}
	try {
		return decodeURIComponent(raw.replaceAll('+', ' ')).trim() || DEFAULT_LABEL
	}
	catch {
		return raw.trim() || DEFAULT_LABEL
	}
}

/**
 * Google Maps links, in their several shapes: the map-centre `@lat,lon`, a
 * `q=`/`query=`/`daddr=` parameter, and the `!3dlat!4dlon` place-page form.
 */
const parseGoogle = (text: string): GeoQuery | null => {
	if (!/google\.[^/]+\/maps|maps\.google\.|maps\.app\.goo\.gl|goo\.gl\/maps/i.test(text)) {
		return null
	}
	const param = /[?&](?:q|query|daddr|destination)=(-?\d+\.\d+),(-?\d+\.\d+)/i.exec(text)
	if (param) {
		return at(Number(param[1]), Number(param[2]), placeFromGoogle(text))
	}
	// The place's own coordinates before the map centre: `@` is the viewport,
	// `!3d!4d` is where the pin actually is.
	const place = /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(text)
	if (place) {
		return at(Number(place[1]), Number(place[2]), placeFromGoogle(text))
	}
	const centre = /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(text)
	if (centre) {
		return at(Number(centre[1]), Number(centre[2]), placeFromGoogle(text))
	}
	return null
}

const placeFromGoogle = (text: string): string => {
	const named = /\/maps\/place\/([^/@]+)/.exec(text)
	return named ? decodeLabel(named[1]) : DEFAULT_LABEL
}

/** OpenStreetMap: `?mlat=&mlon=` and the `#map=z/lat/lon` fragment. */
const parseOsm = (text: string): GeoQuery | null => {
	if (!/openstreetmap\.org|osm\.org/i.test(text)) {
		return null
	}
	const marker = /[?&]mlat=(-?\d+\.\d+)&mlon=(-?\d+\.\d+)/i.exec(text)
	if (marker) {
		return at(Number(marker[1]), Number(marker[2]))
	}
	const fragment = /#map=\d+\/(-?\d+\.\d+)\/(-?\d+\.\d+)/.exec(text)
	if (fragment) {
		return at(Number(fragment[1]), Number(fragment[2]))
	}
	return null
}

/** Organic Maps / Murena / Magic Earth and similar, via a shared `ll=`/`ccp=` param. */
const parseLl = (text: string): GeoQuery | null => {
	// Host-gated like the others: without this, any pasted URL carrying an
	// `ll=`/`ccp=` decimal pair (not just a map link) would be read as a place.
	if (!/omaps\.app|organicmaps|magicearth\.com|murena|maps\.me/i.test(text)) {
		return null
	}
	const match = /[?&#](?:ll|ccp)=(-?\d+\.\d+)(?:,|%2C)+(-?\d+\.\d+)/i.exec(text)
	return match ? at(Number(match[1]), Number(match[2])) : null
}

/**
 * Turn pasted text into a point, or null when it is an ordinary station query.
 *
 * The order matters only in that the specific link shapes are tried before the
 * bare-pair fallback, so a URL that happens to contain a decimal pair is read as
 * the link it is.
 */
export const parseGeoQuery = (text: string): GeoQuery | null => {
	const trimmed = text.trim()
	if (trimmed.length === 0) {
		return null
	}
	return parseGeoUri(trimmed)
		?? parseGoogle(trimmed)
		?? parseOsm(trimmed)
		?? parseLl(trimmed)
		?? parseBare(trimmed)
}
