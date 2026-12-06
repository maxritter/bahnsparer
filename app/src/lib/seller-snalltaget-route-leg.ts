import type { SellerQuoteRequest } from './seller-quotes.js'
import type { PreparedRequest } from './seller-snalltaget-request.js'
import {
	LOCAL_DATE_TIME, SNALLTAGET_NAME, UIC, objectValue, sameMinute, stringValue, trainMatches, type JsonObject,
} from './seller-snalltaget-values.js'

/** Exact public service pairs measured for Hamburg - Stockholm on 2026-09-10. */
export const SNALLTAGET_RAIL_SERVICES: Readonly<Record<string, string>> = {
	STNIGHT: 'SLEEPER_RAIL_SERVICE',
	STTRAIN: 'LONG_DISTANCE_TRAINS',
}

/** The single leg of an offered route, before its bundles are checked. */
export interface RouteLeg {
	routeId: string
	legId: string
	trainNumber: string
	departureTime: string
	arrivalTime: string
	originUic: string
	destinationUic: string
}

type RequestedLeg = SellerQuoteRequest['itinerary']['legs'][number]

export interface RouteLegParts {
	leg: JsonObject
	departureStation: JsonObject | null
	arrivalStation: JsonObject | null
	serviceType: JsonObject | null
}

export const routeLegParts = (value: unknown): RouteLegParts | null => {
	const leg = objectValue(value)
	if (!leg) {
		return null
	}
	return {
		leg,
		departureStation: objectValue(leg.departureStation),
		arrivalStation: objectValue(leg.arrivalStation),
		serviceType: objectValue(leg.serviceType),
	}
}

const legTimes = ({ departureStation, arrivalStation }: RouteLegParts): Pick<RouteLeg, 'departureTime' | 'arrivalTime'> | null => {
	const departureTime = departureStation && stringValue(departureStation.departureTimestamp)
	const arrivalTime = arrivalStation && stringValue(arrivalStation.arrivalTimestamp)
	if (!departureTime || !arrivalTime) {
		return null
	}
	return LOCAL_DATE_TIME.test(departureTime) && LOCAL_DATE_TIME.test(arrivalTime)
		? { departureTime, arrivalTime }
		: null
}

const legStations = ({ departureStation, arrivalStation }: RouteLegParts): Pick<RouteLeg, 'originUic' | 'destinationUic'> | null => {
	const originUic = departureStation && stringValue(departureStation.uicStationCode)
	const destinationUic = arrivalStation && stringValue(arrivalStation.uicStationCode)
	if (!originUic || !destinationUic) {
		return null
	}
	return UIC.test(originUic) && UIC.test(destinationUic) ? { originUic, destinationUic } : null
}

const isSnalltagetRailService = (serviceType: JsonObject | null): boolean => {
	const code = serviceType?.code
	if (!serviceType || typeof code !== 'string' || !stringValue(code)) {
		return false
	}
	return SNALLTAGET_RAIL_SERVICES[code] === stringValue(serviceType.modality) &&
		stringValue(serviceType.name) === SNALLTAGET_NAME
}

/** The single leg of a route, or null when the provider response is malformed. */
export const routeLeg = (route: JsonObject, parts: RouteLegParts | null): RouteLeg | null => {
	const routeId = stringValue(route.id)
	const legId = parts && stringValue(parts.leg.id)
	const trainNumber = parts && stringValue(parts.leg.serviceName)
	if (!parts || !routeId || !legId || !trainNumber) {
		return null
	}
	const times = legTimes(parts)
	const stations = legStations(parts)
	if (!times || !stations || !isSnalltagetRailService(parts.serviceType)) {
		return null
	}
	return { routeId, legId, trainNumber, ...times, ...stations }
}

const legStationsMatch = (leg: RouteLeg, prepared: PreparedRequest): boolean =>
	leg.originUic === prepared.origin.uicCode && leg.destinationUic === prepared.destination.uicCode

const legTimesMatch = (leg: RouteLeg, requestedLeg: RequestedLeg): boolean =>
	sameMinute(leg.departureTime, requestedLeg.departure) && sameMinute(leg.arrivalTime, requestedLeg.arrival)

export const legMatchesRequest = (leg: RouteLeg, prepared: PreparedRequest, requestedLeg: RequestedLeg): boolean =>
	legStationsMatch(leg, prepared) && legTimesMatch(leg, requestedLeg) &&
	trainMatches(leg.trainNumber, requestedLeg.trainNumber)
