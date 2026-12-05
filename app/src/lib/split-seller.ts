import { quoteSellerProviders, rankSellerCoverage } from './seller-compare.js'
import type { SellerQuoteRegistry } from './seller-registry.js'
import { sellerQuoteRequestForConnection } from './seller-request.js'
import {
	isCompleteSellerFareQuote, sellerFareTermsEquivalent, sellerQuoteMatchesRequest,
	type SellerFareQuote, type SellerQuoteRequest,
} from './seller-quotes.js'
import type { Connection, FareOptions, Station } from './types.js'

export interface SplitSellerOffer {
	quote: SellerFareQuote
	request: SellerQuoteRequest
	price: number
	approximate: boolean
}

export interface SplitSellerContext {
	connection: Connection
	origin: Station
	destination: Station
	options: FareOptions
}

export type SplitSellerResolver = (context: SplitSellerContext) => Promise<{
	offer: SplitSellerOffer | null
	failures: string[]
}>

/** Exact segment prices use the same registered, individually enabled ticket sellers. */
export const createSplitSellerResolver = (
	registry: SellerQuoteRegistry,
	now: () => number = Date.now,
): SplitSellerResolver => async ({ connection, origin, destination, options }) => {
	const request = sellerQuoteRequestForConnection(connection, origin, destination, options, registry.aliases)
	if (!request) return { offer: null, failures: [] }
	const results = await quoteSellerProviders(registry.providers, request)
	// A provider cannot answer on behalf of another registered seller.
	for (const result of results) {
		if (result.result.kind === 'success') result.result.quotes = result.result.quotes.filter(quote =>
			quote.providerId === result.providerId)
	}
	const needsRates = results.some(result => result.result.kind === 'success' &&
		result.result.quotes.some(quote => quote.total.currency !== 'EUR'))
	const rates = needsRates ? await registry.rates.rates().catch(() => null) : null
	const best = rankSellerCoverage(request, results, rates?.kind === 'success' ? rates.table : null, now())
		.find(offer => offer.approximateEur !== null && Number.isFinite(offer.approximateEur) && offer.approximateEur > 0)
	const failures = results.filter(result => result.result.kind === 'failure').map(result => result.providerName)
	for (const result of results) {
		if (result.result.kind !== 'success' || !result.result.quotes.some(quote => quote.total.currency !== 'EUR')) continue
		const priced = rankSellerCoverage(request, [result], rates?.kind === 'success' ? rates.table : null, now())
		if (priced.some(offer => offer.approximateEur === null)) failures.push(result.providerName)
	}
	return {
		offer: best && best.approximateEur !== null ? {
			quote: best.quote, request, price: best.approximateEur,
			approximate: best.quote.total.currency !== 'EUR',
		} : null,
		failures,
	}
}

/** Reopen the same segment, party, class, fare conditions and native-currency price. */
export const refreshSplitSellerBooking = async (
	registry: SellerQuoteRegistry,
	selected: SplitSellerOffer,
): Promise<string | null> => {
	const provider = registry.providers.find(provider => provider.id === selected.quote.providerId)
	if (!provider || provider.blocks(selected.request) !== null) return null
	try {
		const result = await provider.quotes(selected.request)
		if (result.kind !== 'success') return null
		const refreshed = result.quotes.find(quote =>
			quote.providerId === selected.quote.providerId &&
			isCompleteSellerFareQuote(quote) && sellerQuoteMatchesRequest(quote, selected.request) &&
			quote.booking.precision === 'fare' && quote.fareName === selected.quote.fareName &&
			quote.total.currency === selected.quote.total.currency &&
			Math.abs(quote.total.amount - selected.quote.total.amount) < 0.005 &&
			sellerFareTermsEquivalent(quote.terms, selected.quote.terms))
		return refreshed?.booking.href ?? null
	} catch {
		return null
	}
}
