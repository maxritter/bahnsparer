// Wagenreihung: which carriage stops where on the platform.
//
// ⛔ This is a THIRD DB host, and that is deliberate rather than sloppy. The
// Vendo backend does carry a `zuglaeufe/halte/by-abfahrt/wagenreihung`
// (media type `application/x.db.vendo.mob.wagenreihung.v4+json`), but its
// request body could not be resolved without guessing - probed 2026-08-17, it
// answers `400 {"domain":"MOB","code":"VALIDIERUNG"}` to every shape tried.
// `www.bahn.de`'s vehicle-sequence takes plain query parameters, was verified
// end to end against ICE 604 out of Berlin Hbf the same day, and returns more
// (the planned platform beside the actual one). `www.bahn.de` is therefore in
// `vite.config.db-relay.ts`'s relay allowlist alongside the other two.
//
// Everything in `bahnsparer-db-api.md` still applies: no CORS on any DB host,
// so this only works on the native stack (or through the dev relay), and the
// query is spent ONCE per departure, at the moment a traveller is standing on
// a platform - never in a scan loop.
//
// ⛔ The parameters are not interchangeable. `date` is the LOCAL travel day and
// `time` is the departure instant in UTC with milliseconds; sending a datetime
// in `date` answers 422, and deriving the day from UTC asks about yesterday's
// train for anything leaving before 02:00 Berlin time.

import type { Transport } from './types.js'

const BASE = 'https://www.bahn.de/web/api/reisebegleitung/wagenreihung/vehicle-sequence'

/** DB Fernverkehr's operator id, which is what the endpoint expects here. */
const ADMINISTRATION_ID = '80'

export interface SequenceRequest {
	/** DB's product category, e.g. `ICE`. */
	category: string
	/** The train number, as the board reports it. */
	number: string
	/** EVA number of the station the traveller boards at. */
	evaNumber: string
	/**
	 * Alternate station EVA numbers tried in order on 404 (e.g. a multi-level
	 * station's parent vs deep-level EVA like Berlin Hbf 8011160 / 8098160).
	 */
	fallbackEvaNumbers?: readonly string[]
	/** Scheduled departure from that station, ISO with its own offset. */
	departure: string
}

/** The amenities worth putting on a carriage strip, in our own words. */
export type WagonAmenity =
	| 'bike' | 'quiet' | 'family' | 'wheelchair' | 'wheelchairToilet'
	| 'comfort' | 'infant' | 'info'

/** DB's amenity codes, mapped only where we render something. */
const AMENITIES: Record<string, WagonAmenity> = {
	BIKE_SPACE: 'bike',
	ZONE_QUIET: 'quiet',
	ZONE_FAMILY: 'family',
	WHEELCHAIR_SPACE: 'wheelchair',
	TOILET_WHEELCHAIR: 'wheelchairToilet',
	SEATS_BAHN_COMFORT: 'comfort',
	CABIN_INFANT: 'infant',
	INFO: 'info',
}

export type WagonKind = 'controlcar' | 'dining' | 'locomotive' | 'carriage'

/**
 * DB's vehicle categories, mapped to the four shapes worth drawing.
 *
 * Matched on a PREFIX because the category folds the class into the same
 * string (`CONTROLCAR_ECONOMY_CLASS`, `CONTROLCAR_FIRST_CLASS`), and the class
 * is already read separately from `hasFirstClass`. An unmeasured category
 * falls back to a plain carriage rather than to a guess.
 */
const KINDS: Array<[string, WagonKind]> = [
	['CONTROLCAR', 'controlcar'],
	['DININGCAR', 'dining'],
	['HALFDININGCAR', 'dining'],
	['LOCOMOTIVE', 'locomotive'],
	['POWERCAR', 'locomotive'],
]

export interface Wagon {
	/** The number printed on the carriage, or null where it carries none. */
	number: number | null
	/** Platform sector letter, e.g. "C", or null when the platform has none. */
	sector: string | null
	/** Metres along the platform, so a strip can be drawn in proportion. */
	start: number
	end: number
	firstClass: boolean
	economyClass: boolean
	kind: WagonKind
	amenities: WagonAmenity[]
	/** Exact available bicycle spaces on this carriage, when DB states a positive count. */
	bikeSlots?: number
	/** Not boardable - DB reports the vehicle closed. */
	closed: boolean
}

export interface CoachSequence {
	/** The platform the train will actually use, when stated. */
	platform: string | null
	/** What the timetable said, when it differs from `platform`. */
	plannedPlatform: string | null
	platformChanged: boolean
	/** True when DB reports `sequenceStatus: 'DIFFERS_FROM_SCHEDULE'`. */
	differsFromSchedule?: boolean
	/** Known train series derived from DB group unit codes (e.g. `ICE 4`, `ICE T`), or null. */
	trainSeries?: string | null
	/** Carriages in platform order, first sector first. */
	wagons: Wagon[]
}

