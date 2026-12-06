import type { SellerStationIdentity } from './seller-match.js'
import type { ReservationBooking, ReservationRequest } from './reservation-providers.js'
import type {
	SellerFareTerms, SellerProviderBlocker, SellerProviderFailure,
	SellerQuoteProvider, SellerQuoteRequest, SellerQuoteResult,
} from './seller-quotes.js'
import type { Transport } from './types.js'
import { evidenceIsExact, quoteFrom } from './seller-oebb-evidence.js'
import { prepareRequest } from './seller-oebb-request.js'
import { INCOMPLETE_RESPONSE, OEBB_NAME, OEBB_SELLER_ID } from './seller-oebb-values.js'

export { OEBB_SELLER_ID } from './seller-oebb-values.js'
export {
	createOebbDirectFareResolver, createOebbDirectReservationResolver,
} from './seller-oebb-direct.js'
export {
	createOebbReservationProvider, createOebbReservationResolverFromFareResolver,
} from './seller-oebb-reservation.js'

const MAX_EXACT_FARES = 8

/** Exact station data measured in the official OEBB shop. */
export interface OebbStationRecord {
	/** Number submitted to the shop search (a stop or a meta station). */
	searchNumber: number
	/** Exact EVA returned on the priced connection endpoint. */
	eva: number
	name: string
	meta: string
	latitude: number
	longitude: number
}

/** One direct rail leg proven independently by the OEBB timetable and offer APIs. */
export interface OebbExactLegEvidence {
	originEva: number
	destinationEva: number
	departure: string
	arrival: string
	trainCategory: string
	trainNumber: string
}

/** One separately bookable seat reservation proven in the final offer payload. */
export interface OebbReservationOnlyEvidence {
	offerId: string
	travelClass: 'second'
	amountEur: number
}

/** Sanitized final-fare evidence. Tokens, cookies and raw API payloads never leave the resolver. */
export interface OebbExactFareEvidence {
	connectionId: string
	fareId: string
	fareName: string
	flexibility: 'NON-FLEX' | 'FLEX'
	total: { amount: number, currency: 'EUR' }
	legs: readonly OebbExactLegEvidence[]
	terms: SellerFareTerms
	optionalSeatPriceEur: number
	reservationOnly: OebbReservationOnlyEvidence
	booking: {
		href: string
		precision: 'fare'
		automation: 'same-origin-webview'
	}
}

export type OebbExactFareResolution =
	| { kind: 'success', fares: readonly OebbExactFareEvidence[] }
	| { kind: 'failure', failure: SellerProviderFailure }

/** Scope passed to either a direct native resolver or the isolated same-origin fallback. */
export interface OebbExactFareContext {
	request: SellerQuoteRequest
	origin: OebbStationRecord
	destination: OebbStationRecord
	leg: {
		origin: OebbStationRecord
		destination: OebbStationRecord
		departure: string
		arrival: string
		trainCategory: string
		trainNumber: string
	}
}

export type OebbExactFareResolver = (
	context: OebbExactFareContext,
) => Promise<OebbExactFareResolution>

export interface OebbSellerProviderOptions {
	resolveStation (station: SellerStationIdentity): OebbStationRecord | null
	resolveExactFares: OebbExactFareResolver
}

export type OebbFareWithoutBooking = Omit<OebbExactFareEvidence, 'booking'>

/** Bind one newly proven fare to the provider-neutral automatic checkout store. */
export type OebbExactBookingResolver = (
	context: OebbExactFareContext,
	fare: OebbFareWithoutBooking,
) => Promise<OebbExactFareEvidence['booking'] | null>

export interface OebbDirectFareResolverOptions {
	transport: Transport
	resolveExactBooking: OebbExactBookingResolver
	randomPassengerId?: () => number
}

export interface OebbReservationBookingContext {
	request: ReservationRequest
	fareContext: OebbExactFareContext
	evidence: OebbReservationOnlyEvidence
}

export type OebbReservationBookingResolver = (
	context: OebbReservationBookingContext,
) => Promise<ReservationBooking | null>

export interface OebbExactReservationQuote {
	connectionId: string
	leg: OebbExactLegEvidence
	evidence: OebbReservationOnlyEvidence
}

