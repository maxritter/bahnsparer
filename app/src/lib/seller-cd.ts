import {
	isCompleteSellerFareQuote, type SellerFareQuote, type SellerProviderBlocker,
	type SellerQuoteProvider, type SellerQuoteRequest, type SellerQuoteResult,
} from './seller-quotes.js'
import type {
	CdExactBookingResolver, CdFareEvidenceContext, CdFareEvidenceResolver, CdSellerRouteResolver,
} from './seller-cd-types.js'
import type { Transport } from './types.js'
import { cdExactBooking, cdFareEvidenceIsComplete, cdQuote } from './seller-cd-booking.js'
import type { CdCandidate } from './seller-cd-connection.js'
import { cdPreflight } from './seller-cd-preflight.js'
import {
	cdEmptySuccess, cdFailed, cdIncompleteResult, confirmCdStations, fetchCdPrices, matchingCdCandidates,
	openCdSession, searchCdConnections, type CdConfirmedStations, type CdPricingSession, type CdStep,
} from './seller-cd-search.js'
import { cdConfirmedRoute, cdRequestForRoute } from './seller-cd-stations.js'
import { CD_SELLER_ID, CD_SELLER_NAME, integer, objectValue, positiveInteger } from './seller-cd-values.js'

export { CD_SELLER_ID } from './seller-cd-values.js'

/** Dependencies that keep route, fare proof and checkout automation independent. */
export interface CdSellerDependencies {
	transport: Transport
	resolveRoute: CdSellerRouteResolver
	resolveFareEvidence: CdFareEvidenceResolver
	resolveExactBooking: CdExactBookingResolver
}

type MissingEvidence = 'fare' | 'booking'
type CandidateOutcome = { quote: SellerFareQuote } | { missing: MissingEvidence } | { result: SellerQuoteResult }

/** Await one resolver; a throw becomes a retryable network failure with this message. */
const resolveOrFail = async <T>(resolve: () => Promise<T>, message: string): Promise<CdStep<T>> => {
	try {
		return { value: await resolve() }
	} catch {
		return { result: cdFailed({ code: 'network', retryable: true, message }) }
	}
}

const quoteCandidate = async (
	dependencies: CdSellerDependencies,
	evidenceContext: CdFareEvidenceContext,
): Promise<CandidateOutcome> => {
	const evidence = await resolveOrFail(
		() => dependencies.resolveFareEvidence(evidenceContext),
		'\u010cD konnte den Tarif nicht best\u00e4tigen.',
	)
	if ('result' in evidence) {
		return evidence
	}
	const fare = evidence.value
	if (!cdFareEvidenceIsComplete(fare)) {
		return { missing: 'fare' }
	}
	const bookingContext = { ...evidenceContext, fare }
	const booking = await resolveOrFail(
		() => dependencies.resolveExactBooking(bookingContext),
		'\u010cD konnte die Buchung nicht vorbereiten.',
	)
	if ('result' in booking) {
		return booking
	}
	if (!cdExactBooking(booking.value, bookingContext)) {
		return { missing: 'booking' }
	}
	const quote = cdQuote(bookingContext, booking.value)
	return isCompleteSellerFareQuote(quote) ? { quote } : { missing: 'fare' }
}

interface CandidatePrice {
	rawPrice: Record<string, unknown>
	priceHellers: number
}

const candidatePrice = (value: unknown): CandidatePrice | null => {
	const rawPrice = objectValue(value)
	const priceHellers = positiveInteger(rawPrice?.iPrice)
	return rawPrice && priceHellers !== null ? { rawPrice, priceHellers } : null
}

const evidenceContextFor = (
	session: CdPricingSession,
	candidate: CdCandidate,
	price: CandidatePrice,
): CdFareEvidenceContext => {
	const candidateRoute = cdConfirmedRoute(session.route, candidate.rawConnection)
	return {
		...candidate,
		sessionId: session.sessionId,
		handle: session.handle,
		priceFlags: integer(price.rawPrice.iFlags),
		priceHellers: price.priceHellers,
		rawPrice: price.rawPrice,
		request: cdRequestForRoute(session.request, candidateRoute),
		route: candidateRoute,
	}
}

