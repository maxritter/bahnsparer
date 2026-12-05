import type { SellerItinerary, SellerStationIdentity } from './seller-match.js'
import type {
	SellerBookingLink, SellerFareTerms, SellerOperatorIdentity,
	SellerQuoteRequest,
} from './seller-quotes.js'

/** One station whose CD search and timetable identities were explicitly verified. */
export interface CdSellerStation {
	searchListId: number
	searchName: string
	/** Exact station label accepted by the public web shop, including country suffix when required. */
	webSearchName?: string
	stationKeys: readonly number[]
	stationNames: readonly string[]
	identity: SellerStationIdentity
}

/** A conservatively mapped CD route, including every station an itinerary may use. */
export interface CdSellerRoute {
	origin: CdSellerStation
	destination: CdSellerStation
	stations: readonly CdSellerStation[]
	/**
	 * Accept a stop CD names that this route does not map, as CD's own station.
	 *
	 * CD's own search may: it asked about these two ends itself, and a journey
	 * between them runs through whatever stops CD says. Comparing a journey DB
	 * planned may not - there every stop has to be one we already named.
	 */
	trustReturnedStations?: boolean
}

/** Resolve a requested itinerary from shipped evidence without making a request. */
export type CdSellerRouteResolver = (request: SellerQuoteRequest) => CdSellerRoute | null

/** The exact mobile response fields retained for fare and checkout automation. */
export interface CdRawCandidate {
	sessionId: string
	handle: number
	connectionId: number
	connectionFlags: number | null
	priceFlags: number | null
	priceHellers: number
	itinerary: SellerItinerary
	rawConnection: Readonly<Record<string, unknown>>
	rawPrice: Readonly<Record<string, unknown>>
}

/** Context for identifying the fare product behind a bare mobile price. */
export interface CdFareEvidenceContext extends CdRawCandidate {
	request: SellerQuoteRequest
	route: CdSellerRoute
}

/** Fully known terms for the exact fare product selected by CD. */
export interface CdFareEvidence {
	fareId: string
	fareName: string
	terms: SellerFareTerms
	requiredFees: 'included' | 'none'
	requiredAddOns: 'included' | 'none'
	operators: readonly SellerOperatorIdentity[]
}

/** Identify fare terms through an exact, independently verified selection flow. */
export type CdFareEvidenceResolver = (
	context: CdFareEvidenceContext,
) => Promise<CdFareEvidence | null>

/** Context needed by a session bridge to reopen the exact priced connection. */
export interface CdExactBookingContext extends CdFareEvidenceContext {
	fare: CdFareEvidence
}

/** Internal one-use handoff consumed only by Bahnsparer's trusted CD WebView flow. */
export interface CdExactBookingLink extends SellerBookingLink {
	precision: 'fare'
	automation: 'same-origin-webview'
}

/** Create a fare- or itinerary-targeted CD handoff, never a generic search page. */
export type CdExactBookingResolver = (
	context: CdExactBookingContext,
) => Promise<CdExactBookingLink | null>
