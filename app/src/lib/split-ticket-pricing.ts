// Pricing the ticket pairs of a split search against DB: the through fare a
// split must beat, and one exact-movement fare per pair.

import type { DbApi } from './db-api.js'
import { deutschlandTicketOfferForConnection } from './dticket.js'
import { sellerItinerariesMatch } from './seller-match.js'
import { sellerQuoteRequestForConnection } from './seller-request.js'
import type { SplitSellerOffer, SplitSellerResolver } from './split-seller.js'
import {
	emptyMatrix, exactPart, matchSegment, nodeStation,
	type Matrix, type NodePair, type SplitNode,
} from './split-ticket-chains.js'
import { runPool, type RequestPool } from './throttle.js'
import { hasDeutschlandTicket, type Connection, type FareOptions, type Station } from './types.js'
import { applyVoucher, type DbVoucher } from './voucher.js'

/** Everything one split search shares across its pricing steps. */
export interface SplitSearch {
	api: DbApi
	connection: Connection
	options: FareOptions
	nodes: SplitNode[]
	pool?: RequestPool
	sellerResolver?: SplitSellerResolver
	/** Travellers who already hold a Deutschlandticket. */
	holders: number
	/** Up to two split points where a Deutschlandticket split is worth asking for. */
	dticketNodes: Set<number>
	originalPrice: number
}

/** What every priced pair costs and which movement it is, DB first, then sellers. */
export interface PriceTable {
	price: Matrix<number>
	matched: Matrix<Connection>
	/** The DB-only state, before any seller offer replaced a pair. */
	dbPrices: Matrix<number>
	dbMatched: Matrix<Connection>
	sellers: Matrix<SplitSellerOffer>
}

/** The through fare a split must beat: D-Ticket-aware, then after the traveller's voucher. */
export const throughReference = async ({
	api, connection, throughFare, origin, destination, options, pool, vouchers,
}: {
	api: DbApi
	connection: Connection
	throughFare: number
	origin: Station
	destination: Station
	options: FareOptions
	pool?: RequestPool
	vouchers: readonly DbVoucher[]
}): Promise<number> => {
	const throughOffer = hasDeutschlandTicket(options.travellers)
		? await deutschlandTicketOfferForConnection({
			api, from: origin.id, to: destination.id, selected: connection, options, pool,
		})
		: null
	const throughPrice = throughOffer?.price ?? throughFare
	return applyVoucher(throughPrice, vouchers)?.price ?? throughPrice
}

/**
 * Same movement as the original: the sub-journey with these exact endpoints.
 * Without an exact itinerary to compare against, every answer stays a candidate.
 */
const sameItinerary = (search: SplitSearch, from: SplitNode, to: SplitNode, legs: Connection[]): Connection[] => {
	const expected = exactPart(search.connection, from, to)
	const expectedRequest = expected && sellerQuoteRequestForConnection(expected, nodeStation(from), nodeStation(to), search.options)
	if (!expectedRequest) {
		return legs
	}
	return legs.filter(candidate => {
		const request = sellerQuoteRequestForConnection(candidate, nodeStation(from), nodeStation(to), search.options)
		return request !== null && sellerItinerariesMatch(request.itinerary, expectedRequest.itinerary)
	})
}

/** One DB request per pair; a partial fare is excluded inside matchSegment. */
export const priceDbPairs = async (
	search: SplitSearch,
	pairs: NodePair[],
	pacing: { concurrency: number, spacingMs: number, onChecked: () => void },
): Promise<PriceTable> => {
	const { api, nodes, options, connection, pool } = search
	const size = nodes.length
	const last = size - 1
	const price = emptyMatrix<number>(size)
	const matched = emptyMatrix<Connection>(size)
	price[0][last] = search.originalPrice
	matched[0][last] = connection
	const results = await runPool<{ i: number, j: number, match: Connection | null }>(
		pairs.map(([i, j]) => async () => {
			const legs = await api.journeysAt(nodes[i].id, nodes[j].id, nodes[i].departure, options)
			pacing.onChecked()
			const match = matchSegment(sameItinerary(search, nodes[i], nodes[j], legs), nodes[i].departure, nodes[j].arrival)
			return { i, j, match }
		}),
		{ concurrency: pacing.concurrency, spacingMs: pacing.spacingMs, pool },
	)
	for (const result of results) {
		if (result.ok) {
			const { i, j, match } = result.value
			matched[i][j] = match
			price[i][j] = match?.price ?? null
		}
	}
	return {
		price,
		matched,
		dbPrices: price.map(row => [...row]),
		dbMatched: matched.map(row => [...row]),
		sellers: emptyMatrix<SplitSellerOffer>(size),
	}
}
