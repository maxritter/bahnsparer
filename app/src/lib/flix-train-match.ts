import { berlinOffsetMs } from './calendar-dates.js'
import { isFlixLeg } from './flix-db-fares.js'
import { operatorTripEndpointMatch, type OperatorTrip } from './operators.js'
import type { Leg } from './types.js'

export const FLIX_ID = 'flix'

const FLIX_BRAND = /^flix\s*train(?:\s+gmbh)?$/i
const FLIX_LINE = /^FLX\s*(\d+)(?:\s|$)/i

export const isFlixTrainBrand = (brand: string): boolean => FLIX_BRAND.test(brand.trim())

export const isFlixTrainLeg = (leg: Leg): boolean =>
	!['WALK', 'BUS', 'FERNBUS', 'ERSATZVERKEHR'].includes(leg.product) &&
	isFlixLeg(leg) && (!leg.operator || isFlixTrainBrand(leg.operator))

const OFFSETLESS_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/
const HOUR_MS = 60 * 60 * 1000

/** Unzoned DB times are in Berlin. A repeated or skipped DST hour cannot identify a train. */
export const flixMatchInstant = (value: string): number => {
	if (!OFFSETLESS_ISO.test(value)) {
		return /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? Date.parse(value) : Number.NaN
	}
	const wall = Date.parse(`${value}Z`)
	const matches = [HOUR_MS, 2 * HOUR_MS].filter(offset => berlinOffsetMs(new Date(wall - offset)) === offset)
	return matches.length === 1 ? wall - (matches[0] ?? Number.NaN) : Number.NaN
}

const sameInstant = (left: string, right: string): boolean => flixMatchInstant(left) === flixMatchInstant(right)

/** Match the actual named stops, not the city that was sent to Flix's search. */
export const directFlixTripMatchesLeg = (leg: Leg, trip: OperatorTrip): boolean => {
	if (!isFlixTrainLeg(leg) || leg.cancelled || !leg.fromExtId || !leg.toExtId || trip.providerId !== FLIX_ID ||
		trip.changes !== 0 || !trip.flixTrain || !isFlixTrainBrand(trip.operator) ||
		!Number.isFinite(trip.price) || trip.price < 0 ||
		!sameInstant(leg.departure, trip.departure) || !sameInstant(leg.arrival, trip.arrival)) {
		return false
	}
	const number = leg.number ?? FLIX_LINE.exec(leg.line)?.[1]
	const endpointMatch = operatorTripEndpointMatch(trip,
		{ id: leg.fromExtId, extId: leg.fromExtId, name: leg.from },
		{ id: leg.toExtId, extId: leg.toExtId, name: leg.to })
	// Flix's measured response has an opaque ride ID, not the displayed train
	// number. Match its actual stations and scheduled times only if unique.
	return endpointMatch.comparable && !!number &&
		(trip.flixTrain.trainNumber === null || trip.flixTrain.trainNumber === number)
}

export const uniqueDirectFlixTrip = (leg: Leg, trips: readonly OperatorTrip[]): OperatorTrip | null => {
	const matches = trips.filter(trip => directFlixTripMatchesLeg(leg, trip))
	return matches.length === 1 ? matches[0] ?? null : null
}
