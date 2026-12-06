import {
	parseAutomatedSellerCheckoutLink, type AutomatedSellerCheckoutLeg, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import type { SellerBookingLink, SellerFareQuote, SellerQuoteRequest } from './seller-quotes.js'
import type { CdExactBookingContext, CdExactBookingLink, CdFareEvidence } from './seller-cd-types.js'
import { CD_SELLER_ID, CD_SELLER_NAME } from './seller-cd-values.js'

type RequestLeg = SellerQuoteRequest['itinerary']['legs'][number]

const providerId = (identifiers: readonly string[]): string | null => {
	const value = identifiers.find(identifier => identifier.startsWith(`${CD_SELLER_ID}:`))
		?.slice(`${CD_SELLER_ID}:`.length).trim()
	return value && /^\d{7}$/.test(value) ? value : null
}

const normalizedTrain = (value: string): string => value.toLowerCase().replaceAll(/[^a-z0-9]/g, '')

const stateMatchesEnds = (state: AutomatedSellerCheckoutState, request: SellerQuoteRequest): boolean => {
	const originId = providerId(request.origin.identifiers)
	const destinationId = providerId(request.destination.identifiers)
	return originId !== null && destinationId !== null &&
		state.originId === originId && state.destinationId === destinationId
}

const stateMatchesFare = (state: AutomatedSellerCheckoutState, context: CdExactBookingContext): boolean =>
	state.isoDay === context.request.isoDay && state.travelClass === context.request.travelClass &&
	state.fareId === context.fare.fareId && state.fareName === context.fare.fareName

type LegSchedule = Pick<AutomatedSellerCheckoutLeg, 'departure' | 'arrival' | 'trainCategory' | 'trainNumber'>

const stateLegScheduleMatches = (stateLeg: AutomatedSellerCheckoutLeg, schedule: LegSchedule): boolean =>
	stateLeg.departure === schedule.departure && stateLeg.arrival === schedule.arrival &&
	normalizedTrain(stateLeg.trainCategory) === normalizedTrain(schedule.trainCategory) &&
	stateLeg.trainNumber === schedule.trainNumber

const stateLegMatches = (stateLeg: AutomatedSellerCheckoutLeg, leg: RequestLeg | undefined): boolean => {
	if (!leg?.origin || !leg.destination) {
		return false
	}
	const { departure, arrival, trainCategory, trainNumber } = leg
	if (!departure || !arrival || !trainCategory || !trainNumber) {
		return false
	}
	const stationsMatch = stateLeg.originId === providerId(leg.origin.identifiers) &&
		stateLeg.destinationId === providerId(leg.destination.identifiers)
	return stationsMatch && stateLegScheduleMatches(stateLeg, { departure, arrival, trainCategory, trainNumber })
}

/** Accept only a one-use CD WebView handoff that reproduces this exact fare and itinerary. */
export const cdExactBooking = (
	booking: CdExactBookingLink | null,
	context: CdExactBookingContext,
): booking is CdExactBookingLink => {
	if (booking?.precision !== 'fare' || booking.automation !== 'same-origin-webview') {
		return false
	}
	const state = parseAutomatedSellerCheckoutLink(booking.href)
	const legs = context.request.itinerary.legs.filter(leg => leg.mode !== 'walking')
	if (!state?.handoffToken || state.providerId !== CD_SELLER_ID || state.legs.length !== legs.length) {
		return false
	}
	if (!stateMatchesEnds(state, context.request) || !stateMatchesFare(state, context)) {
		return false
	}
	return state.legs.every((stateLeg, index) => stateLegMatches(stateLeg, legs[index]))
}

export const cdFareEvidenceIsComplete = (fare: CdFareEvidence | null): fare is CdFareEvidence =>
	fare !== null &&
	fare.fareId.trim().length > 0 &&
	fare.fareName.trim().length > 0 &&
	fare.operators.every(operator => operator.id.trim().length > 0 && operator.name.trim().length > 0)

export const cdQuote = (
	context: CdExactBookingContext,
	booking: SellerBookingLink,
): SellerFareQuote => ({
	id: `${CD_SELLER_ID}-${context.connectionId}-${context.fare.fareId}`,
	providerId: CD_SELLER_ID,
	seller: { id: CD_SELLER_ID, name: CD_SELLER_NAME },
	operators: [...context.fare.operators],
	fareName: context.fare.fareName,
	quotedFor: {
		origin: context.request.origin,
		destination: context.request.destination,
		isoDay: context.request.isoDay,
		travelClass: context.request.travelClass,
	},
	itinerary: context.itinerary,
	total: { amount: context.priceHellers / 100, currency: 'CZK' },
	completeness: {
		partyTotal: 'complete',
		itinerary: 'complete',
		requiredFees: context.fare.requiredFees,
		requiredAddOns: context.fare.requiredAddOns,
	},
	terms: context.fare.terms,
	discounts: {
		bahnCard: 'not-applicable',
		deutschlandTicket: 'not-applicable',
	},
	booking,
})
