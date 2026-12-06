import type { SellerFareTerms, SellerQuoteRequest } from './seller-quotes.js'
import type {
	MavCheckoutEvidence, MavExactBookingContext, MavSellerFareQuote,
} from './seller-mav.js'
import { routeItinerary, type ParsedItinerary } from './seller-mav-itinerary.js'
import { finalRoutePrice, type TicketPrice } from './seller-mav-prices.js'
import type { PreparedRequest } from './seller-mav-request.js'
import { INVALID, UNSUPPORTED, type ParseRejection } from './seller-mav-routes.js'
import {
	ONE_WAY, RESERVATION_SERVICE_ID, TICKET_SERVICE_ID, parsedTicket, termsForTickets,
	type ParsedTicket,
} from './seller-mav-tickets.js'
import {
	booleanValue, fieldsMatch, integer, isInstant, nonEmptyArray, objectValue, pricesEqual, stringValue,
} from './seller-mav-values.js'

export const MAV_SELLER_ID = 'mav'
export const MAV_SELLER_NAME = 'M\u00c1V'

export interface QuoteDraft {
	quote: Omit<MavSellerFareQuote, 'booking'>
	context: MavExactBookingContext
}

export type ParseResult =
	| { kind: 'valid', draft: QuoteDraft }
	| ParseRejection

interface OfferHandles {
	sameOfferId: number
	offerIdentity: string
	serializedOfferData: string
	tickets: unknown[]
	finalPrice: TicketPrice
}

interface PricedOffer extends OfferHandles {
	fare: ParsedTicket
	terms: SellerFareTerms
}

type CheckedOffer = { kind: 'valid', offer: PricedOffer } | ParseRejection

interface DraftInput {
	raw: Readonly<Record<string, unknown>>
	request: SellerQuoteRequest
	sessionId: string
	parsed: ParsedItinerary
	offer: PricedOffer
}

const OFFER_FLAGS = {
	domesticSeasonTicket: false,
	hungaryPass: false,
	onlyForRegisteredUser: false,
	orderDisabled: false,
	pricingFailed: false,
}

const offerFlagsMatch = (raw: Readonly<Record<string, unknown>>, request: SellerQuoteRequest): boolean =>
	integer(raw.transfersCount) === request.itinerary.legs.length - 1 &&
	fieldsMatch(raw, OFFER_FLAGS, booleanValue) &&
	stringValue(raw.direction) === ONE_WAY

const summaryRejection = (
	raw: Readonly<Record<string, unknown>>,
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
): ParseRejection | null => {
	const topDeparture = stringValue(objectValue(raw.departure)?.time)
	const topArrival = stringValue(objectValue(raw.arrival)?.time)
	const requestedLastArrival = request.itinerary.legs.at(-1)?.arrival
	if (!isInstant(topDeparture) || !isInstant(topArrival) || !requestedLastArrival) {
		return INVALID
	}
	if (Date.parse(topDeparture) !== Date.parse(prepared.departure) ||
		Date.parse(topArrival) !== Date.parse(requestedLastArrival)) {
		return UNSUPPORTED
	}
	return offerFlagsMatch(raw, request) ? null : UNSUPPORTED
}

const offerHandles = (raw: Readonly<Record<string, unknown>>): OfferHandles | null => {
	const sameOfferId = integer(raw.sameOfferId)
	const offerIdentity = stringValue(raw.offerIdentity)
	const serializedOfferData = stringValue(raw.serializedOfferData)
	const tickets = nonEmptyArray(objectValue(raw.details)?.tickets)
	const finalPrice = finalRoutePrice(raw)
	if (sameOfferId === null || !offerIdentity || !serializedOfferData) {
		return null
	}
	return tickets && finalPrice
		? { sameOfferId, offerIdentity, serializedOfferData, tickets, finalPrice }
		: null
}

// An offer that carries no ticket is a different M\u00c1V product, not a broken
// response. Measured 2026-09-02 on Wien Hbf -> Budapest-Keleti: two of seven
// offers were reservation-only (serviceId 62) for the very train whose
// 13 EUR ticket was another offer, and reading them as broken failed the
// whole day for a corridor M\u00c1V genuinely sells. Past this point the offer
// IS a ticket, so anything that then fails to add up stays a hard failure.
const ticketServiceRejection = (tickets: readonly unknown[]): ParseRejection | null => {
	const serviceIds = tickets.map(ticket => stringValue(objectValue(ticket)?.serviceId))
	if (serviceIds.includes(null)) {
		return INVALID
	}
	if (serviceIds.some(id => id !== TICKET_SERVICE_ID && id !== RESERVATION_SERVICE_ID)) {
		return UNSUPPORTED
	}
	if (serviceIds.filter(id => id === TICKET_SERVICE_ID).length === 1) {
		return null
	}
	// No ticket at all is a reservation-only offer; more than one is a shape
	// this parser has never seen and must not price.
	return serviceIds.includes(TICKET_SERVICE_ID) ? INVALID : UNSUPPORTED
}

