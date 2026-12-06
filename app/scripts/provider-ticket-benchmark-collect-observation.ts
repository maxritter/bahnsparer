import type { ProviderBenchmarkObservation } from '../src/lib/provider-benchmark.js'
import type { SellerEuroApproximation } from '../src/lib/seller-fx.js'
import {
	isCompleteSellerFareQuote, sellerFareTermTradeoffs, sellerFareTermsAtLeastAsGood,
	sellerQuoteMatchesRequest,
	type SellerFareQuote, type SellerQuoteRequest,
} from '../src/lib/seller-quotes.js'
import type { Connection } from '../src/lib/types.js'
import { ecbFx, type SampledObservation } from './provider-benchmark-collect-shared.js'
import type { DbReference, ProviderPick, TicketQuoteContext } from './provider-ticket-benchmark-collect-quote.js'

type RequestLeg = SellerQuoteRequest['itinerary']['legs'][number]
type RequestStation = NonNullable<RequestLeg['origin']>

export interface CollectedTicketObservation extends SampledObservation {
	train: string
	dbError: string | null
	providerError: string | null
	fareName: string | null
	requestLegs: Array<{
		origin: { identifiers: readonly string[], displayName?: string } | null
		destination: { identifiers: readonly string[], displayName?: string } | null
		departure: string | null
		arrival: string | null
		trainCategory: string | null
		trainNumber: string | null
	}>
}

const stationSummary = (station: RequestStation | null) => station ? {
	identifiers: station.identifiers,
	...(station.displayName ? { displayName: station.displayName } : {}),
} : null

const requestLegSummary = (leg: RequestLeg) => ({
	origin: stationSummary(leg.origin),
	destination: stationSummary(leg.destination),
	departure: leg.departure,
	arrival: leg.arrival,
	trainCategory: leg.trainCategory,
	trainNumber: leg.trainNumber,
})

const termsAtLeastAsGood = (picked: SellerFareQuote, reference: SellerFareQuote | null): boolean =>
	reference ? sellerFareTermsAtLeastAsGood(reference.terms, picked.terms) : true

const pickedTerms = (picked: SellerFareQuote | null, reference: SellerFareQuote | null) => {
	if (!picked || !isCompleteSellerFareQuote(picked)) {
		return { complete: false, termsAtLeastAsGood: false, termTradeoffs: [] }
	}
	return {
		complete: true,
		termsAtLeastAsGood: termsAtLeastAsGood(picked, reference),
		termTradeoffs: reference ? sellerFareTermTradeoffs(reference.terms, picked.terms) ?? [] : [],
	}
}

const pickedCandidate = (
	picked: SellerFareQuote,
	converted: SellerEuroApproximation | null,
): ProviderBenchmarkObservation['candidate'] => ({
	amount: picked.total.amount,
	currency: picked.total.currency,
	approximateEur: picked.total.currency === 'EUR' ? picked.total.amount : converted?.approximateEur ?? null,
	...(converted ? ecbFx(converted.rate) : {}),
})

export interface TicketSample {
	id: string
	corridor: string
	connection: Connection
	request: SellerQuoteRequest
	train: string
	timeBand: string
}

/** Build the stored observation, converting a non-EUR pick with the ECB reference rate. */
export const ticketObservation = async (
	context: TicketQuoteContext,
	sample: TicketSample,
	reference: DbReference,
	pick: ProviderPick,
): Promise<CollectedTicketObservation> => {
	const { picked } = pick
	const converted = picked && picked.total.currency !== 'EUR'
		? await context.rates.toApproximateEur(picked.total) : null
	const exactMatch = picked ? sellerQuoteMatchesRequest(picked, sample.request) : false
	const terms = pickedTerms(picked, reference.reference)
	return {
		id: sample.id, kind: 'ticket', providerId: context.providerId, providerName: context.provider.name,
		corridor: sample.corridor,
		departure: sample.connection.departure, exactMatch,
		automaticBooking: picked?.booking.precision === 'fare',
		partyTotalComplete: terms.complete,
		itineraryComplete: terms.complete && exactMatch,
		termsKnown: terms.complete,
		termsAtLeastAsGood: terms.termsAtLeastAsGood,
		termTradeoffs: terms.termTradeoffs,
		referenceResult: reference.referenceResult,
		referenceEur: reference.reference?.total.amount ?? null,
		candidate: picked ? pickedCandidate(picked, converted) : null,
		providerResult: pick.providerResult, train: sample.train, timeBand: sample.timeBand,
		dbError: reference.dbError, providerError: pick.providerError,
		fareName: picked?.fareName ?? null,
		requestLegs: sample.request.itinerary.legs.map(requestLegSummary),
	}
}