const quotesResult = (quotes: SellerFareQuote[], missing: ReadonlySet<MissingEvidence>): SellerQuoteResult => {
	if (quotes.length > 0) {
		return { kind: 'success', quotes }
	}
	if (missing.has('booking')) {
		return cdFailed({
			code: 'unsupported-response',
			retryable: false,
			message: '\u010cD konnte diese Verbindung nicht automatisch zur Buchung \u00f6ffnen.',
		})
	}
	return missing.has('fare')
		? cdIncompleteResult('Der \u010cD-Preis nennt den genauen Tarif und seine Bedingungen nicht.')
		: cdEmptySuccess()
}

/** Resolve fare proof and booking per priced candidate, in order, stopping on a hard failure. */
const quotePricedCandidates = async (
	dependencies: CdSellerDependencies,
	session: CdPricingSession,
	matching: readonly CdCandidate[],
	prices: readonly unknown[],
): Promise<SellerQuoteResult> => {
	const quotes: SellerFareQuote[] = []
	const missing = new Set<MissingEvidence>()
	for (const [index, candidate] of matching.entries()) {
		const price = candidatePrice(prices[index])
		if (!price) {
			return cdIncompleteResult('\u010cD liefert keinen vollst\u00e4ndigen Gesamtpreis.')
		}
		const outcome = await quoteCandidate(dependencies, evidenceContextFor(session, candidate, price))
		if ('result' in outcome) {
			return outcome.result
		}
		if ('quote' in outcome) {
			quotes.push(outcome.quote)
		} else {
			missing.add(outcome.missing)
		}
	}
	return quotesResult(quotes, missing)
}

const quoteConnections = async (
	dependencies: CdSellerDependencies,
	request: SellerQuoteRequest,
	stations: CdConfirmedStations,
	sessionId: string,
	departureMs: number,
): Promise<SellerQuoteResult> => {
	const search = await searchCdConnections(dependencies.transport, sessionId, stations, departureMs)
	if ('result' in search) {
		return search.result
	}
	const matching = matchingCdCandidates(search.value.rawConnections, stations.route, request)
	if ('result' in matching) {
		return matching.result
	}
	const session: CdPricingSession = { request, route: stations.route, sessionId, handle: search.value.handle }
	const prices = await fetchCdPrices(dependencies.transport, session, matching.value)
	if ('result' in prices) {
		return prices.result
	}
	return quotePricedCandidates(dependencies, session, matching.value, prices.value)
}

const quoteRequest = async (
	dependencies: CdSellerDependencies,
	request: SellerQuoteRequest,
): Promise<SellerQuoteResult> => {
	const checked = cdPreflight(request, dependencies.resolveRoute)
	if (checked.blocker) {
		return cdEmptySuccess()
	}
	const { transport } = dependencies
	const stations = await confirmCdStations(transport, checked.route)
	if ('result' in stations) {
		return stations.result
	}
	const session = await openCdSession(transport)
	if ('result' in session) {
		return session.result
	}
	return quoteConnections(dependencies, request, stations.value, session.value, checked.departureMs)
}

/** Create the fail-closed CD full-ticket seller adapter. */
export const createCdSellerProvider = ({
	transport,
	resolveRoute,
	resolveFareEvidence,
	resolveExactBooking,
}: CdSellerDependencies): SellerQuoteProvider => {
	const dependencies: CdSellerDependencies = { transport, resolveRoute, resolveFareEvidence, resolveExactBooking }
	return {
		id: CD_SELLER_ID,
		name: CD_SELLER_NAME,

		blocks (request): SellerProviderBlocker | null {
			return cdPreflight(request, resolveRoute).blocker
		},

		async quotes (request): Promise<SellerQuoteResult> {
			return quoteRequest(dependencies, request)
		},
	}
}
