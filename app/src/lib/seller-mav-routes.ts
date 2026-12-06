import type { PreparedRequest } from './seller-mav-request.js'
import { integer, isInstant, objectValue, stringValue } from './seller-mav-values.js'

const STATION_CODE = /^\d{9}$/

/** Why a MAV route cannot be priced: a shape it never sells, or a broken response. */
export type ParseRejection = { kind: 'unsupported' } | { kind: 'invalid' }

export const UNSUPPORTED: ParseRejection = { kind: 'unsupported' }
export const INVALID: ParseRejection = { kind: 'invalid' }

export interface ReturnedRoute {
	originCode: string
	destinationCode: string
	departure: string
	arrival: string
	category: string | null
	number: string | null
	trainId: string | null
	operatorCode: string | null
	modalityCode: number | null
}

const returnedStationCode = (value: unknown): string | null => {
	const station = objectValue(value)
	const code = stringValue(station?.code)
	return code && STATION_CODE.test(code) ? code : null
}

/**
 * The train kind M\u00c1V shows for a leg.
 *
 * Measured 2026-09-02 on Berlin Hbf -> Budapest-Keleti: the German ICE leg
 * carries `name: "ICE"` and no `sortName`, while the EC and railjet legs carry
 * both. Requiring the short name dropped every offer that crosses Germany.
 */
const trainKindName = (trainKind: Record<string, unknown> | null): string | null =>
	stringValue(trainKind?.sortName) ?? stringValue(trainKind?.name)

const orderedTimes = (
	route: Readonly<Record<string, unknown>>,
): Pick<ReturnedRoute, 'departure' | 'arrival'> | null => {
	const departure = stringValue(objectValue(route.departure)?.time)
	const arrival = stringValue(objectValue(route.arrival)?.time)
	if (!isInstant(departure) || !isInstant(arrival)) {
		return null
	}
	return Date.parse(arrival) < Date.parse(departure) ? null : { departure, arrival }
}

const returnedRoute = (value: unknown): ReturnedRoute | null => {
	const route = objectValue(value)
	const train = objectValue(route?.trainDetails)
	if (!route || !train) {
		return null
	}
	const originCode = returnedStationCode(route.startStation)
	const destinationCode = returnedStationCode(route.destionationStation)
	const times = orderedTimes(route)
	if (!originCode || !destinationCode || !times) {
		return null
	}
	return {
		originCode,
		destinationCode,
		...times,
		category: trainKindName(objectValue(train.trainKind)),
		number: stringValue(train.trainNumber),
		trainId: stringValue(train.trainId),
		operatorCode: stringValue(train.kozlekedesiTarsasagKod),
		modalityCode: integer(objectValue(train.modality)?.code),
	}
}

const returnedRoutes = (raw: Readonly<Record<string, unknown>>): ReturnedRoute[] | null => {
	const values = objectValue(raw.details)?.routes
	if (!Array.isArray(values) || values.length === 0) {
		return null
	}
	const routes = values.map(returnedRoute)
	return routes.every((route): route is ReturnedRoute => route !== null) ? routes : null
}

const routesChained = (routes: readonly ReturnedRoute[]): boolean =>
	routes.slice(1).every((current, index) => {
		const previous = routes[index]
		return previous?.destinationCode === current.originCode &&
			Date.parse(current.departure) >= Date.parse(previous.arrival)
	})

type CheckedRoutes = { kind: 'valid', routes: ReturnedRoute[] } | ParseRejection

export const checkedRoutes = (raw: Readonly<Record<string, unknown>>, prepared: PreparedRequest): CheckedRoutes => {
	const routes = returnedRoutes(raw)
	if (!routes) {
		return INVALID
	}
	if (routes[0]?.originCode !== prepared.origin.code ||
		routes.at(-1)?.destinationCode !== prepared.destination.code) {
		return UNSUPPORTED
	}
	return routesChained(routes) ? { kind: 'valid', routes } : INVALID
}
