import type { SellerStationIdentity } from './seller-match.js'
import type {
	SellerFareQuote, SellerFareTerms, SellerProviderFailure,
	SellerQuoteProvider, SellerQuoteRequest, SellerQuoteResult, SellerTravelClass,
} from './seller-quotes.js'
import type { TransportRequest, TransportResponse } from './types.js'
import {
	exactBooking, exactProposal, sncfFareIdentity, sncfLinkFareName,
} from './seller-sncf-booking.js'
import { preparedInput } from './seller-sncf-input.js'
import { failure, normalizedTrain } from './seller-sncf-json.js'
import { SNCF_SELLER_ID } from './seller-sncf-values.js'

export {
	SNCF_CONNECT_ITINERARIES_ENDPOINT, SNCF_CONNECT_PUBLIC_BFF_KEY, SNCF_SELLER_ID,
} from './seller-sncf-values.js'
export { sncfTrainCategoriesEquivalent } from './seller-sncf-json.js'
export { sncfFareIdentity, sncfLinkFareName } from './seller-sncf-booking.js'
export { createSncfConnectBffSource } from './seller-sncf-bff.js'

/** One exact SNCF Connect station identity used by the BFF and official form. */
export interface SncfStationRecord {
	id: string
	searchLabel: string
	resultLabel: string
}

/** Current public SNCF Connect itinerary request, kept typed for checkout replay. */
export interface SncfConnectItineraryRequest {
	schedule: {
		outward: { date: string, arrivalAt: false }
	}
	mainJourney: {
		origin: { label: string, id: string, codes: readonly [], geolocation: false }
		destination: { label: string, id: string, codes: readonly [], geolocation: false }
	}
	passengers: readonly [{
		id: string
		typology: 'ADULT'
		age: number
		withoutSeatAssignment: false
		hasDisability: false
		hasWheelchair: false
		discountCards: readonly []
	}]
	pets: readonly []
	itineraryId: string
	forceDisplayResults: false
	trainExpected: true
	wishBike: false
	strictMode: false
	directJourney: false
	transporterLabels: readonly []
	metadataY: Readonly<Record<string, never>>
	userNavigation: readonly ['IS_NOT_BUSINESS']
	branch: 'SHOP'
}

/** Query shared by the current BFF and a future credentialed official API. */
export interface SncfSearchInput {
	request: SellerQuoteRequest
	origin: SncfStationRecord
	destination: SncfStationRecord
}

export interface SncfNormalizedLeg {
	originLabel: string
	destinationLabel: string
	departureDay: string
	departureTime: string
	arrivalDay: string
	arrivalTime: string
	trainCategory: string
	trainNumber: string
}

export interface SncfNormalizedFare {
	offerId: string
	fareName: string
	amountEur: number
	travelClass: SellerTravelClass
	terms: SellerFareTerms
	uiFlexibility: 'conditional' | 'free' | 'none'
}

export type SncfClassAvailability = 'complete' | 'none' | 'invalid'

export interface SncfNormalizedProposal {
	proposalId: string
	travelId: string
	partyCount: number
	bookable: boolean
	legs: readonly SncfNormalizedLeg[]
	fares: readonly SncfNormalizedFare[]
	availability: Record<SellerTravelClass, SncfClassAvailability>
}

/** Replay evidence is public search state, never a cookie, credential or challenge token. */
export type SncfSearchEvidence =
	| { kind: 'connect-bff', request: SncfConnectItineraryRequest }
	| { kind: 'partner-osdm', reference: string }

export type SncfSearchResult =
	| {
		kind: 'success'
		proposals: readonly SncfNormalizedProposal[]
		evidence: SncfSearchEvidence
	}
	| { kind: 'failure', failure: SellerProviderFailure }

/** Normalized official API boundary; a credentialed OSDM source can replace the BFF. */
export interface SncfOfferSource {
	readonly kind: 'connect-bff' | 'partner-osdm'
	search (input: SncfSearchInput): Promise<SncfSearchResult>
}

/** A cookie/fingerprint-bound SNCF BFF session owned by the platform layer. */
export interface SncfApiSession {
	readonly mode: 'fingerprinted-direct' | 'same-origin-browser'
	readonly expiresAt?: number
	request (request: TransportRequest): Promise<TransportResponse>
	close (): Promise<void>
}

/**
 * Creates a session after the platform has completed current DataDome telemetry.
 * The seller deliberately neither knows nor stores cookies or synthetic telemetry.
 */
export interface SncfApiSessionFactory {
	createSession (): Promise<SncfApiSession>
}

export interface SncfConnectBffSourceOptions {
	sessions: SncfApiSessionFactory
	randomUuid?: () => string
	now?: () => number
	sessionTtlMs?: number
}

/** A fare-bound checkout prepared by a trusted local SNCF flow. */
export interface SncfExactBookingLink {
	href: string
	precision: 'fare'
	automation: 'same-origin-webview'
}

export interface SncfExactBookingContext {
	request: SellerQuoteRequest
	origin: SncfStationRecord
	destination: SncfStationRecord
	evidence: SncfSearchEvidence
	proposal: SncfNormalizedProposal
	fare: SncfNormalizedFare
	fareId: string
	linkFareName: string
}

export type SncfExactBookingResolver = (
	context: SncfExactBookingContext,
) => Promise<SncfExactBookingLink | null>

export interface SncfSellerProviderOptions {
	source: SncfOfferSource
	resolveRequestStation (station: SellerStationIdentity): SncfStationRecord | null
	resolveReturnedStation (label: string): SellerStationIdentity | null
	resolveExactBooking: SncfExactBookingResolver
}

const noQuotes = (): SellerQuoteResult => ({ kind: 'success', quotes: [] })