/**
 * The query for one departure.
 *
 * Exported so the parameter construction - the part that answers 422 when it
 * is wrong - is testable without a transport.
 */
export const vehicleSequenceUrl = (request: SequenceRequest): string => {
	const at = new Date(request.departure)
	const params = new URLSearchParams({
		administrationId: ADMINISTRATION_ID,
		category: request.category,
		// The LOCAL travel day, taken off the ISO string rather than off `at`,
		// which would be this machine's zone and not the train's.
		date: request.departure.slice(0, 10),
		evaNumber: request.evaNumber,
		number: request.number,
		time: `${at.toISOString().slice(0, 19)}.000Z`,
	})
	return `${BASE}?${params.toString()}`
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
	(typeof value === 'object' && value !== null ? value as Record<string, unknown> : null)

const kindOf = (category: string): WagonKind => {
	for (const [prefix, kind] of KINDS) {
		if (category.startsWith(prefix)) {
			return kind
		}
	}
	return 'carriage'
}

const numberOr = <T>(value: unknown, fallback: T): number | T =>
	(typeof value === 'number' ? value : fallback)

const stringOrNull = (value: unknown): string | null =>
	(typeof value === 'string' ? value : null)

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/**
 * Zone and facility markers DB attaches only to coaches that physically have
 * them, often with `status: 'UNDEFINED'` and `amount: 0` (measured live on
 * ICE 210 / ICE 228, 2026-12-30). `AIR_CONDITION` is intentionally absent: DB
 * attaches it with `status: 'UNDEFINED'` to every coach.
 */
const UNDEFINED_PRESENT_AMENITIES = new Set([
	'ZONE_QUIET',
	'ZONE_FAMILY',
	'CABIN_INFANT',
	'SEATS_BAHN_COMFORT',
	'TOILET_WHEELCHAIR',
	'INFO',
])

const parseAmenity = (entry: unknown): WagonAmenity | undefined => {
	const amenity = asRecord(entry)
	if (typeof amenity?.type !== 'string') {
		return undefined
	}
	const mapped = AMENITIES[amenity.type]
	if (!mapped) {
		return undefined
	}
	if (amenity.status === 'AVAILABLE') {
		return mapped
	}
	if (amenity.status === 'UNDEFINED' && UNDEFINED_PRESENT_AMENITIES.has(amenity.type)) {
		return mapped
	}
	return undefined
}

const parseAmenities = (raw: unknown): WagonAmenity[] => {
	const amenities: WagonAmenity[] = []
	for (const entry of asArray(raw)) {
		const mapped = parseAmenity(entry)
		if (mapped && !amenities.includes(mapped)) {
			amenities.push(mapped)
		}
	}
	return amenities
}

const parseBikeSlots = (raw: unknown): number | undefined => {
	let slots = 0
	for (const entry of asArray(raw)) {
		const amenity = asRecord(entry)
		if (
			amenity?.type === 'BIKE_SPACE' &&
			amenity.status === 'AVAILABLE' &&
			typeof amenity.amount === 'number' &&
			amenity.amount > 0
		) {
			slots += amenity.amount
		}
	}
	return slots > 0 ? slots : undefined
}

/** Verified DB ICE Triebzugnummer prefixes mapped to their train series. */
const ICE_SERIES_BY_PREFIX: ReadonlyArray<readonly [RegExp, string]> = [
	[/^ICE01\d{2}$/, 'ICE 1'],
	[/^ICE02\d{2}$/, 'ICE 2'],
	[/^ICE(?:03|46)\d{2}$/, 'ICE 3'],
	[/^ICE(?:47|80)\d{2}$/, 'ICE 3neo'],
	[/^ICE(?:11|15)\d{2}$/, 'ICE T'],
	[/^ICE9[024]\d{2}$/, 'ICE 4'],
]

const trainSeriesOf = (groups: unknown[]): string | null => {
	const series: string[] = []
	for (const group of groups) {
		const name = stringOrNull(asRecord(group)?.name)?.trim() ?? ''
		const matched = ICE_SERIES_BY_PREFIX.find(([pattern]) => pattern.test(name))?.[1]
		if (matched && !series.includes(matched)) {
			series.push(matched)
		}
	}
	return series.length > 0 ? series.join(' / ') : null
}

const parseWagon = (raw: unknown): Wagon | null => {
	const vehicle = asRecord(raw)
	const type = asRecord(vehicle?.type)
	if (!vehicle || !type) {
		return null
	}
	const position = asRecord(vehicle.platformPosition)
	const bikeSlots = parseBikeSlots(vehicle.amenities)

	return {
		number: numberOr(vehicle.wagonIdentificationNumber, null),
		sector: stringOrNull(position?.sector),
		start: numberOr(position?.start, 0),
		end: numberOr(position?.end, 0),
		firstClass: type.hasFirstClass === true,
		economyClass: type.hasEconomyClass === true,
		kind: kindOf(typeof type.category === 'string' ? type.category : ''),
		amenities: parseAmenities(vehicle.amenities),
		...(bikeSlots !== undefined ? { bikeSlots } : {}),
		closed: vehicle.status === 'CLOSED',
	}
}

const parseJsonRecord = (text: string): Record<string, unknown> | null => {
	try {
		return asRecord(JSON.parse(text))
	} catch {
		return null
	}
}

const parseWagons = (groups: unknown[]): Wagon[] => groups
	.flatMap(group => asArray(asRecord(group)?.vehicles))
	.map(parseWagon)
	.filter((wagon): wagon is Wagon => wagon !== null)
	// `groups` is one entry per coupled unit, and nothing states that DB
	// orders the groups along the platform - only that the vehicles inside
	// one are ordered (measured: sectors G, F, D, B against ascending
	// metres). Sorting on the metres is what makes `wagons` actually be
	// the platform order the type promises, so the sector row underneath
	// cannot end up telling the traveller the wrong end of the platform.
	.sort((left, right) => left.start - right.start)

const coachSequenceOf = (body: Record<string, unknown>, groups: unknown[], wagons: Wagon[]): CoachSequence => {
	const platform = stringOrNull(body.departurePlatform)
	const planned = stringOrNull(body.departurePlatformSchedule)
	const trainSeries = trainSeriesOf(groups)
	return {
		platform,
		plannedPlatform: planned,
		platformChanged: platform !== null && planned !== null && platform !== planned,
		...(body.sequenceStatus === 'DIFFERS_FROM_SCHEDULE' ? { differsFromSchedule: true } : {}),
		...(trainSeries ? { trainSeries } : {}),
		wagons,
	}
}

/**
 * The answer for one response body, and whether it is a stable fact worth
 * caching. Unreadable bodies are not cached; an empty carriage list is.
 */
const readSequence = (text: string): { value: CoachSequence | null, cacheable: boolean } => {
	const body = parseJsonRecord(text)
	if (!body || !Array.isArray(body.groups)) {
		return { value: null, cacheable: false }
	}
	const wagons = parseWagons(body.groups)
	return {
		value: wagons.length === 0 ? null : coachSequenceOf(body, body.groups, wagons),
		cacheable: true,
	}
}

export interface WagenreihungApi {
	/** The carriage order for one departure, or null when DB has none. */
	sequence: (request: SequenceRequest) => Promise<CoachSequence | null>
}

/**
 * A carriage-order client.
 *
 * Answers are cached per departure for the life of the instance: the journey
 * companion re-renders on a 30 s poll, and the carriage order of a train that
 * is already at the platform does not change on that timescale. The cache
 * holds successes AND the "DB has none" answer, because a 404 for a regional
 * train is a stable fact rather than a transient one - but it deliberately
 * does not cache a transport failure, which should be retried.
 */
export const createWagenreihungApi = ({ transport }: { transport: Transport }): WagenreihungApi => {
	const cache = new Map<string, CoachSequence | null>()

	const sequenceForEva = async (request: SequenceRequest): Promise<{ value: CoachSequence | null, notFound: boolean }> => {
		const url = vehicleSequenceUrl(request)
		const hit = cache.get(url)
		if (hit !== undefined) {
			return { value: hit, notFound: hit === null }
		}

		const response = await transport({
			url,
			method: 'GET',
			headers: { Accept: 'application/json', 'Accept-Language': 'de' },
			body: null,
		})
		// 404 is the ordinary answer for a train with no carriage order; anything
		// else non-200 is treated the same way, because the companion has a
		// journey to render either way.
		if (response.status !== 200) {
			if (response.status === 404) {
				cache.set(url, null)
				return { value: null, notFound: true }
			}
			return { value: null, notFound: false }
		}

		const { value, cacheable } = readSequence(response.body)
		if (cacheable) {
			cache.set(url, value)
		}
		return { value, notFound: false }
	}

	const sequence = async (request: SequenceRequest): Promise<CoachSequence | null> => {
		const candidates = [
			request.evaNumber,
			...(request.fallbackEvaNumbers ?? []).filter(eva => eva && eva !== request.evaNumber),
		]
		for (const evaNumber of candidates) {
			const result = await sequenceForEva({ ...request, evaNumber })
			if (result.value !== null || !result.notFound) {
				return result.value
			}
		}
		return null
	}

	return { sequence }
}
