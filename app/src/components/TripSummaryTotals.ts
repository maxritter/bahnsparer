import type { CompletedOperatorJourney } from '../lib/completed-operator-journey.js'
import { canRetainDeutschlandTicketCoverage, type DTicketOffer } from '../lib/dticket.js'
import type { SellerAuditOutcome } from '../lib/seller-audit.js'
import type { SellerFareQuote } from '../lib/seller-quotes.js'
import { applyVoucher } from '../lib/voucher.js'
import type { Async } from './TripPanels.js'
import { operatorTripComparable, safeDeutschlandTicketConnection, type SummaryLeg } from './TripSummaryShared.js'

type Vouchers = Parameters<typeof applyVoucher>[1]

export const dticketStateKey = (leg: SummaryLeg): string =>
	`${leg.key}:${leg.connection?.departure ?? ''}:${leg.connection?.arrival ?? ''}`

export const sellerStateKey = dticketStateKey

export const operatorStateKey = (leg: SummaryLeg): string => `${leg.key}:${leg.operatorTrip?.id ?? ''}`

export interface SellerLegChoice {
	outcome: SellerAuditOutcome
	quote: SellerFareQuote
	approximateEur: number | null
	approximate: boolean
}

export const sellerChoice = (state: Async<SellerAuditOutcome> | undefined): SellerLegChoice | null => {
	if (state?.kind !== 'ready') {
		return null
	}
	const saving = state.value.bestSaving
	if (saving) {
		return {
			outcome: state.value,
			quote: saving.quote,
			approximateEur: saving.reference.total.amount - saving.savingEur,
			approximate: saving.approximate,
		}
	}
	const coverage = state.value.coverage[0]
	return coverage ? {
		outcome: state.value,
		quote: coverage.quote,
		approximateEur: coverage.approximateEur,
		approximate: coverage.quote.total.currency !== 'EUR',
	} : null
}

/** The answers the price of a trip reads, keyed per leg. */
export interface TripAnswers {
	dticketFares: Record<string, Async<DTicketOffer>>
	operatorCompletions: Record<string, Async<CompletedOperatorJourney[]>>
	selectedOperatorJourneys: Record<string, string>
}

interface PriceContext {
	answers: TripAnswers
	vouchers: Vouchers
	anyDeutschlandTicket: boolean
	allDeutschlandTicket: boolean
}

const withVoucher = (price: number | null, vouchers: Vouchers): number | null =>
	price === null ? null : applyVoucher(price, vouchers)?.price ?? price

/*
 * A personal DB voucher lowers a DB leg's fare; one code per booking, so
 * each leg of a round trip may use one. A shop fare is what that shop
 * charges and stays as it is.
 */
const dbLegPrice = (leg: SummaryLeg, seller: SellerLegChoice | null, context: PriceContext): number | null => {
	if (seller?.approximateEur !== null && seller?.approximateEur !== undefined) {
		return seller.approximateEur
	}
	const connection = safeDeutschlandTicketConnection(leg.connection)
	const fare = connection?.price ?? leg.dayPrice
	if (!connection || !context.anyDeutschlandTicket) {
		return withVoucher(fare, context.vouchers)
	}
	const state = context.answers.dticketFares[dticketStateKey(leg)]
	if (state?.kind === 'ready') {
		return withVoucher(state.value.price, context.vouchers)
	}
	if (connection.deutschlandTicketCovered && !context.allDeutschlandTicket) {
		return null
	}
	return withVoucher(fare, context.vouchers)
}

const operatorLegPrice = (leg: SummaryLeg, answers: TripAnswers): number | null => {
	if (operatorTripComparable(leg)) {
		return leg.operatorTrip?.price ?? null
	}
	const key = operatorStateKey(leg)
	const completion = answers.operatorCompletions[key]
	const selectedId = answers.selectedOperatorJourneys[key]
	if (completion?.kind !== 'ready' || !selectedId) {
		return null
	}
	const selected = completion.value.find(journey => journey.id === selectedId)
	return selected?.fare.kind === 'complete' ? selected.fare.total : null
}

/**
 * Each leg's price. A leg chosen at another operator costs THAT fare, not
 * DB's day price - summing the DB figure for a leg the traveller is not
 * buying from DB would state a total nobody pays.
 */
export const legPrices = (
	legs: SummaryLeg[],
	sellerChoices: Array<SellerLegChoice | null>,
	context: PriceContext,
): Array<number | null> => legs.map((leg, index) => leg.operatorTrip
	? operatorLegPrice(leg, context.answers)
	: dbLegPrice(leg, sellerChoices[index] ?? null, context))

export const sumPrices = (prices: Array<number | null>): number | null => {
	let total = 0
	for (const price of prices) {
		if (typeof price !== 'number') {
			return null
		}
		total += price
	}
	return total
}

/** A DB leg the Deutschlandticket carries end to end, by its own flag or by the check. */
const coveredByDeutschlandTicket = (leg: SummaryLeg, answers: TripAnswers): boolean => {
	const checked = answers.dticketFares[dticketStateKey(leg)]
	const flagged = leg.connection?.deutschlandTicketCovered === true &&
		canRetainDeutschlandTicketCoverage(leg.connection)
	return flagged || (checked?.kind === 'ready' && checked.value.covered && checked.value.price === 0)
}

export const totalCoveredByDeutschlandTicket = ({ total, legs, answers, allDeutschlandTicket }: {
	total: number | null
	legs: SummaryLeg[]
	answers: TripAnswers
	allDeutschlandTicket: boolean
}): boolean => {
	if (total !== 0 || !allDeutschlandTicket || legs.some(leg => leg.operatorTrip)) {
		return false
	}
	const dbLegs = legs.filter(leg => !leg.operatorTrip)
	return dbLegs.length > 0 && dbLegs.every(leg => coveredByDeutschlandTicket(leg, answers))
}

/** A leg whose D-Ticket fare is still open, so the total is the price without one. */
export const dticketUnchecked = ({ legs, answers, anyDeutschlandTicket, allDeutschlandTicket }: {
	legs: SummaryLeg[]
	answers: TripAnswers
	anyDeutschlandTicket: boolean
	allDeutschlandTicket: boolean
}): boolean => anyDeutschlandTicket && legs.some(leg => {
	const connection = leg.connection
	if (connection === null) {
		return false
	}
	const carried = allDeutschlandTicket && connection.deutschlandTicketCovered === true &&
		canRetainDeutschlandTicketCoverage(connection)
	return !carried && answers.dticketFares[dticketStateKey(leg)]?.kind !== 'ready'
})

/** A DB leg whose fare a voucher lowered - the total then says so. */
export const voucherApplied = (
	legs: SummaryLeg[],
	sellerChoices: Array<SellerLegChoice | null>,
	vouchers: Vouchers,
): boolean => legs.some((leg, index) => !leg.operatorTrip && sellerChoices[index] === null &&
	applyVoucher(safeDeutschlandTicketConnection(leg.connection)?.price ?? leg.dayPrice, vouchers) !== null)