const operatorFor = (category: string): { id: string, name: string } => {
	const normalized = normalizedTrain(category)
	if (normalized === 'ice') {
		return { id: 'db-fernverkehr', name: 'DB Fernverkehr' }
	}
	if (normalized.includes('tgv')) {
		return { id: 'sncf-voyageurs', name: 'SNCF Voyageurs' }
	}
	return { id: `sncf-train-${normalized || 'unknown'}`, name: category }
}

const quoteFrom = (
	request: SellerQuoteRequest,
	proposal: SncfNormalizedProposal,
	fare: SncfNormalizedFare,
	booking: SncfExactBookingLink,
): SellerFareQuote => ({
	id: `${SNCF_SELLER_ID}-${sncfFareIdentity(proposal, fare)}`,
	providerId: SNCF_SELLER_ID,
	seller: { id: SNCF_SELLER_ID, name: 'SNCF Connect' },
	operators: [operatorFor(proposal.legs[0]?.trainCategory ?? 'Train')],
	fareName: fare.fareName,
	quotedFor: {
		origin: request.origin,
		destination: request.destination,
		isoDay: request.isoDay,
		travelClass: request.travelClass,
	},
	itinerary: request.itinerary,
	total: { amount: fare.amountEur, currency: 'EUR' },
	completeness: {
		partyTotal: 'complete',
		itinerary: 'complete',
		requiredFees: 'included',
		requiredAddOns: 'included',
	},
	terms: fare.terms,
	discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
	booking: { href: booking.href.trim(), precision: 'fare' },
})

const searchSafely = async (source: SncfOfferSource, input: SncfSearchInput): Promise<SncfSearchResult> => {
	try {
		return await source.search(input)
	} catch {
		return failure('network', true)
	}
}

/** Each fare once, keyed by its semantic identity, in the order SNCF listed them. */
const uniqueFares = (
	proposal: SncfNormalizedProposal,
	fares: readonly SncfNormalizedFare[],
): { fare: SncfNormalizedFare, identity: string }[] => {
	const seen = new Set<string>()
	return fares.flatMap(fare => {
		const identity = sncfFareIdentity(proposal, fare)
		if (seen.has(identity)) {
			return []
		}
		seen.add(identity)
		return [{ fare, identity }]
	})
}

/** The verified booking for one fare, or the failure that ends the whole quote. */
const verifiedBooking = async (
	resolveExactBooking: SncfExactBookingResolver,
	context: SncfExactBookingContext,
): Promise<{ booking: SncfExactBookingLink } | { failed: SellerQuoteResult }> => {
	let booking: SncfExactBookingLink | null
	try {
		booking = await resolveExactBooking(context)
	} catch {
		return { failed: failure('network', true) }
	}
	return exactBooking(booking, context) ? { booking } : { failed: failure('unsupported-response', false) }
}

/** What every fare of the one exact proposal is quoted and booked against. */
interface ProposalScope {
	request: SellerQuoteRequest
	input: SncfSearchInput
	evidence: SncfSearchEvidence
	proposal: SncfNormalizedProposal
}

const quotesForFares = async (
	scope: ProposalScope,
	fares: readonly SncfNormalizedFare[],
	resolveExactBooking: SncfExactBookingResolver,
): Promise<SellerQuoteResult> => {
	const { request, input, evidence, proposal } = scope
	const quotes: SellerFareQuote[] = []
	for (const { fare, identity } of uniqueFares(proposal, fares)) {
		const context: SncfExactBookingContext = {
			request,
			origin: input.origin,
			destination: input.destination,
			evidence,
			proposal,
			fare,
			fareId: identity,
			linkFareName: sncfLinkFareName(fare.fareName),
		}
		const outcome = await verifiedBooking(resolveExactBooking, context)
		if ('failed' in outcome) {
			return outcome.failed
		}
		quotes.push(quoteFrom(request, proposal, fare, outcome.booking))
	}
	return { kind: 'success', quotes }
}

const quotesFromSearch = async (
	request: SellerQuoteRequest,
	input: SncfSearchInput,
	searched: Extract<SncfSearchResult, { kind: 'success' }>,
	options: SncfSellerProviderOptions,
): Promise<SellerQuoteResult> => {
	const exact = searched.proposals.filter(proposal =>
		exactProposal(proposal, request, options.resolveReturnedStation))
	if (exact.length === 0) {
		return noQuotes()
	}
	const proposal = exact.length === 1 ? exact[0] : undefined
	if (!proposal) {
		return failure('unsupported-response', false)
	}
	const availability = proposal.availability[request.travelClass]
	if (availability === 'invalid') {
		return failure('incomplete-response', false)
	}
	const fares = proposal.fares.filter(fare => fare.travelClass === request.travelClass)
	if (availability === 'none' || fares.length === 0) {
		return noQuotes()
	}
	return quotesForFares(
		{ request, input, evidence: searched.evidence, proposal },
		fares,
		options.resolveExactBooking,
	)
}

/** Fail-closed SNCF seller for exact direct international trains. */
export const createSncfSellerProvider = (options: SncfSellerProviderOptions): SellerQuoteProvider => ({
	id: SNCF_SELLER_ID,
	name: 'SNCF Connect',
	blocks: request => preparedInput(request, options.resolveRequestStation).blocker,
	async quotes (request): Promise<SellerQuoteResult> {
		const { input } = preparedInput(request, options.resolveRequestStation)
		if (!input) {
			return noQuotes()
		}
		const searched = await searchSafely(options.source, input)
		if (searched.kind === 'failure') {
			return searched
		}
		return quotesFromSearch(request, input, searched, options)
	},
})
