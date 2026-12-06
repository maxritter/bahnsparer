import type { SellerItinerary } from './seller-match.js'
import type { CdRawCandidate, CdSellerRoute } from './seller-cd-types.js'
import { cdStationIdentity } from './seller-cd-stations.js'
import { integer, nonEmptyString, objectValue, positiveInteger, validInstant } from './seller-cd-values.js'

const ISO_OFFSET = /(Z|([+-])(\d{2}):(\d{2}))$/
const CD_DATE = /^\/Date\((-?\d+)(?:([+-])(\d{2})(\d{2}))?\)\/$/

type ItineraryLeg = SellerItinerary['legs'][number]

export type CdCandidate = Omit<CdRawCandidate, 'sessionId' | 'handle' | 'priceFlags' | 'priceHellers' | 'rawPrice'>

export interface CdParsedConnection {
	status: 'valid' | 'unsupported' | 'invalid'
	candidate?: CdCandidate
}

type ParsedLeg =
	| { status: 'valid', leg: ItineraryLeg }
	| { status: 'unsupported' | 'invalid' }

const signedMinutes = (sign?: string, hours?: string, minutes?: string): number | null => {
	if (!sign || !hours || !minutes) {
		return null
	}
	const value = Number(hours) * 60 + Number(minutes)
	return sign === '+' ? value : -value
}

const offsetMinutes = (reference: string, match: RegExpExecArray): number | null => {
	const explicit = signedMinutes(match[2], match[3], match[4])
	if (explicit !== null) {
		return explicit
	}
	const referenceOffset = ISO_OFFSET.exec(reference)
	if (!referenceOffset) {
		return null
	}
	return referenceOffset[1] === 'Z'
		? 0
		: signedMinutes(referenceOffset[2], referenceOffset[3], referenceOffset[4])
}

const isoFromMilliseconds = (milliseconds: number): string | null => {
	if (!Number.isSafeInteger(milliseconds)) {
		return null
	}
	const date = new Date(milliseconds)
	return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

const cdInstant = (raw: unknown, reference: string | null): string | null => {
	const value = nonEmptyString(raw)
	const match = value === null ? null : CD_DATE.exec(value)
	if (!validInstant(reference) || !match?.[1]) {
		return null
	}
	const offset = offsetMinutes(reference, match)
	return offset === null ? null : isoFromMilliseconds(Number(match[1]) - offset * 60_000)
}

const isRailTransport = (rawLeg: Record<string, unknown>): boolean => {
	const transportDetail = objectValue(rawLeg.oTransportDetail)
	return integer(transportDetail?.iTrCat) === 1 && integer(transportDetail?.iType) === 1
}

interface LegPosition {
	first: boolean
	final: boolean
}

const legStations = (route: CdSellerRoute, rawLeg: Record<string, unknown>, position: LegPosition) => {
	// CD's own search asked about these two ends, so its answer is for them
	// even when it boards at a station of its own - Berlin Hbf comes back as
	// Berlin Hbf (tief). Every stop in between still has to be named.
	const trusted = route.trustReturnedStations === true
	const origin = trusted && position.first
		? route.origin
		: cdStationIdentity(route, rawLeg.iStationKey1, rawLeg.sStationName1)
	const destination = trusted && position.final
		? route.destination
		: cdStationIdentity(route, rawLeg.iStationKey2, rawLeg.sStationName2)
	return { origin, destination }
}

const legSchedule = (rawLeg: Record<string, unknown>, requestedLeg: ItineraryLeg) => {
	const departure = cdInstant(rawLeg.dtDateTime1, requestedLeg.departure)
	const arrival = cdInstant(rawLeg.dtDateTime2, requestedLeg.arrival)
	const trainCategory = nonEmptyString(rawLeg.sType)
	const trainNumber = nonEmptyString(rawLeg.sNum1)
	if (!departure || !arrival || !trainCategory || !trainNumber) {
		return null
	}
	return { departure, arrival, trainCategory, trainNumber }
}

const parseLeg = (
	rawLegValue: unknown,
	requestedLeg: ItineraryLeg | undefined,
	route: CdSellerRoute,
	position: LegPosition,
): ParsedLeg => {
	const rawLeg = objectValue(rawLegValue)
	if (!rawLeg || !requestedLeg) {
		return { status: 'invalid' }
	}
	const { origin, destination } = legStations(route, rawLeg, position)
	if (!isRailTransport(rawLeg) || !origin || !destination) {
		return { status: 'unsupported' }
	}
	const schedule = legSchedule(rawLeg, requestedLeg)
	if (!schedule) {
		return { status: 'invalid' }
	}
	return {
		status: 'valid',
		leg: { mode: 'rail', origin: origin.identity, destination: destination.identity, ...schedule },
	}
}

const nonEmptyArray = (value: unknown): value is unknown[] => Array.isArray(value) && value.length > 0

/** Read one CD connection, failing closed on anything not exactly the requested rail itinerary. */
export const cdParseConnection = (
	rawValue: unknown,
	route: CdSellerRoute,
	requestedItinerary: SellerItinerary,
): CdParsedConnection => {
	const raw = objectValue(rawValue)
	const connectionId = positiveInteger(raw?.iID)
	if (!raw || connectionId === null || !nonEmptyArray(raw.aoTrains)) {
		return { status: 'invalid' }
	}
	const trains = raw.aoTrains
	if (trains.length !== requestedItinerary.legs.length) {
		return { status: 'unsupported' }
	}
	const legs: ItineraryLeg[] = []
	for (const [index, rawLegValue] of trains.entries()) {
		const position = { first: index === 0, final: index === trains.length - 1 }
		const parsed = parseLeg(rawLegValue, requestedItinerary.legs[index], route, position)
		if (parsed.status !== 'valid') {
			return { status: parsed.status }
		}
		legs.push(parsed.leg)
	}
	return {
		status: 'valid',
		candidate: {
			connectionId,
			connectionFlags: integer(raw.iFlags),
			itinerary: { legs },
			rawConnection: raw,
		},
	}
}
