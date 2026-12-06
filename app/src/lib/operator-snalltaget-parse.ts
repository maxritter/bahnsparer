import { sellerExplicitInstant } from './seller-request.js'
import { SNALLTAGET_RAIL_SERVICES } from './seller-snalltaget.js'
import type { TransportResponse } from './types.js'

export const SNALLTAGET_NAME = 'Sn\u00e4llt\u00e5get'

const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/

export interface SnalltagetCandidate {
	routeId: string
	trainCategory: string
	trainNumber: string
	departure: string
	arrival: string
	originUic: string
	destinationUic: string
}

/** The two requested stations, as the shop's UIC codes. */
export interface SnalltagetEndpoints {
	from: { uicCode: string }
	to: { uicCode: string }
}

interface SnalltagetLeg {
	routeId: string
	trainCategory: string
	trainNumber: string
	departureLocal: string
	arrivalLocal: string
	originUic: string
	destinationUic: string
	salesRestrictions: unknown[]
}

type SnalltagetServiceType = Record<string, unknown> & { code: string }

export const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const parseJson = (body: string, unreadable: string): unknown => {
	try {
		return JSON.parse(body) as unknown
	} catch {
		throw new Error(unreadable)
	}
}

const validTokenLength = (token: string | null): token is string =>
	token !== null && token.length >= 20 && token.length <= 8192

const validExpiry = (expiresIn: unknown): boolean =>
	typeof expiresIn === 'number' && Number.isInteger(expiresIn) &&
	expiresIn >= 60 && expiresIn <= 3600

export const accessTokenFrom = (response: TransportResponse): string => {
	const root = objectValue(parseJson(
		response.body,
		`${SNALLTAGET_NAME} lieferte kein lesbares Zugriffstoken`,
	))
	const token = stringValue(root?.access_token)
	if (!validTokenLength(token) || !validExpiry(root?.expires_in)) {
		throw new Error(`${SNALLTAGET_NAME} lieferte ein ung\u00fcltiges Zugriffstoken`)
	}
	return token
}

const incompleteConnection = (): Error =>
	new Error(`${SNALLTAGET_NAME} lieferte eine unvollst\u00e4ndige Verbindung`)

/** A value the connection cannot be read without. */
const required = <T>(value: T | null): T => {
	if (value === null) {
		throw incompleteConnection()
	}
	return value
}

const localTimestamp = (value: unknown): string | null => {
	const text = stringValue(value)
	return text !== null && LOCAL_DATE_TIME.test(text) ? text : null
}

const isSnalltagetService = (
	serviceType: Record<string, unknown> | null,
): serviceType is SnalltagetServiceType =>
	typeof serviceType?.code === 'string' && stringValue(serviceType.code) !== null &&
	SNALLTAGET_RAIL_SERVICES[serviceType.code] === stringValue(serviceType.modality) &&
	stringValue(serviceType.name) === SNALLTAGET_NAME

const offerTravels = (body: string): unknown[] => {
	const data = parseJson(body, `${SNALLTAGET_NAME} lieferte keine lesbare Verbindungsliste`)
	const offer = objectValue(objectValue(data)?.offer)
	if (!offer || !Array.isArray(offer.travels)) {
		throw new Error(`${SNALLTAGET_NAME} lieferte keine vollst\u00e4ndige Verbindungsliste`)
	}
	return offer.travels
}

const travelRoutes = (travelValue: unknown): unknown[] => {
	const travel = objectValue(travelValue)
	if (!travel || !Array.isArray(travel.routes)) {
		throw new Error(`${SNALLTAGET_NAME} lieferte eine unvollst\u00e4ndige Verbindungsliste`)
	}
	return travel.routes
}

/** The route id and its only leg, or null for a route with changes. */
const directRoute = (routeValue: unknown): { id: unknown, leg: unknown } | null => {
	const returnedRoute = objectValue(routeValue)
	if (!returnedRoute || !Array.isArray(returnedRoute.legs) ||
		!Array.isArray(returnedRoute.bundles)) {
		throw new Error(`${SNALLTAGET_NAME} lieferte eine ung\u00fcltige Verbindung`)
	}
	if (returnedRoute.legs.length !== 1) {
		return null
	}
	return { id: returnedRoute.id, leg: returnedRoute.legs[0] }
}

const legFrom = (routeId: unknown, legValue: unknown): SnalltagetLeg => {
	const leg = required(objectValue(legValue))
	const departureStation = objectValue(leg.departureStation)
	const arrivalStation = objectValue(leg.arrivalStation)
	const serviceType = objectValue(leg.serviceType)
	if (!isSnalltagetService(serviceType) || !Array.isArray(leg.salesRestrictions)) {
		throw incompleteConnection()
	}
	return {
		routeId: required(stringValue(routeId)),
		trainCategory: serviceType.code,
		trainNumber: required(stringValue(leg.serviceName)),
		departureLocal: required(localTimestamp(departureStation?.departureTimestamp)),
		arrivalLocal: required(localTimestamp(arrivalStation?.arrivalTimestamp)),
		originUic: required(stringValue(departureStation?.uicStationCode)),
		destinationUic: required(stringValue(arrivalStation?.uicStationCode)),
		salesRestrictions: leg.salesRestrictions,
	}
}

const servesEndpoints = (leg: SnalltagetLeg, endpoints: SnalltagetEndpoints): boolean =>
	leg.originUic === endpoints.from.uicCode && leg.destinationUic === endpoints.to.uicCode

const freelySoldOn = (leg: SnalltagetLeg, isoDay: string): boolean =>
	leg.departureLocal.slice(0, 10) === isoDay && leg.salesRestrictions.length === 0

const candidateFrom = (
	leg: SnalltagetLeg,
	endpoints: SnalltagetEndpoints,
	isoDay: string,
): SnalltagetCandidate | null => {
	if (!servesEndpoints(leg, endpoints) || !freelySoldOn(leg, isoDay)) {
		return null
	}
	const departure = sellerExplicitInstant(leg.departureLocal)
	const arrival = sellerExplicitInstant(leg.arrivalLocal)
	if (!departure || !arrival || Date.parse(arrival) <= Date.parse(departure)) {
		throw new Error(`${SNALLTAGET_NAME} lieferte ung\u00fcltige Fahrzeiten`)
	}
	return {
		routeId: leg.routeId,
		trainCategory: leg.trainCategory,
		trainNumber: leg.trainNumber,
		departure,
		arrival,
		originUic: leg.originUic,
		destinationUic: leg.destinationUic,
	}
}

/** Direct, unrestricted departures between the exact requested stations on the day. */
export const candidatesFrom = (
	body: string,
	endpoints: SnalltagetEndpoints,
	isoDay: string,
): SnalltagetCandidate[] => {
	const candidates: SnalltagetCandidate[] = []
	for (const travelValue of offerTravels(body)) {
		for (const routeValue of travelRoutes(travelValue)) {
			const direct = directRoute(routeValue)
			const candidate = direct && candidateFrom(legFrom(direct.id, direct.leg), endpoints, isoDay)
			if (candidate) {
				candidates.push(candidate)
			}
		}
	}
	return candidates
}
