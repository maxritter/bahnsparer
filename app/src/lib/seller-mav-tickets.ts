import type { SellerFareTerms } from './seller-quotes.js'
import { consistentTicketPrice } from './seller-mav-prices.js'
import {
	booleanValue, fieldsMatch, integer, isInstant, objectValue, stringValue, validIsoDay,
} from './seller-mav-values.js'

/** MAV's service id for the ticket itself. */
export const TICKET_SERVICE_ID = '50'
/** MAV's service id for a seat reservation. */
export const RESERVATION_SERVICE_ID = '62'
export const ONE_WAY = 'OneWay'

export interface ParsedTicket {
	fareId: string
	fareName: string
	serviceId: string
	nativeEur: number
	checkoutHuf: number
	trainDependent: boolean
	refundable: boolean
	placeReservationNeeded: boolean
	validFrom: string
	validTo: string
}

type TicketFlags = Pick<ParsedTicket, 'trainDependent' | 'refundable' | 'placeReservationNeeded'>
type TicketNames = Pick<ParsedTicket, 'fareId' | 'fareName' | 'serviceId'>
type TicketValidity = Pick<ParsedTicket, 'validFrom' | 'validTo'>

const TICKET_INTEGERS = { passengerId: 0, amount: 1 }
const TICKET_STRINGS = { carClassNumber: '2', direction: ONE_WAY }
const TICKET_BOOLEANS = { requiredPassCard: false, seasonTicket: false, isInternational: true }
const DELIVERY_MODES = new Set(['Mobile', 'HomePrinted'])

/**
 * Whether M\u00c1V's passenger label names an adult.
 *
 * The label is localized per product - "Adult" on START Europa DE and
 * "FELN\u0150TT/ADULT" on START Europa AT, measured 2026-09-02 - so it is matched
 * on M\u00c1V's own word for it rather than on one exact spelling. Dropping the
 * check altogether would accept a child or senior total as an adult fare.
 */
const adultLabel = (value: unknown): boolean => {
	const label = stringValue(value)
	return label !== null && /^(?:adult|feln\u0151tt\/adult)$/i.test(label)
}

const emptyArray = (value: unknown): boolean => Array.isArray(value) && value.length === 0

const undiscountedAdult = (raw: Readonly<Record<string, unknown>>): boolean =>
	raw.discountName === '' && adultLabel(raw.customerTypeDiscountName) &&
	emptyArray(raw.clientDiscounts) && emptyArray(raw.clientDiscount)

const fullFareAdultSingle = (raw: Readonly<Record<string, unknown>>, sameOfferId: number): boolean =>
	fieldsMatch(raw, { ...TICKET_INTEGERS, sameOfferId }, integer) &&
	fieldsMatch(raw, TICKET_STRINGS, stringValue) &&
	fieldsMatch(raw, TICKET_BOOLEANS, booleanValue) &&
	undiscountedAdult(raw)

const ticketNames = (raw: Readonly<Record<string, unknown>>): TicketNames | null => {
	const fareId = stringValue(raw.offerId)
	const fareName = stringValue(raw.name)
	const serviceId = stringValue(raw.serviceId)
	if (!fareId || !fareName || !serviceId) {
		return null
	}
	return stringValue(raw.serverServiceInformation) ? { fareId, fareName, serviceId } : null
}

const stringArray = (value: unknown): string[] | null =>
	Array.isArray(value) && value.every((item): item is string => typeof item === 'string') ? value : null

const deliverable = (raw: Readonly<Record<string, unknown>>): boolean =>
	stringArray(raw.takeOverModes)?.some(mode => DELIVERY_MODES.has(mode)) ?? false

const ticketFlags = (raw: Readonly<Record<string, unknown>>): TicketFlags | null => {
	const trainDependent = booleanValue(raw.trainDependent)
	const refundable = booleanValue(raw.refundable)
	const placeReservationNeeded = booleanValue(raw.placeReservationNeeded)
	if (trainDependent === null || refundable === null || placeReservationNeeded === null) {
		return null
	}
	return { trainDependent, refundable, placeReservationNeeded }
}

const ticketValidity = (raw: Readonly<Record<string, unknown>>): TicketValidity | null => {
	const validFrom = stringValue(raw.offerValidFrom)
	const validTo = stringValue(raw.offerValidTo)
	return isInstant(validFrom) && isInstant(validTo) ? { validFrom, validTo } : null
}

/**
 * One ticket of an offer, or null when it is not a full-fare adult single.
 *
 * The passenger label is localized per product, so the parser accepts the two
 * measured adult words rather than one exact spelling. The numeric passenger,
 * amount and empty discount fields still have to prove one undiscounted adult.
 */
export const parsedTicket = (value: unknown, sameOfferId: number): ParsedTicket | null => {
	const raw = objectValue(value)
	if (!raw || !fullFareAdultSingle(raw, sameOfferId)) {
		return null
	}
	const names = ticketNames(raw)
	const price = consistentTicketPrice(raw)
	const flags = ticketFlags(raw)
	const validity = ticketValidity(raw)
	if (!names || !price || !deliverable(raw)) {
		return null
	}
	return flags && validity ? { ...names, ...price, ...flags, ...validity } : null
}

const inclusiveValidity = (
	from: string,
	to: string,
): SellerFareTerms['validity'] | null => {
	const fromDay = from.slice(0, 10)
	const toDay = to.slice(0, 10)
	if (!validIsoDay(fromDay) || !validIsoDay(toDay)) {
		return null
	}
	const fromMs = Date.parse(`${fromDay}T00:00:00Z`)
	const toMs = Date.parse(`${toDay}T00:00:00Z`)
	if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs < fromMs) {
		return null
	}
	const days = Math.round((toMs - fromMs) / 86_400_000) + 1
	return days === 1 ? { kind: 'day' } : { kind: 'period', days }
}

/** The one value every ticket shares, or null when they disagree or there is none. */
const sharedFlag = (tickets: readonly ParsedTicket[], read: (ticket: ParsedTicket) => boolean): boolean | null => {
	const values = new Set(tickets.map(read))
	return values.size === 1 ? values.has(true) : null
}

export const termsForTickets = (tickets: readonly ParsedTicket[]): SellerFareTerms | null => {
	const trainDependent = sharedFlag(tickets, ticket => ticket.trainDependent)
	const refundable = sharedFlag(tickets, ticket => ticket.refundable)
	const primary = tickets.find(ticket => ticket.serviceId === TICKET_SERVICE_ID)
	if (trainDependent === null || refundable === null || !primary) {
		return null
	}
	const validity = trainDependent
		? { kind: 'itinerary' as const }
		: inclusiveValidity(primary.validFrom, primary.validTo)
	const hasReservation = tickets.some(ticket => ticket.serviceId === RESERVATION_SERVICE_ID)
	const needsReservation = tickets.some(ticket => ticket.placeReservationNeeded)
	if (!validity || hasReservation !== needsReservation) {
		return null
	}
	const permission = refundable ? 'permitted-with-fee' : 'not-permitted'
	return {
		trainBinding: trainDependent ? 'bound' : 'unbound',
		validity,
		refund: permission,
		exchange: permission,
		seatReservation: hasReservation ? 'included' : 'not-included',
		localTransit: 'not-included',
	}
}
