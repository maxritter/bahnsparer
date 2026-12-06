import { applyVoucher } from '../lib/voucher.js'
import { allTravellersHaveDeutschlandTicket, hasDeutschlandTicket, type FareOptions } from '../lib/types.js'
import { mixedBookingClass, mixedBookingStations, returnsTooEarly } from './TripSummaryLinks.js'
import { partySummary, type PayFacts } from './TripSummaryPay.js'
import { operatorTripComparable, type SummaryLeg } from './TripSummaryShared.js'
import {
	dticketUnchecked, legPrices, sumPrices, totalCoveredByDeutschlandTicket, voucherApplied,
	type SellerLegChoice, type TripAnswers,
} from './TripSummaryTotals.js'

type Vouchers = Parameters<typeof applyVoucher>[1]

/** Who holds a Deutschlandticket: anybody, everybody, or only some. */
export const deutschlandTicketHolders = (options: FareOptions) => {
	const any = hasDeutschlandTicket(options.travellers)
	const all = allTravellersHaveDeutschlandTicket(options.travellers)
	return { any, all, mixed: any && !all }
}

const bookedInFirstClass = (legs: SummaryLeg[], options: FareOptions): boolean =>
	legs.some(leg => leg.connection?.firstClass === true) ||
	(legs.every(leg => !leg.connection) && options.firstClass)

/** An operator leg that does not run between the leg's stations needs DB connectors around it. */
const needsConnectors = (leg: SummaryLeg): boolean => leg.operatorTrip !== undefined && !operatorTripComparable(leg)

/** The total, its caveats and the booking shape of the whole trip. */
export const tripFacts = ({ legs, options, answers, sellerChoices, vouchers, nights }: {
	legs: SummaryLeg[]
	options: FareOptions
	answers: TripAnswers
	sellerChoices: Array<SellerLegChoice | null>
	vouchers: Vouchers
	nights: number | null
}) => {
	const roundTrip = legs.length > 1
	const holders = deutschlandTicketHolders(options)
	const prices = legPrices(legs, sellerChoices, {
		answers, vouchers, anyDeutschlandTicket: holders.any, allDeutschlandTicket: holders.all,
	})
	const total = sumPrices(prices)
	const operatorLegs = legs.filter(leg => leg.operatorTrip)
	const hasSellerChoice = legs.some((leg, index) => !leg.operatorTrip && sellerChoices[index] !== null)
	const operatorNeedsConnectors = legs.some(needsConnectors)
	const mixedStations = mixedBookingStations(legs)
	const mixedClasses = mixedBookingClass(legs)
	const separateBookings = hasSellerChoice || mixedStations || mixedClasses
	const pay: PayFacts = {
		totalApproximate: sellerChoices.some(choice => choice?.approximate === true) ||
			legs.some(leg => leg.operatorTrip?.priceApproximation !== undefined),
		dticketUnchecked: dticketUnchecked({
			legs, answers, anyDeutschlandTicket: holders.any, allDeutschlandTicket: holders.all,
		}),
		// A partial fare covers part of the route, so a sum containing one is not
		// what the trip costs. Measured on Berlin -> Muenchen via Leipzig: a 39,99
		// EUR partial against a 63,99 EUR through fare. Presenting the first as the
		// total is how a fare app quietly lies, so the figure is labelled instead of
		// dropped - the traveller still needs to see what DB is selling.
		partial: legs.some((leg, index) =>
			leg.connection?.hasPartialPrice === true && sellerChoices[index] === null),
		incompleteOperator: operatorNeedsConnectors &&
			legs.some((leg, index) => leg.operatorTrip !== undefined && prices[index] === null),
		mixedDeutschlandTicket: holders.mixed,
		totalCoveredByDeutschlandTicket: totalCoveredByDeutschlandTicket({
			total, legs, answers, allDeutschlandTicket: holders.all,
		}),
	}
	return {
		total,
		pay,
		party: partySummary({
			options, mixedClasses, bookedFirstClass: bookedInFirstClass(legs, options), roundTrip, nights,
		}),
		voucherApplied: voucherApplied(legs, sellerChoices, vouchers),
		tooEarly: returnsTooEarly(legs),
		mixedStations,
		mixedClasses,
		operatorNeedsConnectors,
		bookedElsewhere: operatorLegs.length > 0 || hasSellerChoice,
		/** Only when DB still sells both legs as one purchase; see `.trip-booking`. */
		combinedDbBooking: operatorLegs.length === 0 && roundTrip && !separateBookings,
	}
}
