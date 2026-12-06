import {
	quoteSellerProviders, rankSellerCoverage, rankSellerSavings,
	type SellerCoverageOffer, type SellerProviderResult, type SellerSavingEvidence,
} from './seller-compare.js'
import { createDbSellerReference, dbReferenceFareOffer } from './seller-db-reference.js'
import type { DbVoucher } from './voucher.js'
import type { EcbRateTable } from './seller-fx.js'
import type { SellerQuoteRegistry } from './seller-registry.js'
import { sellerQuoteRequestForConnection } from './seller-request.js'
import type { SellerFareQuote, SellerQuoteRequest } from './seller-quotes.js'
import type { Connection, FareOffer, FareOptions, Station } from './types.js'

export type SellerDbReferenceState = 'available' | 'unpriced' | 'unverified' | 'error'

/** One automatic, exact-itinerary comparison for an already selected connection. */
export interface SellerAuditOutcome {
	request: SellerQuoteRequest
	reference: SellerFareQuote | null
	referenceState: SellerDbReferenceState
	providerResults: SellerProviderResult[]
	savings: SellerSavingEvidence[]
	bestSaving: SellerSavingEvidence | null
	coverage: SellerCoverageOffer[]
	providerFailures: string[]
}

export interface RunSellerAuditOptions {
	connection: Connection
	origin: Station
	destination: Station
	options: FareOptions
	registry: SellerQuoteRegistry
	/** Loaded through the caller's shared DB request pool. */
	loadDbFares (): Promise<FareOffer[]>
	dbBookingHref: string
	/** Personal DB vouchers; the DB reference price is the post-voucher price. */
	vouchers?: readonly DbVoucher[]
	nowMs?: number
}

type DbFareResult =
	| { kind: 'success', offers: FareOffer[] }
	| { kind: 'unpriced' | 'unverified' | 'error' }

const dbFares = async (
	connection: Connection,
	load: () => Promise<FareOffer[]>,
): Promise<DbFareResult> => {
	if (connection.price === null || connection.hasPartialPrice) {
		return { kind: 'unpriced' }
	}
	if (!connection.refreshToken) {
		return { kind: 'unverified' }
	}
	try {
		return { kind: 'success', offers: await load() }
	} catch {
		return { kind: 'error' }
	}
}

const ratesFor = async (
	registry: SellerQuoteRegistry,
	results: readonly SellerProviderResult[],
): Promise<EcbRateTable | null> => {
	const needsRate = results.some(provider => provider.result.kind === 'success' &&
		provider.result.quotes.some(quote => quote.total.currency !== 'EUR'))
	if (!needsRate) {
		return null
	}
	try {
		const loaded = await registry.rates.rates()
		return loaded.kind === 'success' ? loaded.table : null
	} catch {
		return null
	}
}

/**
 * Compare every applicable seller as part of summary loading.
 *
 * A complete DB reference and every candidate must independently prove the
 * same itinerary, party and class with fully known fare conditions. Known
 * disadvantages stay attached to the saving so the UI can name them. If DB
 * has no complete fare, exact provider offers are coverage, never described as
 * a saving.
 */
export const runSellerAudit = async ({
	connection, origin, destination, options, registry, loadDbFares, dbBookingHref,
	vouchers = [], nowMs = Date.now(),
}: RunSellerAuditOptions): Promise<SellerAuditOutcome | null> => {
	const request = sellerQuoteRequestForConnection(
		connection, origin, destination, options, registry.aliases,
	)
	if (!request) {
		return null
	}
	const providers = registry.providers.filter(provider => provider.blocks(request) === null)
	if (providers.length === 0) {
		return null
	}

	const [providerResults, dbResult] = await Promise.all([
		quoteSellerProviders(providers, request),
		dbFares(connection, loadDbFares),
	])
	const rates = await ratesFor(registry, providerResults)

	let reference: SellerFareQuote | null = null
	let referenceState: SellerDbReferenceState = dbResult.kind === 'success'
		? 'unverified'
		: dbResult.kind
	if (dbResult.kind === 'success') {
		const offer = dbReferenceFareOffer(dbResult.offers, connection, options)
		if (offer) {
			reference = createDbSellerReference({
				request,
				offer,
				bookingHref: dbBookingHref,
				options,
				vouchers,
				operatorNames: connection.legs
					.map(leg => leg.operator ?? '')
					.filter(name => name.length > 0),
			})
			referenceState = 'available'
		} else {
			referenceState = 'unverified'
		}
	}

	const savings = reference
		? rankSellerSavings(request, reference, providerResults, rates, nowMs)
		: []
	const coverage = referenceState === 'unpriced'
		? rankSellerCoverage(request, providerResults, rates, nowMs)
		: []
	const providerFailures = providerResults
		.filter(provider => provider.result.kind === 'failure')
		.map(provider => provider.providerName)

	return {
		request,
		reference,
		referenceState,
		providerResults,
		savings,
		bestSaving: savings[0] ?? null,
		coverage,
		providerFailures,
	}
}
