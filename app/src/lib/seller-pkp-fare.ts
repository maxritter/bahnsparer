import { automatedBookingMatches } from './seller-request-booking-match.js'
import type { SellerFareQuote, SellerFareTerms, SellerQuoteRequest } from './seller-quotes.js'
import type {
	PkpExactBookingContext, PkpExactBookingLink, PkpExactBookingResolver,
} from './seller-pkp.js'
import type { ExactConnection } from './seller-pkp-connection.js'
import {
	LOCAL_DATE_TIME, PKP_SELLER_ID, PKP_SELLER_NAME, booleanValue, integer, localDateTimeFields,
	objectValue, onlyItem, stringArray, stringValue,
} from './seller-pkp-values.js'

const SUPER_PROMO_CODE = '30005'
const SUPER_PROMO_NAME = 'Super Promo International'
const MAX_PURCHASE_CODE = 10_000

const lastSunday = (year: number, month: number): number => {
	const lastDay = new Date(Date.UTC(year, month + 1, 0))
	return lastDay.getUTCDate() - lastDay.getUTCDay()
}

const warsawOffsetMinutes = (
	year: number,
	month: number,
	day: number,
	hour: number,
): number => {
	if (month < 3 || month > 10) {
		return 60
	}
	if (month > 3 && month < 10) {
		return 120
	}
	if (month === 3) {
		const transition = lastSunday(year, 2)
		return day > transition || (day === transition && hour >= 2) ? 120 : 60
	}
	const transition = lastSunday(year, 9)
	return day < transition || (day === transition && hour < 3) ? 120 : 60
}

/** When a PKP offer expires: its Warsaw local time without offset, read with CET or CEST. */
export const proposalExpiryMs = (value: unknown): number | null => {
	const expiry = stringValue(value)
	const match = expiry === null ? null : LOCAL_DATE_TIME.exec(expiry)
	if (!match) {
		return null
	}
	const { year, month, day, hour, minute, second } = localDateTimeFields(match)
	const offset = warsawOffsetMinutes(year, month, day, hour)
	const milliseconds = Date.UTC(year, month - 1, day, hour, minute, second) - offset * 60_000
	return Number.isSafeInteger(milliseconds) ? milliseconds : null
}

const explicitNoRefund = (value: unknown): boolean => {
	const text = stringValue(value)
	return text !== null && /zwrot biletu i rezerwacji niemo\u017cliw/i.test(text)
}

const singleSuperPromoCode = (value: unknown): boolean => {
	const codes = stringArray(value)
	return codes?.length === 1 && codes[0] === SUPER_PROMO_CODE
}

const superPromoName = (raw: Record<string, unknown>): string | null => {
	if (!singleSuperPromoCode(raw.kodyOfert)) {
		return null
	}
	const description = objectValue(onlyItem(raw.opisyOfert))
	return description?.kodOferty === SUPER_PROMO_CODE && description.nazwaOferty === SUPER_PROMO_NAME
		? SUPER_PROMO_NAME
		: null
}

const nonNegative = (value: number | null): value is number => value !== null && value >= 0

const validPurchaseCode = (value: number | null): boolean =>
	value !== null && value > 0 && value < MAX_PURCHASE_CODE

const completePassengerTotal = (raw: Record<string, unknown>, total: number): boolean => {
	const passenger = objectValue(onlyItem(raw.podrozni))
	if (!passenger) {
		return false
	}
	const ticket = integer(passenger.cenaBilet)
	const reservation = integer(passenger.cenaRezerwacja)
	return nonNegative(ticket) && nonNegative(reservation) &&
		validPurchaseCode(integer(passenger.kodZakupowyZnizki)) &&
		ticket + reservation === total
}

const SUPER_PROMO_TERMS: SellerFareTerms = {
	trainBinding: 'bound',
	validity: { kind: 'itinerary' },
	refund: 'not-permitted',
	exchange: 'not-permitted',
	seatReservation: 'included',
	localTransit: 'not-included',
}

const exactBooking = (
	booking: PkpExactBookingLink | null,
	context: PkpExactBookingContext,
): booking is PkpExactBookingLink => automatedBookingMatches(booking, {
	sellerId: PKP_SELLER_ID,
	request: context.request,
	fareId: context.proposalId,
	fareName: context.fareName,
})

const withoutReturnedError = (raw: Record<string, unknown>): boolean =>
	booleanValue(raw.blad) === false && integer(raw.komunikatKod) === 0 && raw.komunikatTekst === ''

/** PKP's second-class, seat-only offer without a returned error message. */
const secondClassSeatOffer = (raw: Record<string, unknown>): boolean =>
	integer(raw.klasa) === 2 && integer(raw.rodzajMiejscaKod) === 1 && withoutReturnedError(raw)

