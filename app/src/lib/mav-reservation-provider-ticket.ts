// The ticket half of a MAV offer route: one unheld second-class seat
// reservation, priced identically in every official money field.

import type { PreparedRequest } from './mav-reservation-provider-request.js'
import {
	allEqual, exactInteger, finiteNumber, objectValue, stringValue, wallInstant,
} from './mav-reservation-provider-values.js'

const RESERVATION_FARE_NAME = /^HELYJEGY\s*\/\s*RESERVATION$/i

type RouteRecord = Record<string, unknown>

export interface Fare { fareId: string, fareName: string, checkoutHuf: number, nativeEur: number }

const closeMoney = (left: number, right: number): boolean => Math.abs(left - right) <= 0.005

/** Both official prices of one money object: HUF checkout amount and native EUR amount. */
const moneyMatches = (
	value: unknown,
	fare: Fare,
	currencyField: 'key' | 'uicCode',
): boolean => {
	const money = objectValue(value)
	return exactInteger(money?.amountInDefaultCurrency) === fare.checkoutHuf &&
		closeMoney(finiteNumber(money?.amount) ?? Number.NaN, fare.nativeEur) &&
		stringValue(objectValue(money?.currency)?.[currencyField]) === 'EUR'
}

const checkoutMoneyMatches = (value: unknown, checkoutHuf: number): boolean => {
	const money = objectValue(value)
	return exactInteger(money?.amountInDefaultCurrency) === checkoutHuf &&
		exactInteger(money?.amount) === checkoutHuf &&
		stringValue(objectValue(money?.currency)?.key) === 'HUF'
}

const unheldPlaceReservation = (placeTicket: RouteRecord): boolean => {
	const quota = objectValue(placeTicket.quotaReservationHandlingParams)
	return quota !== null && allEqual([
		[placeTicket.reserved, false],
		[placeTicket.reservationFixed, false],
		[placeTicket.reservationCode, null],
		[placeTicket.reservationID, null],
		[placeTicket.placeReservationServicesFilled, false],
		[placeTicket.seatPosition, null],
		[placeTicket.carriageNumber, null],
		[quota.reserved, false],
		[quota.reservationFixed, false],
		[quota.reservationCode, null],
		[quota.reservationID, null],
	])
}

/** The fare fields of a ticket priced as a positive EUR seat reservation. */
const fareFields = (ticket: RouteRecord): Fare | null => {
	const price = objectValue(ticket.discountedGrossPrice)
	const checkoutHuf = exactInteger(price?.amountInDefaultCurrency)
	const nativeEur = finiteNumber(price?.amount)
	const fareId = stringValue(ticket.offerId)
	const fareName = stringValue(ticket.name)
	if (checkoutHuf === null || nativeEur === null || !fareId || !fareName) {
		return null
	}
	const positive = checkoutHuf > 0 && nativeEur > 0
	const reservation = stringValue(objectValue(price?.currency)?.key) === 'EUR' && RESERVATION_FARE_NAME.test(fareName)
	return positive && reservation ? { fareId, fareName, checkoutHuf, nativeEur } : null
}

/** One adult, second class, one direction, train-bound, place reservation only. */
const ticketTermsMatch = (ticket: RouteRecord): boolean => allEqual([
	[ticket.serviceId, '62'],
	[ticket.passengerId, 0],
	[ticket.amount, 1],
	[ticket.carClassNumber, '2'],
	[ticket.carClassIndependent, false],
	[ticket.isGroup, false],
	[ticket.direction, 'OneWay'],
	[ticket.trainDependent, true],
	[ticket.placeReservationNeeded, true],
	[ticket.quotaReservationNeeded, false],
])

const ticketPricesMatch = (ticket: RouteRecord, fare: Fare): boolean =>
	[ticket.grossPrice, ticket.grossUnitPrice].every(value => moneyMatches(value, fare, 'key')) &&
	[ticket.grossPriceExchanged, ticket.grossUnitPriceExchanged]
		.every(value => checkoutMoneyMatches(value, fare.checkoutHuf))

/** A not-yet-held second-class place on the requested train, stations and times. */
const placeTicketMatches = (value: unknown, prepared: PreparedRequest): boolean => {
	const placeTicket = objectValue(value)
	const placeTrain = objectValue(placeTicket?.train)
	if (!placeTicket || !placeTrain || !unheldPlaceReservation(placeTicket)) {
		return false
	}
	return allEqual([
		[placeTicket.serviceCode, '62'],
		[placeTicket.reservationType, 'Normal'],
		[placeTicket.reservationKind, '2nd class'],
		[stringValue(placeTicket.trainCode), prepared.trainNumber],
		[stringValue(placeTicket.startStationCode), prepared.origin.code],
		[stringValue(placeTicket.endStationCode), prepared.destination.code],
		[wallInstant(stringValue(placeTicket.startTime) ?? ''), prepared.departure],
		[wallInstant(stringValue(placeTicket.arriveTime) ?? ''), prepared.arrival],
		[stringValue(placeTrain.code), prepared.trainNumber],
	]) && stringValue(placeTrain.trainId) !== null
}

/** The route's single ticket as the exact seat reservation, or null. */
export const exactFare = (rawTickets: unknown[], prepared: PreparedRequest): Fare | null => {
	const tickets = rawTickets.map(objectValue)
	const ticket = tickets.length === 1 ? tickets[0] : null
	const fare = ticket ? fareFields(ticket) : null
	if (!ticket || !fare) {
		return null
	}
	const matches = ticketTermsMatch(ticket) && ticketPricesMatch(ticket, fare) &&
		placeTicketMatches(ticket.placeTicket, prepared)
	return matches ? fare : null
}

/** Whether the route's one second-class entry carries the same price as the fare. */
export const secondClassMatches = (route: RouteRecord, fare: Fare): boolean => {
	const travelClasses = Array.isArray(route.travelClasses) ? route.travelClasses.map(objectValue) : null
	if (!travelClasses || travelClasses.includes(null)) {
		return false
	}
	const second = travelClasses.filter(item => stringValue(item?.name) === '2')
	return second.length === 1 && moneyMatches(second[0]?.price, fare, 'uicCode')
}
