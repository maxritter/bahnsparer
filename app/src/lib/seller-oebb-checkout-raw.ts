import type { OebbCheckoutLeg } from './seller-oebb-checkout-store.js'
import {
	CONNECTION_ID, FARE_ID, SAFE_TEXT, arrayValue, closeMoney, finiteNumber, integer, objectValue, stringValue,
	type Flexibility,
} from './seller-oebb-values.js'

const LOCAL_API_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000$/

export interface RawFareEvidence {
	connectionId: string
	fareId: string
	fareName: string
	flexibility: Flexibility
	total: { amount: number, currency: 'EUR' }
	legs: [OebbCheckoutLeg]
	optionalSeatPriceEur: number
	reservationOnly: {
		offerId: string
		travelClass: 'second'
		amountEur: number
	}
}

type FareIdentity = Pick<RawFareEvidence, 'connectionId' | 'fareId' | 'fareName'>
type SeatEvidence = Pick<RawFareEvidence, 'optionalSeatPriceEur' | 'reservationOnly'>

export const safeText = (value: string | null): value is string => value !== null && SAFE_TEXT.test(value)

const apiInstant = (value: string | null): value is string => value !== null && LOCAL_API_INSTANT.test(value)

const rawLeg = (value: unknown): OebbCheckoutLeg | null => {
	const leg = objectValue(value)
	const originEva = integer(leg?.originEva)
	const destinationEva = integer(leg?.destinationEva)
	const departure = stringValue(leg?.departure)
	const arrival = stringValue(leg?.arrival)
	const trainCategory = stringValue(leg?.trainCategory)
	const trainNumber = stringValue(leg?.trainNumber)
	if (!originEva || !destinationEva || !apiInstant(departure) || !apiInstant(arrival)) {
		return null
	}
	if (!safeText(trainCategory) || !safeText(trainNumber)) {
		return null
	}
	return { originEva, destinationEva, departure, arrival, trainCategory, trainNumber }
}

const fareIdentity = (raw: Record<string, unknown>): FareIdentity | null => {
	const connectionId = stringValue(raw.connectionId)
	const fareId = stringValue(raw.fareId)
	const fareName = stringValue(raw.fareName)
	if (!connectionId || !CONNECTION_ID.test(connectionId) || !fareId || !FARE_ID.test(fareId)) {
		return null
	}
	return safeText(fareName) ? { connectionId, fareId, fareName } : null
}

const flexibilityOf = (value: unknown): Flexibility | null =>
	value === 'NON-FLEX' || value === 'FLEX' ? value : null

/** A positive EUR total in whole cents. */
const totalAmount = (raw: Record<string, unknown>): number | null => {
	const total = objectValue(raw.total)
	const amount = finiteNumber(total?.amount)
	if (total?.currency !== 'EUR' || amount === null || amount <= 0) {
		return null
	}
	return closeMoney(amount, Math.round(amount * 100) / 100) ? amount : null
}

const seatEvidence = (raw: Record<string, unknown>): SeatEvidence | null => {
	const optionalSeatPriceEur = finiteNumber(raw.optionalSeatPriceEur)
	const reservationOnly = objectValue(raw.reservationOnly)
	const offerId = stringValue(reservationOnly?.offerId)
	const amountEur = finiteNumber(reservationOnly?.amountEur)
	if (optionalSeatPriceEur === null || optionalSeatPriceEur < 0 || !offerId || !FARE_ID.test(offerId)) {
		return null
	}
	if (reservationOnly?.travelClass !== 'second' || amountEur === null ||
		!closeMoney(amountEur, optionalSeatPriceEur)) {
		return null
	}
	return { optionalSeatPriceEur, reservationOnly: { offerId, travelClass: 'second', amountEur } }
}

export const rawFare = (value: unknown): RawFareEvidence | null => {
	const raw = objectValue(value)
	if (!raw) {
		return null
	}
	const identity = fareIdentity(raw)
	const flexibility = flexibilityOf(raw.flexibility)
	const amount = totalAmount(raw)
	const seat = seatEvidence(raw)
	const legs = arrayValue(raw.legs).map(rawLeg)
	const leg = legs.length === 1 ? legs[0] : null
	if (!identity || !flexibility || amount === null) {
		return null
	}
	if (!seat || !leg) {
		return null
	}
	return { ...identity, flexibility, total: { amount, currency: 'EUR' }, legs: [leg], ...seat }
}
