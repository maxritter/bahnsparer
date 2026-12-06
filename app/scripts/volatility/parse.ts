// Pure decoding of an angebote/tagesbestpreis response, kept apart from the
// transport so it can be unit-tested against a real captured fixture with no
// network. Three facts this encodes, all learned the hard way:
//
//   - The endpoint answers a POST with 201 Created, not 200, but with a valid
//     body. Success is any 2xx. The app's own db-api.ts accepts 200 and 201 for
//     exactly this reason; an earlier collector required 200 and silently threw
//     away every price it ever fetched.
//   - The bucket start is the interval's `ab` field, not nested under
//     `abschnitte`.
//   - The cheapest fare of a day is almost always the 00:00 bucket, a pre-dawn
//     or night departure. Reporting it as "the price" describes a journey nobody
//     books - measured, Muenchen -> Hamburg read 17,99 EUR that way against
//     99,99 EUR for the mid-day direct ICE. Hence every read takes a window.

import type { Bucket, Decoded } from './types.ts'

/** True for any 2xx HTTP status. */
export const is2xx = (status: string | number): boolean => /^2\d\d$/.test(String(status))

/** The hour a bucket starts, as a two-character string, or null. */
export const bucketHour = (ab: string | null): string | null =>
	typeof ab === 'string' && ab.length >= 13 ? ab.slice(11, 13) : null

interface RawJourney {
	verbindungsDauerInSeconds?: unknown
	umstiegsAnzahl?: unknown
}
interface RawInterval {
	ab?: unknown
	preis?: { betrag?: unknown }
	teilpreis?: unknown
	verbindungen?: { verbindung?: RawJourney }[]
}

const isNumber = (n: unknown): n is number => typeof n === 'number'

const minOrNull = (values: unknown[]): number | null => {
	const numbers = values.filter(isNumber)
	return numbers.length ? Math.min(...numbers) : null
}

const intervalJourneys = (i: RawInterval | undefined): RawJourney[] =>
	(Array.isArray(i?.verbindungen) ? i.verbindungen : [])
		.map(v => v?.verbindung).filter((j): j is RawJourney => Boolean(j))

const decodeBucket = (i: RawInterval | undefined): Bucket => {
	const journeys = intervalJourneys(i)
	const betrag = i?.preis?.betrag
	return {
		ab: typeof i?.ab === 'string' ? i.ab : null,
		p: isNumber(betrag) ? betrag : null,
		teil: i?.teilpreis === true,
		dur: minOrNull(journeys.map(j => j.verbindungsDauerInSeconds)),
		ch: minOrNull(journeys.map(j => j.umstiegsAnzahl)),
	}
}

const parseJson = (bodyText: string): { ok: true; data: unknown } | { ok: false } => {
	try {
		return { ok: true, data: JSON.parse(bodyText) }
	} catch {
		return { ok: false }
	}
}

/**
 * Decode a response body.
 *
 *   buckets: one entry per departure bucket, carrying the fare plus the shortest
 *            journey time and fewest changes among the connections DB attached.
 *            Those come free with the response and are what let a price be
 *            reported with the journey behind it. null when the body was not
 *            JSON at all (a block page, a truncated transfer), so a caller can
 *            tell "empty day" (`[]`) from "no answer".
 *   min:     cheapest non-teilpreis fare across the whole day, or null. A
 *            teilpreis covers only part of the route, so counting it would
 *            invent a cheaper price.
 *
 * Never throws.
 */
export const decode = (bodyText: string): Decoded => {
	const parsed = parseJson(bodyText)
	if (!parsed.ok) {
		return { min: null, buckets: null }
	}
	const raw = (parsed.data as { intervalle?: unknown })?.intervalle
	const list: RawInterval[] = Array.isArray(raw) ? raw as RawInterval[] : []
	const buckets: Bucket[] = list.map(decodeBucket)
	return { min: cheapest(buckets), buckets }
}

/** Buckets that are sellable for the whole route and inside the window. */
const eligible = (buckets: Bucket[] | null, hours: string[] | null): Bucket[] => {
	if (!Array.isArray(buckets)) {
		return []
	}
	return buckets.filter(b =>
		!b.teil && typeof b.p === 'number' &&
		(hours === null || hours.includes(bucketHour(b.ab) ?? '')))
}

/**
 * Cheapest full fare within a departure window, or null.
 * `hours` is the bucket start hours the window allows; null means the whole day.
 */
export const cheapest = (buckets: Bucket[] | null, hours: string[] | null = null): number | null => {
	const pool = eligible(buckets, hours)
	return pool.length ? Math.min(...pool.map(b => b.p as number)) : null
}

/**
 * The bucket behind the cheapest fare in a window, or null. Reported alongside
 * the price so a figure always has a real train under it - "99,99 EUR, 6,6 h,
 * ohne Umstieg" rather than a bare number.
 */
export const cheapestBucket = (buckets: Bucket[] | null, hours: string[] | null = null): Bucket | null => {
	const pool = eligible(buckets, hours)
	if (!pool.length) {
		return null
	}
	return pool.reduce((best, b) => ((b.p as number) < (best.p as number) ? b : best), pool[0])
}
