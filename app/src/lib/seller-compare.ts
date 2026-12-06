import {
	isCompleteSellerFareQuote, sellerFareTermTradeoffs, sellerQuoteMatchesRequest,
	type SellerFareQuote, type SellerQuoteProvider, type SellerQuoteRequest,
	type SellerQuoteResult, type SellerFareTradeoff,
} from './seller-quotes.js'
import {
	compareEurReferenceToSeller, convertSellerMoneyToEur,
	type EcbRateTable, type SellerFxAppliedRate,
} from './seller-fx.js'

/** One provider's independently resolved result. */
export interface SellerProviderResult {
	providerId: string
	providerName: string
	result: SellerQuoteResult
}

/** Exact or ECB-normalized proof that one alternative offer costs less. */
export interface SellerSavingEvidence {
	quote: SellerFareQuote
	reference: SellerFareQuote
	savingEur: number
	percent: number
	approximate: boolean
	rate: SellerFxAppliedRate | null
	cardOrIssuerFxFeesExcluded: boolean
	/** Known disadvantages against DB; empty means equal or better conditions. */
	tradeoffs: SellerFareTradeoff[]
}

/** A complete quote usable when the reference seller has no complete fare. */
export interface SellerCoverageOffer {
	quote: SellerFareQuote
	approximateEur: number | null
	rate: SellerFxAppliedRate | null
	cardOrIssuerFxFeesExcluded: boolean
}

/** Ask supporting sellers without letting one failure hide another. */
export const quoteSellerProviders = async (
	providers: readonly SellerQuoteProvider[],
	request: SellerQuoteRequest,
): Promise<SellerProviderResult[]> => Promise.all(providers.map(async provider => {
	const blocker = provider.blocks(request)
	if (blocker !== null) {
		return {
			providerId: provider.id,
			providerName: provider.name,
			result: { kind: 'success' as const, quotes: [] },
		}
	}
	try {
		return {
			providerId: provider.id,
			providerName: provider.name,
			result: await provider.quotes(request),
		}
	} catch (error) {
		return {
			providerId: provider.id,
			providerName: provider.name,
			result: {
				kind: 'failure' as const,
				failure: {
					code: 'network' as const,
					retryable: true,
					message: error instanceof Error ? error.message : null,
				},
			},
		}
	}
}))

const usable = (request: SellerQuoteRequest, quote: SellerFareQuote): boolean =>
	isCompleteSellerFareQuote(quote) && sellerQuoteMatchesRequest(quote, request)

/** A quoted price is useful to the traveller only when one click restores its exact fare. */
const actionable = (request: SellerQuoteRequest, quote: SellerFareQuote): boolean =>
	usable(request, quote) && quote.booking.precision === 'fare'

const positive = (value: number): boolean => Number.isFinite(value) && value > 0.005

const exactEurSaving = (
	reference: SellerFareQuote,
	candidate: SellerFareQuote,
	tradeoffs: SellerFareTradeoff[],
): SellerSavingEvidence | null => {
	const savingEur = reference.total.amount - candidate.total.amount
	if (!positive(savingEur) || reference.total.amount <= 0) {
		return null
	}
	return {
		quote: candidate,
		reference,
		savingEur,
		percent: (savingEur / reference.total.amount) * 100,
		approximate: false,
		rate: null,
		cardOrIssuerFxFeesExcluded: false,
		tradeoffs,
	}
}

const convertedSaving = (
	reference: SellerFareQuote,
	candidate: SellerFareQuote,
	tradeoffs: SellerFareTradeoff[],
	rates: EcbRateTable | null,
	nowMs: number,
): SellerSavingEvidence | null => {
	const comparison = compareEurReferenceToSeller(
		reference.total.amount, candidate.total, rates, nowMs,
	)
	return comparison ? {
		quote: candidate,
		reference,
		savingEur: comparison.beforeCardFee,
		percent: comparison.percent,
		approximate: true,
		rate: comparison.rate,
		cardOrIssuerFxFeesExcluded: true,
		tradeoffs,
	} : null
}

const comparable = (
	request: SellerQuoteRequest,
	reference: SellerFareQuote,
	candidate: SellerFareQuote,
): boolean =>
	usable(request, reference) && actionable(request, candidate) && reference.total.currency === 'EUR'

/** Compare one alternative with an exact EUR reference and retain every known fare trade-off. */
export const sellerSavingEvidence = (
	request: SellerQuoteRequest,
	reference: SellerFareQuote,
	candidate: SellerFareQuote,
	rates: EcbRateTable | null,
	nowMs: number,
): SellerSavingEvidence | null => {
	if (!comparable(request, reference, candidate)) {
		return null
	}
	const tradeoffs = sellerFareTermTradeoffs(reference.terms, candidate.terms)
	if (tradeoffs === null) {
		return null
	}
	if (candidate.total.currency === 'EUR') {
		return exactEurSaving(reference, candidate, tradeoffs)
	}
	return convertedSaving(reference, candidate, tradeoffs, rates, nowMs)
}

/** Rank only proven positive alternatives; the largest euro saving comes first. */
export const rankSellerSavings = (
	request: SellerQuoteRequest,
	reference: SellerFareQuote,
	results: readonly SellerProviderResult[],
	rates: EcbRateTable | null,
	nowMs: number,
): SellerSavingEvidence[] => results
	.flatMap(provider => provider.result.kind === 'success' ? provider.result.quotes : [])
	.map(quote => sellerSavingEvidence(request, reference, quote, rates, nowMs))
	.filter((evidence): evidence is SellerSavingEvidence => evidence !== null)
	.sort((left, right) => right.savingEur - left.savingEur)

/** Rank complete provider coverage when DB has no complete price; no saving is claimed. */
export const rankSellerCoverage = (
	request: SellerQuoteRequest,
	results: readonly SellerProviderResult[],
	rates: EcbRateTable | null,
	nowMs: number,
): SellerCoverageOffer[] => results
	.flatMap(provider => provider.result.kind === 'success' ? provider.result.quotes : [])
	.filter(quote => actionable(request, quote))
	.map(quote => {
		if (quote.total.currency === 'EUR') {
			return {
				quote,
				approximateEur: quote.total.amount,
				rate: null,
				cardOrIssuerFxFeesExcluded: false,
			}
		}
		const converted = convertSellerMoneyToEur(quote.total, rates, nowMs)
		return {
			quote,
			approximateEur: converted?.approximateEur ?? null,
			rate: converted?.rate ?? null,
			cardOrIssuerFxFeesExcluded: converted !== null,
		}
	})
	.sort((left, right) => (left.approximateEur ?? Infinity) - (right.approximateEur ?? Infinity))
