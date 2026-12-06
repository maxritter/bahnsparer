import {
	quoteSellerProviders, rankSellerCoverage,
	type SellerCoverageOffer, type SellerProviderResult,
} from './seller-compare.js'
import type { EcbRateTable } from './seller-fx.js'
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

/** A provider cannot answer on behalf of another registered seller. */
const keepOwnQuotes = (results: SellerProviderResult[]): void => {
	for (const result of results) {
		if (result.result.kind === 'success') {
			result.result.quotes = result.result.quotes.filter(quote =>
				quote.providerId === result.providerId)
		}
	}
}

const quotesForeignCurrency = (result: SellerProviderResult): boolean =>
	result.result.kind === 'success' && result.result.quotes.some(quote => quote.total.currency !== 'EUR')

const hasPositiveEur = (offer: SellerCoverageOffer): boolean =>
	offer.approximateEur !== null && Number.isFinite(offer.approximateEur) && offer.approximateEur > 0

/** Failed providers, plus those whose foreign-currency quotes could not be converted. */
const sellerFailures = (
	request: SellerQuoteRequest,
	results: SellerProviderResult[],
	table: EcbRateTable | null,
	now: () => number,
): string[] => {
	const failures = results.filter(result => result.result.kind === 'failure').map(result => result.providerName)
	for (const result of results.filter(quotesForeignCurrency)) {
		const priced = rankSellerCoverage(request, [result], table, now())
		if (priced.some(offer => offer.approximateEur === null)) {
			failures.push(result.providerName)
		}
	}
	return failures
}

const offerOf = (best: SellerCoverageOffer | undefined, request: SellerQuoteRequest): SplitSellerOffer | null => {
	if (best === undefined) {
		return null
	}
	if (best.approximateEur === null) {
		return null
	}
	return {
		quote: best.quote, request, price: best.approximateEur,
		approximate: best.quote.total.currency !== 'EUR',
	}
}

/** Exact segment prices use the same registered, individually enabled ticket sellers. */
export const createSplitSellerResolver = (
	registry: SellerQuoteRegistry,
	now: () => number = Date.now,
): SplitSellerResolver => async ({ connection, origin, destination, options }) => {
	const request = sellerQuoteRequestForConnection(connection, origin, destination, options, registry.aliases)
	if (!request) {
		return { offer: null, failures: [] }
	}
	const results = await quoteSellerProviders(registry.providers, request)
	keepOwnQuotes(results)
	const needsRates = results.some(quotesForeignCurrency)
	const rates = needsRates ? await registry.rates.rates().catch(() => null) : null
	const table = rates?.kind === 'success' ? rates.table : null
	const best = rankSellerCoverage(request, results, table, now()).find(hasPositiveEur)
	return {
		offer: offerOf(best, request),
		failures: sellerFailures(request, results, table, now),
	}
}

/** The same native-currency total, to the cent. */
const sameNativePrice = (quote: SellerFareQuote, selected: SplitSellerOffer): boolean =>
	quote.total.currency === selected.quote.total.currency &&
	Math.abs(quote.total.amount - selected.quote.total.amount) < 0.005

/** The refreshed quote is the same fare at the same native-currency price. */
const sameSelectedFare = (quote: SellerFareQuote, selected: SplitSellerOffer): boolean =>
	quote.providerId === selected.quote.providerId &&
	quote.booking.precision === 'fare' && quote.fareName === selected.quote.fareName &&
	sameNativePrice(quote, selected)

const reopensSelection = (quote: SellerFareQuote, selected: SplitSellerOffer): boolean =>
	isCompleteSellerFareQuote(quote) && sellerQuoteMatchesRequest(quote, selected.request) &&
	sameSelectedFare(quote, selected) &&
	sellerFareTermsEquivalent(quote.terms, selected.quote.terms)

/** Reopen the same segment, party, class, fare conditions and native-currency price. */
export const refreshSplitSellerBooking = async (
	registry: SellerQuoteRegistry,
	selected: SplitSellerOffer,
): Promise<string | null> => {
	const provider = registry.providers.find(provider => provider.id === selected.quote.providerId)
	if (provider?.blocks(selected.request) !== null) {
		return null
	}
	try {
		const result = await provider.quotes(selected.request)
		if (result.kind !== 'success') {
			return null
		}
		const refreshed = result.quotes.find(quote => reopensSelection(quote, selected))
		return refreshed?.booking.href ?? null
	} catch {
		return null
	}
}
