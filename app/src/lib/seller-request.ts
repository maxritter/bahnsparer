import type { SellerQuoteRequest, SellerTravelClass } from './seller-quotes.js'
import type { SellerItineraryLeg, SellerStationIdentity } from './seller-match.js'
import { berlinOffsetMs } from './calendar.js'
import type { Connection, FareOptions, Leg, Station } from './types.js'

/** Explicit provider aliases for one DB/EVA station; uncertain names add nothing. */
export type SellerStationAliases = (extId: string, name: string) => readonly string[]

const cleanId = (value: string): string => value.replace(/@p=.*$/, '').trim()

const EXPLICIT_INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
const LOCAL_INSTANT =
	/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?$/

const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/

/** Year, month, day, hour, minute and second captured from a wall-clock match. */
const wallClockFields = (match: RegExpExecArray): number[] => [
	Number(match[1]), Number(match[2]), Number(match[3]),
	Number(match[4]), Number(match[5]), Number(match[6] ?? '0'),
]

const validWallClock = (value: string): boolean => {
	const match = WALL_CLOCK.exec(value)
	if (!match) {
		return false
	}
	const fields = wallClockFields(match)
	const [year, month, day, hour, minute, second] = fields
	const parsed = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
	const roundTrip = [
		parsed.getUTCFullYear(), parsed.getUTCMonth() + 1, parsed.getUTCDate(),
		parsed.getUTCHours(), parsed.getUTCMinutes(), parsed.getUTCSeconds(),
	]
	return roundTrip.every((field, index) => field === fields[index])
}

/** DB web timestamps are Berlin wall time without an offset; make that contract explicit. */
export const sellerExplicitInstant = (value: string): string | null => {
	if (EXPLICIT_INSTANT.test(value)) {
		return validWallClock(value) && Number.isFinite(Date.parse(value)) ? value : null
	}
	const match = LOCAL_INSTANT.exec(value)
	if (!match || !validWallClock(value)) {
		return null
	}
	const milliseconds = Date.UTC(
		Number(match[1]), Number(match[2]) - 1, Number(match[3]),
		Number(match[4]), Number(match[5]), Number(match[6] ?? '0'),
	)
	if (!Number.isFinite(milliseconds)) {
		return null
	}
	const parsed = new Date(milliseconds)
	const offsetMinutes = berlinOffsetMs(parsed) / 60_000
	if (!Number.isInteger(offsetMinutes)) {
		return null
	}
	const sign = offsetMinutes >= 0 ? '+' : '-'
	const absolute = Math.abs(offsetMinutes)
	return `${value}${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}:` +
		String(absolute % 60).padStart(2, '0')
}

const stationIdentity = (
	extId: string | null,
	name: string,
	uic: string | null,
	aliases: SellerStationAliases,
): SellerStationIdentity | null => {
	if (!extId) {
		return null
	}
	const cleaned = cleanId(extId)
	if (!cleaned) {
		return null
	}
	// `uic:` is DB's own international code for the stop. The shops that resell
	// this journey key on it, so it travels with the identity rather than being
	// looked up per provider.
	const identifiers = [
		`eva:${cleaned}`,
		`db:${cleaned}`,
		...(uic ? [`uic:${uic}`] : []),
		...aliases(cleaned, name),
	]
		.map(identifier => identifier.trim())
		.filter((identifier, index, all) => identifier.length > 0 && all.indexOf(identifier) === index)
	return identifiers.length > 0 ? { identifiers, displayName: name } : null
}

const walking = (leg: Leg): boolean => leg.product === 'WALK'

const railTrainKnown = (leg: Leg): boolean =>
	Boolean(leg.category?.trim()) && Boolean(leg.number?.trim())

const WALKING_LEG: SellerItineraryLeg = {
	mode: 'walking', origin: null, destination: null, departure: null, arrival: null,
	trainCategory: null, trainNumber: null,
}

const itineraryLeg = (
	leg: Leg,
	aliases: SellerStationAliases,
): SellerItineraryLeg | null => {
	if (walking(leg)) {
		return { ...WALKING_LEG }
	}
	const origin = stationIdentity(leg.fromExtId, leg.from, leg.fromUic, aliases)
	const destination = stationIdentity(leg.toExtId, leg.to, leg.toUic, aliases)
	const departure = sellerExplicitInstant(leg.departure)
	const arrival = sellerExplicitInstant(leg.arrival)
	if (!origin || !destination || !departure || !arrival) {
		return null
	}
	if (!railTrainKnown(leg)) {
		return null
	}
	return {
		mode: 'rail',
		origin,
		destination,
		departure,
		arrival,
		trainCategory: leg.category,
		trainNumber: leg.number,
	}
}

const endpointIdentity = (
	station: Station,
	aliases: SellerStationAliases,
): SellerStationIdentity | null =>
	stationIdentity(station.extId || station.id, station.name, station.uic ?? null, aliases)

/** Every leg as a seller itinerary leg, or null when one leg cannot be reproduced exactly. */
const itineraryLegs = (
	legs: readonly Leg[],
	aliases: SellerStationAliases,
): SellerItineraryLeg[] | null => {
	const parsed: SellerItineraryLeg[] = []
	for (const leg of legs) {
		const itinerary = itineraryLeg(leg, aliases)
		if (!itinerary) {
			return null
		}
		parsed.push(itinerary)
	}
	return parsed.some(leg => leg.mode === 'rail') ? parsed : null
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

/** Build the one exact DB itinerary every seller must independently reproduce. */
export const sellerQuoteRequestForConnection = (
	connection: Connection,
	origin: Station,
	destination: Station,
	options: FareOptions,
	aliases: SellerStationAliases = () => [],
): SellerQuoteRequest | null => {
	if (connection.cancelled || connection.legs.length === 0) {
		return null
	}
	const requestOrigin = endpointIdentity(connection.endpoints?.origin ?? origin, aliases)
	const requestDestination = endpointIdentity(connection.endpoints?.destination ?? destination, aliases)
	const legs = itineraryLegs(connection.legs, aliases)
	const isoDay = connection.departure.slice(0, 10)
	if (!requestOrigin || !requestDestination || !legs || !ISO_DAY.test(isoDay)) {
		return null
	}
	const travelClass: SellerTravelClass = (connection.firstClass ?? options.firstClass) ? 'first' : 'second'
	return {
		origin: requestOrigin,
		destination: requestDestination,
		isoDay,
		travelClass,
		travellers: options.travellers,
		bikeCarriage: options.bikeCarriage,
		itinerary: { legs },
	}
}
