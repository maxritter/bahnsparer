// Reading one MAV offer route as the exact seat reservation that was asked for.
//
// Each route answers one of three ways: the exact reservation, a miss for a
// different train or time (normal), or invalid when MAV's own shape is not
// what this provider was built against.

import type { PreparedRequest } from './mav-reservation-provider-request.js'
import { exactFare, secondClassMatches, type Fare } from './mav-reservation-provider-ticket.js'
import {
	allEqual, exactInteger, normalizedTrainCategory, objectValue, stringValue, wallInstant, wallTime,
} from './mav-reservation-provider-values.js'

const MAX_OFFER_IDENTITY_LENGTH = 500
const MAX_SERIALIZED_OFFER_LENGTH = 500_000
const MAX_ROUTE_LENGTH = 1_000_000

export interface ExactReservation {
	departure: string
	arrival: string
	trainId: string
	offerIdentity: string
	serializedOfferData: string
	fareId: string
	fareName: string
	checkoutHuf: number
	nativeEur: number
	rawRoute: Readonly<Record<string, unknown>>
}

export type RouteVerdict<T> =
	| { kind: 'match', value: T }
	| { kind: 'miss' }
	| { kind: 'invalid' }

const MISS = { kind: 'miss' } as const
const INVALID = { kind: 'invalid' } as const

type RouteRecord = Record<string, unknown>
type OfferPayload = Pick<ExactReservation, 'offerIdentity' | 'serializedOfferData'>

/** The route's own departure and arrival strings, when they are the requested ones. */
const routeTimes = (route: RouteRecord, prepared: PreparedRequest): { departure: string, arrival: string } | null => {
	const departure = stringValue(objectValue(route.departure)?.time)
	const arrival = stringValue(objectValue(route.arrival)?.time)
	if (departure === null || arrival === null) {
		return null
	}
	return wallInstant(departure) === prepared.departure && wallInstant(arrival) === prepared.arrival
		? { departure, arrival }
		: null
}

const orderableDirectRoute = (route: RouteRecord): boolean => allEqual([
	[route.orderDisabled, false],
	[route.pricingFailed, false],
	[exactInteger(route.transfersCount), 0],
	[route.direction, 'OneWay'],
])

const isRailPart = (part: RouteRecord | null): part is RouteRecord => {
	const train = objectValue(part?.trainDetails)
	if (!part || !train) {
		return false
	}
	return Boolean(objectValue(train.trainKind) && stringValue(train.trainId)) &&
		objectValue(train.modality)?.code === 100
}

/** The rail part's train id, when it is the requested train between the requested stations. */
const railTrainId = (rail: RouteRecord, prepared: PreparedRequest): string | null => {
	const train = objectValue(rail.trainDetails)
	const category = stringValue(objectValue(train?.trainKind)?.sortName)
	const trainId = stringValue(train?.trainId)
	if (!train || !category || !trainId) {
		return null
	}
	return allEqual([
		[stringValue(objectValue(rail.startStation)?.code), prepared.origin.code],
		[stringValue(objectValue(rail.destionationStation)?.code), prepared.destination.code],
		[wallTime(rail.departure), prepared.departure],
		[wallTime(rail.arrival), prepared.arrival],
		[normalizedTrainCategory(category), prepared.trainCategory],
		[stringValue(train.trainNumber), prepared.trainNumber],
	]) ? trainId : null
}

const exactRail = (
	route: RouteRecord,
	prepared: PreparedRequest,
): RouteVerdict<{ trainId: string, tickets: unknown[] }> => {
	const details = objectValue(route.details)
	const rawRoutes = Array.isArray(details?.routes) ? details.routes : null
	const rawTickets = Array.isArray(details?.tickets) ? details.tickets : null
	if (!rawRoutes || !rawTickets) {
		return INVALID
	}
	const routeParts = rawRoutes.map(objectValue)
	if (routeParts.includes(null)) {
		return INVALID
	}
	const railRoutes = routeParts.filter(isRailPart)
	const trainId = railRoutes.length === 1 ? railTrainId(railRoutes[0], prepared) : null
	return trainId === null ? MISS : { kind: 'match', value: { trainId, tickets: rawTickets } }
}

const serializedLength = (route: RouteRecord): number => {
	try {
		return JSON.stringify(route).length
	} catch {
		return Number.POSITIVE_INFINITY
	}
}

const offerPayload = (route: RouteRecord): OfferPayload | null => {
	const offerIdentity = stringValue(route.offerIdentity)
	const serializedOfferData = stringValue(route.serializedOfferData)
	if (!offerIdentity || !serializedOfferData) {
		return null
	}
	const fits = offerIdentity.length <= MAX_OFFER_IDENTITY_LENGTH &&
		serializedOfferData.length <= MAX_SERIALIZED_OFFER_LENGTH &&
		serializedLength(route) <= MAX_ROUTE_LENGTH
	return fits ? { offerIdentity, serializedOfferData } : null
}

/** The fare and offer payload of the route, or null when any part of it is not as expected. */
const pricedOffer = (route: RouteRecord, rawTickets: unknown[], prepared: PreparedRequest): (Fare & OfferPayload) | null => {
	const fare = exactFare(rawTickets, prepared)
	const offer = fare && secondClassMatches(route, fare) ? offerPayload(route) : null
	return fare && offer ? { ...fare, ...offer } : null
}

export const exactReservation = (value: unknown, prepared: PreparedRequest): RouteVerdict<ExactReservation> => {
	const route = objectValue(value)
	if (!route) {
		return INVALID
	}
	const times = routeTimes(route, prepared)
	if (!times || !orderableDirectRoute(route)) {
		return MISS
	}
	const rail = exactRail(route, prepared)
	if (rail.kind !== 'match') {
		return rail
	}
	const priced = pricedOffer(route, rail.value.tickets, prepared)
	if (!priced) {
		return INVALID
	}
	return {
		kind: 'match',
		value: {
			departure: times.departure,
			arrival: times.arrival,
			trainId: rail.value.trainId,
			offerIdentity: priced.offerIdentity,
			serializedOfferData: priced.serializedOfferData,
			fareId: priced.fareId,
			fareName: priced.fareName,
			checkoutHuf: priced.checkoutHuf,
			nativeEur: priced.nativeEur,
			rawRoute: route,
		},
	}
}
