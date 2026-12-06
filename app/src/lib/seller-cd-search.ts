import { sellerItinerariesMatch } from './seller-match.js'
import type { SellerProviderFailure, SellerQuoteRequest, SellerQuoteResult } from './seller-quotes.js'
import type { CdSellerRoute, CdSellerStation } from './seller-cd-types.js'
import type { Transport } from './types.js'
import { CD_PASSENGER, cdSessionBody, cdStationSearchBody, postCdJson } from './seller-cd-api.js'
import { cdParseConnection, type CdCandidate } from './seller-cd-connection.js'
import { cdStationSearchResult, type CdStationSearchItem } from './seller-cd-stations.js'
import { nonEmptyString, objectValue, positiveInteger } from './seller-cd-values.js'

/** One step of the CD quote flow: a value to continue with, or the final result. */
export type CdStep<T> = { value: T } | { result: SellerQuoteResult }

export interface CdConfirmedStations {
	route: CdSellerRoute
	origin: CdStationSearchItem
	destination: CdStationSearchItem
}

interface ConnectionList {
	handle: number
	rawConnections: unknown[]
}

/** The CD session and route every price and fare-proof request of one quote run shares. */
export interface CdPricingSession {
	request: SellerQuoteRequest
	route: CdSellerRoute
	sessionId: string
	handle: number
}

const STATION_SEARCH = 'SearchGlobalListItemInfoExt'
const SECOND_CLASS = { iClass: 2, bBusiness: false }

export const cdEmptySuccess = (): SellerQuoteResult => ({ kind: 'success', quotes: [] })

export const cdFailed = (failure: SellerProviderFailure): SellerQuoteResult => ({ kind: 'failure', failure })

export const cdIncompleteResult = (message: string): SellerQuoteResult =>
	cdFailed({ code: 'incomplete-response', retryable: false, message })

const withSearchName = (station: CdSellerStation, item: CdStationSearchItem): CdSellerStation => ({
	...station,
	searchName: item.sName,
	stationNames: [...new Set([...station.stationNames, item.sName])],
})

export const confirmCdStations = async (transport: Transport, checkedRoute: CdSellerRoute): Promise<CdStep<CdConfirmedStations>> => {
	const [originResult, destinationResult] = await Promise.all([
		postCdJson(transport, STATION_SEARCH, cdStationSearchBody(checkedRoute.origin)),
		postCdJson(transport, STATION_SEARCH, cdStationSearchBody(checkedRoute.destination)),
	])
	if (!originResult.ok) {
		return { result: cdFailed(originResult.failure) }
	}
	if (!destinationResult.ok) {
		return { result: cdFailed(destinationResult.failure) }
	}
	const origin = cdStationSearchResult(originResult.data, checkedRoute.origin)
	const destination = cdStationSearchResult(destinationResult.data, checkedRoute.destination)
	if (!origin || !destination) {
		return {
			result: cdFailed({
				code: 'unsupported-response',
				retryable: false,
				message: '\u010cD best\u00e4tigt die hinterlegte Stationszuordnung nicht.',
			}),
		}
	}
	const route: CdSellerRoute = {
		...checkedRoute,
		origin: withSearchName(checkedRoute.origin, origin),
		destination: withSearchName(checkedRoute.destination, destination),
	}
	return { value: { route, origin, destination } }
}

export const openCdSession = async (transport: Transport): Promise<CdStep<string>> => {
	const sessionResult = await postCdJson(transport, 'CreateSession', cdSessionBody())
	if (!sessionResult.ok) {
		return { result: cdFailed(sessionResult.failure) }
	}
	const sessionId = nonEmptyString(objectValue(sessionResult.data)?.sSessionID)
	return sessionId ? { value: sessionId } : { result: cdIncompleteResult('\u010cD liefert keine Sitzungs-ID.') }
}

export const searchCdConnections = async (
	transport: Transport,
	sessionId: string,
	stations: CdConfirmedStations,
	departureMs: number,
): Promise<CdStep<ConnectionList>> => {
	const searchResult = await postCdJson(transport, 'SearchConnectionInfo1', {
		iLang: 1,
		sSessionID: sessionId,
		oFrom: stations.origin,
		oTo: stations.destination,
		aoVia: [],
		aoChange: [],
		dtDateTime: `/Date(${departureMs})/`,
		bIsDep: true,
		oConnParms: { iSearchConnectionFlags: 0, iCarrier: 2 },
		iMaxObjectsCount: 0,
		iMaxCount: 8,
		oPriceRequestClass: { ...SECOND_CLASS },
		aoPassengers: [CD_PASSENGER],
	})
	if (!searchResult.ok) {
		return { result: cdFailed(searchResult.failure) }
	}
	const searchData = objectValue(searchResult.data)
	const handle = positiveInteger(searchData?.iHandle)
	const rawConnections = objectValue(objectValue(searchData?.oConnInfo))?.aoConnections
	if (handle === null || !Array.isArray(rawConnections)) {
		return { result: cdIncompleteResult('\u010cD liefert keine vollst\u00e4ndige Verbindungsliste.') }
	}
	return rawConnections.length === 0 ? { result: cdEmptySuccess() } : { value: { handle, rawConnections } }
}

export const matchingCdCandidates = (
	rawConnections: readonly unknown[],
	route: CdSellerRoute,
	request: SellerQuoteRequest,
): CdStep<CdCandidate[]> => {
	const parsed = rawConnections.map(raw => cdParseConnection(raw, route, request.itinerary))
	const valid = parsed.flatMap(item => item.status === 'valid' && item.candidate ? [item.candidate] : [])
	if (valid.length === 0 && parsed.some(item => item.status === 'invalid')) {
		return {
			result: cdFailed({
				code: 'invalid-response',
				retryable: false,
				message: '\u010cD liefert keine vollst\u00e4ndig lesbare Verbindung.',
			}),
		}
	}
	const matching = valid.filter(candidate =>
		sellerItinerariesMatch(candidate.itinerary, request.itinerary))
	return matching.length === 0 ? { result: cdEmptySuccess() } : { value: matching }
}

export const fetchCdPrices = async (
	transport: Transport,
	session: CdPricingSession,
	matching: readonly CdCandidate[],
): Promise<CdStep<unknown[]>> => {
	const priceResult = await postCdJson(transport, 'GetConnectionsPrice', {
		iLang: 1,
		sSessionID: session.sessionId,
		iHandle: session.handle,
		aiConnID: matching.map(candidate => candidate.connectionId),
		oPriceRequest: {
			aoPassengers: [CD_PASSENGER],
			iConnHandleThere: 0,
			iConnIDThere: 0,
			oClass: { ...SECOND_CLASS },
			iDocType: 1,
		},
		bStopIfAgeError: true,
	})
	if (!priceResult.ok) {
		return { result: cdFailed(priceResult.failure) }
	}
	if (!Array.isArray(priceResult.data) || priceResult.data.length !== matching.length) {
		return { result: cdIncompleteResult('\u010cD liefert nicht f\u00fcr jede passende Verbindung einen Preis.') }
	}
	return { value: priceResult.data }
}