const fixedSuperPromoOffer = (raw: Record<string, unknown>): boolean =>
	integer(raw.oferta) === 4 && integer(raw.elastycznosc) === 3

/** Super Promo: neither refundable nor exchangeable, as PKP's own refund text states. */
const nonRefundableSuperPromo = (raw: Record<string, unknown>): boolean =>
	booleanValue(raw.czyPropozycjaZwrotna) === false &&
	booleanValue(raw.czyPropozycjaWymienialna) === false &&
	fixedSuperPromoOffer(raw) &&
	explicitNoRefund(raw.zwrotInfo)

interface PkpProposal {
	amountGrosz: number
	proposalId: string
	expiry: number
	fareName: string
}

const proposalFrom = (raw: Record<string, unknown>, now: number): PkpProposal | null => {
	const amountGrosz = integer(raw.cena)
	const proposalId = stringValue(raw.kodPropozycji)
	const expiry = proposalExpiryMs(raw.dataWaznosciPropozycji)
	const fareName = superPromoName(raw)
	if (amountGrosz === null || amountGrosz <= 0 || !proposalId || !fareName) {
		return null
	}
	if (expiry === null || expiry <= now || !completePassengerTotal(raw, amountGrosz)) {
		return null
	}
	return { amountGrosz, proposalId, expiry, fareName }
}

export interface PkpQuoteContext {
	request: SellerQuoteRequest
	connection: ExactConnection
	href: string
	now: number
	resolveExactBooking?: PkpExactBookingResolver
}

const bookingContext = (
	{ request, connection, href }: PkpQuoteContext,
	proposal: PkpProposal,
	total: PkpExactBookingContext['total'],
): PkpExactBookingContext => ({
	request,
	entryUrl: href,
	connectionKey: connection.connectionKey,
	proposalId: proposal.proposalId,
	proposalExpiresAt: proposal.expiry,
	fareName: proposal.fareName,
	total,
	travelClass: 2,
	placeType: 1,
	segments: connection.segments.map(segment => ({
		trainNumber: segment.trainNumber,
		trainCategory: segment.trainCategory,
		departureLocal: segment.departureLocal,
		arrivalLocal: segment.arrivalLocal,
		originUic: segment.originUic,
		destinationUic: segment.destinationUic,
	})),
})

const resolvedBooking = async (
	resolveExactBooking: PkpExactBookingResolver,
	context: PkpExactBookingContext,
): Promise<PkpExactBookingLink | null> => {
	try {
		return await resolveExactBooking(context)
	} catch {
		return null
	}
}

const bookingFor = async (
	quote: PkpQuoteContext,
	proposal: PkpProposal,
	total: PkpExactBookingContext['total'],
): Promise<SellerFareQuote['booking']> => {
	const fallback: SellerFareQuote['booking'] = { href: quote.href, precision: 'itinerary' }
	if (!quote.resolveExactBooking) {
		return fallback
	}
	const context = bookingContext(quote, proposal, total)
	const resolved = await resolvedBooking(quote.resolveExactBooking, context)
	return exactBooking(resolved, context) ? { href: resolved.href, precision: 'fare' } : fallback
}

/** One complete Super Promo quote for the exact connection, or null when any proof is missing. */
export const quoteFrom = async (value: unknown, quote: PkpQuoteContext): Promise<SellerFareQuote | null> => {
	const raw = objectValue(value)
	if (!raw || !secondClassSeatOffer(raw) || !nonRefundableSuperPromo(raw)) {
		return null
	}
	const proposal = proposalFrom(raw, quote.now)
	if (!proposal || !quote.connection.segments.every(segment => segment.remarks.includes('RP'))) {
		return null
	}
	const { request, connection } = quote
	const total = { amount: Number((proposal.amountGrosz / 100).toFixed(2)), currency: 'PLN' as const }
	const booking = await bookingFor(quote, proposal, total)
	return {
		id: `${PKP_SELLER_ID}-${proposal.proposalId}`,
		providerId: PKP_SELLER_ID,
		seller: { id: PKP_SELLER_ID, name: PKP_SELLER_NAME },
		operators: [{ id: 'pkp-intercity', name: PKP_SELLER_NAME }],
		fareName: proposal.fareName,
		quotedFor: {
			origin: request.origin,
			destination: request.destination,
			isoDay: request.isoDay,
			travelClass: request.travelClass,
		},
		itinerary: connection.itinerary,
		total,
		completeness: {
			partyTotal: 'complete', itinerary: 'complete',
			requiredFees: 'included', requiredAddOns: 'included',
		},
		terms: SUPER_PROMO_TERMS,
		discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
		booking,
	}
}
