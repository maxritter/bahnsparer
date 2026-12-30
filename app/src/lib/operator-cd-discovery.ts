// Discovering one opened day's direct CD trains and their exact price per
// connection, before any fare proof or checkout handoff.

import { jsonRequest, openCdSession, type CdSession } from './operator-cd-api.js'
import { candidateSignature, parseCandidate, type FoundCandidate } from './operator-cd-candidates.js'
import { cdError, integer, objectValue, wallTime } from './operator-cd-values.js'
import type { CdSellerRoute } from './seller-cd-types.js'
import type { SellerQuoteRequest } from './seller-quotes.js'
import type { Transport } from './types.js'

/** Bounded local-time anchors used to cover an opened travel day. */
export const CD_OPERATOR_DAY_ANCHOR_HOURS = [0, 6, 12, 18] as const
/** Maximum exact fares prepared after discovery and deduplication. */
export const CD_OPERATOR_MAX_CANDIDATES = 8

const SEARCH_CONNECTIONS = 'SearchConnectionInfo1'
const CONNECTIONS_PRICE = 'GetConnectionsPrice'
const oneAdult = (): Array<Record<string, unknown>> => [{ oPassenger: { iPassengerId: 5 }, iCount: 1, iAge: -1 }]

export interface CdDiscoveredCandidate {
	handle: number
	handleOrder: number
	connectionId: number
	connectionFlags: number | null
	itinerary: SellerQuoteRequest['itinerary']
	rawConnection: Readonly<Record<string, unknown>>
}

export interface CdPricedCandidate extends CdDiscoveredCandidate {
	priceFlags: number | null
	priceHellers: number
	rawPrice: Readonly<Record<string, unknown>>
}

interface CdPriceBatchResult {
	candidates: CdPricedCandidate[]
	failure: Error | null
}

/** The search handle and the direct candidates one anchor hour returned. */
const searchAnchor = async (
	transport: Transport,
	route: CdSellerRoute,
	isoDay: string,
	session: CdSession,
	hour: number,
): Promise<{ handle: number, valid: FoundCandidate[] }> => {
	const anchor = wallTime(isoDay, hour)
	if (anchor === null) {
		throw cdError('invalid-response:day')
	}
	const searched = await jsonRequest(transport, SEARCH_CONNECTIONS, {
		iLang: 1,
		sSessionID: session.sessionId,
		oFrom: session.origin,
		oTo: session.destination,
		aoVia: [],
		aoChange: [],
		dtDateTime: `/Date(${anchor})/`,
		bIsDep: true,
		oConnParms: { iSearchConnectionFlags: 0, iCarrier: 2 },
		iMaxObjectsCount: 0,
		iMaxCount: 8,
		oPriceRequestClass: { iClass: 2, bBusiness: false },
		aoPassengers: oneAdult(),
	})
	const result = objectValue(searched)
	const handle = integer(result?.iHandle)
	const rawConnections = objectValue(objectValue(result?.oConnInfo))?.aoConnections
	if (handle === null || handle <= 0 || !Array.isArray(rawConnections)) {
		throw cdError(`incomplete-response:${SEARCH_CONNECTIONS}`)
	}
	const parsed = rawConnections.map(value => parseCandidate(value, route, isoDay))
	const valid = parsed.flatMap(value => value.kind === 'valid' ? [value.candidate] : [])
	if (valid.length === 0 && parsed.some(value => value.kind === 'invalid')) {
		throw cdError(`invalid-response:${SEARCH_CONNECTIONS}`)
	}
	return { handle, valid }
}

const departureMs = (candidate: CdDiscoveredCandidate): number =>
	Date.parse(candidate.itinerary.legs[0]?.departure ?? '')

const discoveredDay = async (
	transport: Transport,
	route: CdSellerRoute,
	isoDay: string,
	session: CdSession,
): Promise<CdDiscoveredCandidate[]> => {
	const deduplicated = new Map<string, CdDiscoveredCandidate>()
	for (const [handleOrder, hour] of CD_OPERATOR_DAY_ANCHOR_HOURS.entries()) {
		const { handle, valid } = await searchAnchor(transport, route, isoDay, session, hour)
		for (const candidate of valid) {
			// A later search can invalidate the previous opaque handle. Keep the
			// newest exact occurrence of an itinerary so its price batch uses the
			// freshest handle and connection id, while Map retains departure order.
			deduplicated.set(candidateSignature(candidate), { ...candidate, handle, handleOrder })
		}
	}
	return [...deduplicated.values()]
		.sort((left, right) => departureMs(left) - departureMs(right))
		.slice(0, CD_OPERATOR_MAX_CANDIDATES)
}