const parsedTickets = (values: readonly unknown[], sameOfferId: number): ParsedTicket[] | null => {
	const tickets = values.map(ticket => parsedTicket(ticket, sameOfferId))
	return tickets.every((ticket): ticket is ParsedTicket => ticket !== null) ? tickets : null
}

const totalsMatch = (tickets: readonly ParsedTicket[], finalPrice: TicketPrice): boolean => {
	const nativeTotal = tickets.reduce((sum, ticket) => sum + ticket.nativeEur, 0)
	const checkoutTotal = tickets.reduce((sum, ticket) => sum + ticket.checkoutHuf, 0)
	return pricesEqual(nativeTotal, finalPrice.nativeEur) && checkoutTotal === finalPrice.checkoutHuf
}

const pricedOffer = (handles: OfferHandles): CheckedOffer => {
	const tickets = parsedTickets(handles.tickets, handles.sameOfferId)
	const primary = tickets?.filter(ticket => ticket.serviceId === TICKET_SERVICE_ID) ?? []
	const fare = primary.length === 1 ? primary[0] : undefined
	if (!tickets || !fare || !totalsMatch(tickets, handles.finalPrice)) {
		return INVALID
	}
	const terms = termsForTickets(tickets)
	return terms ? { kind: 'valid', offer: { ...handles, fare, terms } } : INVALID
}

const checkedOffer = (
	raw: Readonly<Record<string, unknown>>,
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
): CheckedOffer => {
	const summary = summaryRejection(raw, request, prepared)
	if (summary) {
		return summary
	}
	const handles = offerHandles(raw)
	if (!handles) {
		return INVALID
	}
	return ticketServiceRejection(handles.tickets) ?? pricedOffer(handles)
}

const quoteDraft = ({ raw, request, sessionId, parsed, offer }: DraftInput): QuoteDraft => {
	const { fare, finalPrice, terms } = offer
	const operators = [...new Set(parsed.operatorCodes)].map(code => ({
		id: `mav-company:${code}`,
		name: code,
	}))
	const evidence: MavCheckoutEvidence = {
		checkout: { amount: finalPrice.checkoutHuf, currency: 'HUF', field: 'amountInDefaultCurrency' },
		native: { amount: finalPrice.nativeEur, currency: 'EUR', field: 'amount' },
	}
	const quote: Omit<MavSellerFareQuote, 'booking'> = {
		id: `${MAV_SELLER_ID}-${offer.sameOfferId}-${fare.fareId}`,
		providerId: MAV_SELLER_ID,
		seller: { id: MAV_SELLER_ID, name: MAV_SELLER_NAME },
		operators,
		fareName: fare.fareName,
		quotedFor: {
			origin: request.origin,
			destination: request.destination,
			isoDay: request.isoDay,
			travelClass: request.travelClass,
		},
		itinerary: parsed.itinerary,
		total: { amount: finalPrice.checkoutHuf, currency: 'HUF' },
		completeness: {
			partyTotal: 'complete',
			itinerary: 'complete',
			requiredFees: 'included',
			requiredAddOns: terms.seatReservation === 'included' ? 'included' : 'none',
		},
		terms,
		discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
		mavCheckoutEvidence: evidence,
	}
	return {
		quote,
		context: {
			sessionId,
			request,
			offerIdentity: offer.offerIdentity,
			serializedOfferData: offer.serializedOfferData,
			fareId: fare.fareId,
			checkoutHuf: finalPrice.checkoutHuf,
			nativeEur: finalPrice.nativeEur,
			rawRoute: raw,
		},
	}
}

export const parseRoute = (
	value: unknown,
	request: SellerQuoteRequest,
	prepared: PreparedRequest,
	sessionId: string,
): ParseResult => {
	const raw = objectValue(value)
	if (!raw) {
		return INVALID
	}
	const itinerary = routeItinerary(raw, request, prepared)
	if (itinerary.kind !== 'valid') {
		return itinerary
	}
	const checked = checkedOffer(raw, request, prepared)
	if (checked.kind !== 'valid') {
		return checked
	}
	return {
		kind: 'valid',
		draft: quoteDraft({ raw, request, sessionId, parsed: itinerary.parsed, offer: checked.offer }),
	}
}
