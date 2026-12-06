import { useMemo } from 'react'
import type { SellerQuoteRegistry } from '../lib/seller-registry.js'
import { sellerQuoteRequestForConnection } from '../lib/seller-request.js'
import type { useLegContext } from './TripSummaryLegContext.js'
import type { SummaryLeg } from './TripSummaryShared.js'

type SellerRequest = NonNullable<ReturnType<typeof sellerQuoteRequestForConnection>>
type SellerProviders = SellerQuoteRegistry['providers']

const blockCode = (provider: SellerProviders[number], request: SellerRequest): string => {
	try {
		return provider.blocks(request)?.code ?? 'route'
	} catch {
		return 'route'
	}
}

const sellerAccepts = (provider: SellerProviders[number], request: SellerRequest): boolean => {
	try {
		return provider.blocks(request) === null
	} catch {
		return false
	}
}

/*
 * Why no shop was asked, said on the row instead of hiding it (mydealz
 * 2026-09-08: two readers took a missing row for a check that failed).
 * The route is the usual reason; a party or class no shop can price is the
 * other.
 */
const sellersSkippedReason = (providers: SellerProviders, request: SellerRequest | null): string => {
	if (!request) {
		return 'nicht pr\u00fcfbar'
	}
	const codes = new Set(providers.map(provider => blockCode(provider, request)))
	if (codes.size === 1 && codes.has('route')) {
		return 'kein Shop verkauft diese Strecke'
	}
	if (codes.has('party')) {
		return 'kein Shop kann diese Reisenden berechnen'
	}
	if (codes.has('travel-class')) {
		return 'kein Shop verkauft diese Klasse'
	}
	return 'kein Shop passt zu dieser Fahrt'
}

/** Free facts about the shops on this leg, before any request. */
export const useSellerInputs = (
	leg: SummaryLeg,
	context: ReturnType<typeof useLegContext>,
	sellerRegistry: SellerQuoteRegistry,
) => {
	const { connection, effectiveOptions } = context
	const sellerRequest = useMemo(
		() => connection
			? sellerQuoteRequestForConnection(
				connection, leg.origin, leg.destination, effectiveOptions, sellerRegistry.aliases,
			)
			: null,
		[connection, leg.origin, leg.destination, effectiveOptions, sellerRegistry.aliases],
	)
	const canSellers = useMemo(
		() => sellerRequest !== null &&
			sellerRegistry.providers.some(provider => sellerAccepts(provider, sellerRequest)),
		[sellerRequest, sellerRegistry.providers],
	)
	/** Null when a shop was asked, or when this build has no shops. */
	const sellersSkipped = useMemo((): string | null => {
		if (canSellers || sellerRegistry.providers.length === 0 || connection === null) {
			return null
		}
		return sellersSkippedReason(sellerRegistry.providers, sellerRequest)
	}, [canSellers, connection, sellerRegistry.providers, sellerRequest])
	return { canSellers, sellersSkipped }
}