export type OebbExactReservationResolution =
	| { kind: 'success', reservation: OebbExactReservationQuote | null }
	| { kind: 'failure', failure: SellerProviderFailure }

export type OebbExactReservationResolver = (
	context: OebbExactFareContext,
) => Promise<OebbExactReservationResolution>

export interface OebbDirectReservationResolverOptions {
	transport: Transport
	randomPassengerId?: () => number
}

export interface OebbReservationProviderOptions {
	resolveStation (extId: string, name: string): OebbStationRecord | null
	resolveExactReservation: OebbExactReservationResolver
	resolveExactBooking: OebbReservationBookingResolver
}

type FailureResult = Extract<SellerQuoteResult, { kind: 'failure' }>
type Resolution = { kind: 'success' } | { kind: 'failure', failure: SellerProviderFailure }

/** Direct failures the hidden official page cannot improve on. */
const FINAL_DIRECT_FAILURES = new Set<SellerProviderFailure['code']>([
	'rate-limited', 'invalid-response', 'incomplete-response', 'unsupported-response',
])

const directIsFinal = (result: Resolution): boolean =>
	result.kind === 'success' || FINAL_DIRECT_FAILURES.has(result.failure.code)

const withFallback = <C, R extends Resolution>(
	direct: (context: C) => Promise<R>,
	fallback: (context: C) => Promise<R>,
) => async (context: C): Promise<R> => {
	const result = await direct(context)
	return directIsFinal(result) ? result : fallback(context)
}

/** Use the hidden official page only at a platform access boundary. */
export const createOebbFallbackReservationResolver = (
	direct: OebbExactReservationResolver,
	fallback: OebbExactReservationResolver,
): OebbExactReservationResolver => withFallback(direct, fallback)

/** Use the hidden official page only when a platform transport cannot cross the access boundary. */
export const createOebbFallbackFareResolver = (
	direct: OebbExactFareResolver,
	fallback: OebbExactFareResolver,
): OebbExactFareResolver => withFallback(direct, fallback)

const failure = (
	code: SellerProviderFailure['code'],
	retryable: boolean,
): FailureResult => ({ kind: 'failure', failure: { code, retryable, message: null } })

const resolvedFares = async (
	resolveExactFares: OebbExactFareResolver,
	context: OebbExactFareContext,
): Promise<OebbExactFareResolution> => {
	try {
		return await resolveExactFares(context)
	} catch {
		return failure('network', true)
	}
}

const faresAreExact = (fares: readonly OebbExactFareEvidence[], context: OebbExactFareContext): boolean => {
	if (fares.length > MAX_EXACT_FARES || fares.some(fare => !evidenceIsExact(fare, context))) {
		return false
	}
	const ids = new Set(fares.map(fare => `${fare.connectionId}:${fare.fareId}`))
	return ids.size === fares.length
}

const quotesFromFares = (
	fares: readonly OebbExactFareEvidence[],
	context: OebbExactFareContext,
): SellerQuoteResult => {
	if (fares.length === 0) {
		return { kind: 'success', quotes: [] }
	}
	return faresAreExact(fares, context)
		? { kind: 'success', quotes: fares.map(fare => quoteFrom(fare, context)) }
		: failure(INCOMPLETE_RESPONSE, false)
}

/** OEBB's fail-closed exact full-ticket seller with a pluggable native or same-origin resolver. */
export const createOebbSellerProvider = (
	options: OebbSellerProviderOptions,
): SellerQuoteProvider => {
	const blocks = (request: SellerQuoteRequest): SellerProviderBlocker | null =>
		prepareRequest(request, options.resolveStation).blocker

	return {
		id: OEBB_SELLER_ID,
		name: OEBB_NAME,
		blocks,
		async quotes (request): Promise<SellerQuoteResult> {
			const checked = prepareRequest(request, options.resolveStation)
			if (checked.blocker) {
				return { kind: 'success', quotes: [] }
			}
			const resolution = await resolvedFares(options.resolveExactFares, checked.prepared.context)
			return resolution.kind === 'failure'
				? resolution
				: quotesFromFares(resolution.fares, checked.prepared.context)
		},
	}
}