type PriceOutcome =
	| { kind: 'priced', candidate: CdPricedCandidate }
	| { kind: 'unpriced' }
	| { kind: 'invalid' }

const priceOutcome = (candidate: CdDiscoveredCandidate, value: unknown): PriceOutcome => {
	const rawPrice = objectValue(value)
	const priceHellers = integer(rawPrice?.iPrice)
	if (!rawPrice || priceHellers === null) {
		return { kind: 'invalid' }
	}
	// CD returns iPrice: -1 for valid timetable trains it does not price online
	// (e.g. ALEX Muenchen -> Praha). Treat that as unpriced, not a broken payload.
	if (priceHellers === -1) {
		return { kind: 'unpriced' }
	}
	if (priceHellers <= 0) {
		return { kind: 'invalid' }
	}
	return {
		kind: 'priced',
		candidate: {
			...candidate,
			priceFlags: integer(rawPrice.iFlags),
			priceHellers,
			rawPrice,
		},
	}
}

/** Price every candidate of one search handle; a bad row keeps the others. */
const priceGroup = async (
	transport: Transport,
	sessionId: string,
	handle: number,
	group: CdDiscoveredCandidate[],
): Promise<CdPriceBatchResult> => {
	let result: unknown
	try {
		result = await jsonRequest(transport, CONNECTIONS_PRICE, {
			iLang: 1,
			sSessionID: sessionId,
			iHandle: handle,
			aiConnID: group.map(candidate => candidate.connectionId),
			oPriceRequest: {
				aoPassengers: oneAdult(),
				iConnHandleThere: 0,
				iConnIDThere: 0,
				oClass: { iClass: 2, bBusiness: false },
				iDocType: 1,
			},
			bStopIfAgeError: true,
		})
	} catch (error) {
		return { candidates: [], failure: error instanceof Error ? error : cdError(`network:${CONNECTIONS_PRICE}`) }
	}
	if (!Array.isArray(result) || result.length !== group.length) {
		return { candidates: [], failure: cdError(`incomplete-response:${CONNECTIONS_PRICE}`) }
	}
	const candidates: CdPricedCandidate[] = []
	let failure: Error | null = null
	for (const [index, candidate] of group.entries()) {
		const outcome = priceOutcome(candidate, result[index])
		if (outcome.kind === 'priced') {
			candidates.push(outcome.candidate)
		} else if (outcome.kind === 'invalid') {
			failure ??= cdError(`incomplete-response:${CONNECTIONS_PRICE}`)
		}
	}
	return { candidates, failure }
}

const groupedByHandle = (candidates: readonly CdDiscoveredCandidate[]): Map<number, CdDiscoveredCandidate[]> => {
	const byHandle = new Map<number, CdDiscoveredCandidate[]>()
	for (const candidate of candidates) {
		const group = byHandle.get(candidate.handle) ?? []
		group.push(candidate)
		byHandle.set(candidate.handle, group)
	}
	return byHandle
}

const pricedCandidates = async (
	transport: Transport,
	candidates: readonly CdDiscoveredCandidate[],
	sessionId: string,
): Promise<CdPriceBatchResult> => {
	const priced: CdPricedCandidate[] = []
	let failure: Error | null = null
	const newestFirst = [...groupedByHandle(candidates)].sort((left, right) =>
		(right[1][0]?.handleOrder ?? -1) - (left[1][0]?.handleOrder ?? -1))
	for (const [handle, group] of newestFirst) {
		const batch = await priceGroup(transport, sessionId, handle, group)
		priced.push(...batch.candidates)
		failure ??= batch.failure
	}
	return { candidates: priced, failure }
}

/** The opened day's priced direct trains, with the session that priced them. */
export const pricedDay = async (
	transport: Transport,
	route: CdSellerRoute,
	isoDay: string,
): Promise<{ sessionId: string, candidates: CdPricedCandidate[] }> => {
	const session = await openCdSession(transport, route)
	const discovered = await discoveredDay(transport, route, isoDay, session)
	if (discovered.length === 0) {
		return { sessionId: session.sessionId, candidates: [] }
	}
	const priceBatch = await pricedCandidates(transport, discovered, session.sessionId)
	if (priceBatch.candidates.length === 0 && priceBatch.failure) {
		throw priceBatch.failure
	}
	return { sessionId: session.sessionId, candidates: priceBatch.candidates }
}
