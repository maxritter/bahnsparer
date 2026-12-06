import type { DbApi } from '../src/lib/db-api.js'
import type { ProviderBenchmarkObservation } from '../src/lib/provider-benchmark.js'
import { createDbSellerReference, dbReferenceFareOffer } from '../src/lib/seller-db-reference.js'
import type { EcbRateProvider } from '../src/lib/seller-fx.js'
import {
	isCompleteSellerFareQuote, sellerQuoteMatchesRequest,
	type SellerFareQuote, type SellerQuoteProvider, type SellerQuoteRequest, type SellerQuoteResult,
} from '../src/lib/seller-quotes.js'
import type { RequestPool } from '../src/lib/throttle.js'
import type { Connection, FareOptions } from '../src/lib/types.js'
import { cleanError } from './provider-benchmark-collect-shared.js'
import { quoteWithRetries } from './provider-ticket-benchmark-collect-providers.js'

export interface DbReference {
	reference: SellerFareQuote | null
	referenceResult: ProviderBenchmarkObservation['referenceResult']
	dbError: string | null
}

export interface ProviderPick {
	providerResult: ProviderBenchmarkObservation['providerResult']
	providerError: string | null
	picked: SellerFareQuote | null
}

export interface TicketQuoteContext {
	providerId: string
	db: DbApi
	dbPool: RequestPool
	provider: SellerQuoteProvider
	rates: EcbRateProvider
	options: FareOptions
}

const verifiedQuote = (quote: SellerFareQuote | null, request: SellerQuoteRequest): quote is SellerFareQuote =>
	quote !== null && isCompleteSellerFareQuote(quote) && sellerQuoteMatchesRequest(quote, request)

const pricedReference = async (
	context: TicketQuoteContext,
	connection: Connection,
	request: SellerQuoteRequest,
	refreshToken: string,
): Promise<DbReference> => {
	const { db, dbPool, options } = context
	try {
		const offers = await dbPool.run(() => db.fareLadder(refreshToken, connection.departure, options))
		const offer = dbReferenceFareOffer(offers, connection, options)
		const candidate = offer ? createDbSellerReference({
			request, offer, bookingHref: 'https://int.bahn.de/', options,
			operatorNames: connection.legs.map(leg => leg.operator ?? '').filter(Boolean),
		}) : null
		if (verifiedQuote(candidate, request)) {
			return { reference: candidate, referenceResult: 'priced', dbError: null }
		}
		return { reference: null, referenceResult: 'error', dbError: 'DB fare could not be verified' }
	} catch (error) {
		return { reference: null, referenceResult: 'error', dbError: cleanError(error) }
	}
}

/** DB reference fare for a connection that DB priced completely in the journey list. */
export const dbReference = async (
	context: TicketQuoteContext,
	connection: Connection,
	request: SellerQuoteRequest,
): Promise<DbReference> => {
	if (connection.price === null || connection.hasPartialPrice) {
		return { reference: null, referenceResult: 'unavailable', dbError: null }
	}
	if (!connection.refreshToken) {
		return { reference: null, referenceResult: 'error', dbError: 'DB fare refresh token missing' }
	}
	return pricedReference(context, connection, request, connection.refreshToken)
}

/** Prefer complete, matching quotes with an exact fare link, then any complete match, then all quotes. */
const quoteChoices = (quotes: readonly SellerFareQuote[], request: SellerQuoteRequest): readonly SellerFareQuote[] => {
	const complete = quotes.filter(quote => verifiedQuote(quote, request))
	const actionable = complete.filter(quote => quote.booking.precision === 'fare')
	if (actionable.length > 0) {
		return actionable
	}
	return complete.length > 0 ? complete : quotes
}

const approximateEuro = async (rates: EcbRateProvider, quote: SellerFareQuote): Promise<number> => {
	if (quote.total.currency === 'EUR') {
		return quote.total.amount
	}
	return (await rates.toApproximateEur(quote.total))?.approximateEur ?? Infinity
}

const cheapestChoice = async (
	rates: EcbRateProvider,
	quotes: readonly SellerFareQuote[],
	request: SellerQuoteRequest,
): Promise<SellerFareQuote | null> => {
	const priced = await Promise.all(quoteChoices(quotes, request).map(async quote => ({
		quote,
		euro: await approximateEuro(rates, quote),
	})))
	return priced.sort((left, right) => left.euro - right.euro)[0]?.quote ?? null
}

const pickFromResult = async (
	context: TicketQuoteContext,
	result: SellerQuoteResult,
	request: SellerQuoteRequest,
): Promise<ProviderPick> => {
	if (result.kind === 'failure') {
		return {
			providerResult: 'error',
			providerError: `${result.failure.code}:${result.failure.message ?? ''}`,
			picked: null,
		}
	}
	if (result.quotes.length === 0) {
		return { providerResult: 'unavailable', providerError: null, picked: null }
	}
	// A priced answer stays priced even when choosing among its quotes fails.
	try {
		return {
			providerResult: 'priced',
			providerError: null,
			picked: await cheapestChoice(context.rates, result.quotes, request),
		}
	} catch (error) {
		return { providerResult: 'priced', providerError: cleanError(error), picked: null }
	}
}

/** Ask the provider unless it blocks the request up front; a blocker counts as a priced non-match. */
export const providerPick = async (
	context: TicketQuoteContext,
	request: SellerQuoteRequest,
): Promise<ProviderPick> => {
	const blocker = context.provider.blocks(request)
	if (blocker) {
		return { providerResult: 'priced', providerError: `blocked:${blocker.code}`, picked: null }
	}
	try {
		return await pickFromResult(context, await quoteWithRetries(context.provider, request), request)
	} catch (error) {
		return { providerResult: 'error', providerError: cleanError(error), picked: null }
	}
}
