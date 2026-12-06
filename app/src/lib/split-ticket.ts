// Split ticketing: two tickets for one journey are often cheaper than one
// through ticket, because DB prices each origin/destination pair separately and
// contingents differ per segment. The traveller stays on the same train, or
// changes exactly where they would have changed anyway.
//
// Approach:
//
//   1. Candidates come from the connection's OWN stopovers - free, no requests.
//   2. Each candidate costs 2 requests (A->X, X->B) against the *fahrplan*
//      endpoint, not tagesbestpreis: a day-minimum could belong to a different
//      train, which would price a journey the traveller is not taking.
//   3. A segment only counts when its departure and arrival timestamps match the
//      original connection exactly. That is what guarantees it is the same
//      train, and therefore that the two tickets are actually usable together.
//
// Request cost is the reason this is on-demand and capped: at the default it is
// at most 14 requests for one connection. Because the budget is fixed, WHICH
// stops it is spent on matters more than how many there are - see `pickStops`.

import type { RequestPool } from './throttle.js'
import type { DbApi } from './db-api.js'
import { deutschlandTicketOfferForConnection } from './dticket.js'
import type { SplitSellerOffer, SplitSellerResolver } from './split-seller.js'
import type { DbVoucher } from './voucher.js'
import {
	DEFAULT_MAX_CANDIDATES, pickStops, splitCandidates, usableStopCount,
} from './split-ticket-candidates.js'
import { splitNodes, type NodePair, type SplitNode } from './split-ticket-chains.js'
import { candidateChains, segmentPairs } from './split-ticket-dp.js'
import {
	priceDbPairs, throughReference, type PriceTable, type SplitSearch,
} from './split-ticket-pricing.js'
import { applySellerOffers, sellerPairsFor } from './split-ticket-sellers.js'
import type { Connection, FareOptions, Station } from './types.js'

export { DEFAULT_MAX_CANDIDATES, splitCandidates, type SplitStop } from './split-ticket-candidates.js'

/** Exact web-shop quotes are much more expensive than DB fare requests. */
export const MAX_SELLER_SPLIT_CANDIDATES = 2

export interface SplitSegment {
	from: string
	to: string
	/** Location ids, so each half can be booked on its own. */
	fromId: string
	toId: string
	departure: string
	arrival: string
	/** Complete fare without applying an existing Deutschlandticket. */
	regularPrice: number
	/** Actual out-of-pocket fare for the configured travellers. */
	price: number
	deutschlandTicketCoveredTravellers: number
	seller?: SplitSellerOffer
}

/** One way of splitting the journey, priced. Two or more tickets. */
export interface SplitOption {
	/** The split-point station names, in journey order. */
	vias: string[]
	/** Two or more tickets, in travel order, covering the whole journey. */
	segments: SplitSegment[]
	total: number
	saving: number
	/** Every split point is a station the traveller changes trains at anyway. */
	allTransfers: boolean
}

export interface SplitResult {
	/** Splits that beat the through fare, cheapest first. May be empty. */
	options: SplitOption[]
	originalPrice: number
	/** How many stops were priced, for honest reporting in the UI. */
	candidatesChecked: number
	/** How many the journey offers, so a capped scan does not read as a full one. */
	stopsTotal: number
	sellerCandidatesChecked?: number
	sellerFailures?: string[]
}

export interface FindSplitOptions {
	maxCandidates?: number
	concurrency?: number
	spacingMs?: number
	/** Share adaptive pacing with the other foreground fare checks. */
	pool?: RequestPool
	onProgress?: (checked: number, total: number) => void
	sellerResolver?: SplitSellerResolver
	/** A checked DB voucher lowers the through-price reference, never provider fares. */
	vouchers?: readonly DbVoucher[]
}

/** A Deutschlandticket fare beats a seller that asks more for the same stretch. */
const preferredSeller = (seller: SplitSellerOffer | null, offer: { price: number } | null): SplitSellerOffer | null => {
	if (seller && offer && offer.price < seller.price) {
		return null
	}
	return seller
}

const buildSegment = async (
	search: SplitSearch,
	table: PriceTable,
	[i, j]: NodePair,
	useDticket: boolean,
): Promise<SplitSegment | null> => {
	const { api, nodes, options, pool } = search
	const segmentPrice = table.price[i][j]
	if (segmentPrice === null || table.matched[i][j] === null) {
		return null
	}
	const dbConnection = table.dbMatched[i][j]
	const offer = useDticket && dbConnection
		? await deutschlandTicketOfferForConnection({
			api, from: nodes[i].id, to: nodes[j].id, selected: dbConnection, options, pool,
		})
		: null
	const seller = preferredSeller(table.sellers[i][j], offer)
	const actualPrice = seller?.price ?? offer?.price ?? segmentPrice
	const covered = offer !== null && segmentPrice - actualPrice > 0.01
	return {
		from: nodes[i].name, to: nodes[j].name,
		fromId: nodes[i].id, toId: nodes[j].id,
		departure: nodes[i].departure, arrival: nodes[j].arrival,
		regularPrice: seller?.price ?? table.dbPrices[i][j] ?? segmentPrice,
		price: actualPrice,
		deutschlandTicketCoveredTravellers: covered ? search.holders : 0,
		...(seller ? { seller } : {}),
	}
}

const buildOption = async (search: SplitSearch, table: PriceTable, chain: NodePair[]): Promise<SplitOption | null> => {
	// A single segment is the through journey, not a split.
	if (chain.length < 2) {
		return null
	}
	const useDticket = search.holders > 0 && chain.length === 2 && search.dticketNodes.has(chain[0][1])
	const segments: SplitSegment[] = []
	for (const pair of chain) {
		const segment = await buildSegment(search, table, pair, useDticket)
		if (!segment) {
			return null
		}
		segments.push(segment)
	}
	const total = segments.reduce((sum, segment) => sum + segment.price, 0)
	if (search.originalPrice - total <= 0.01) {
		return null
	}
	return {
		vias: chain.slice(0, -1).map(([, j]) => search.nodes[j].name),
		segments,
		total,
		saving: search.originalPrice - total,
		allTransfers: chain.slice(1).every(([start]) => search.nodes[start].transfer),
	}
}

/** One option per set of split points, the cheaper when two chains share them, cheapest first. */
const viableOptions = async (search: SplitSearch, table: PriceTable, chains: NodePair[][]): Promise<SplitOption[]> => {
	const viable = new Map<string, SplitOption>()
	for (const chain of chains) {
		const option = await buildOption(search, table, chain)
		if (!option) {
			continue
		}
		const key = option.vias.join('|')
		const previous = viable.get(key)
		if (!previous || option.total < previous.total) {
			viable.set(key, option)
		}
	}
	return [...viable.values()].sort((a, b) => a.total - b.total)
}

const priorityNodes = (nodes: SplitNode[]): Set<number> => new Set(nodes
	.map((node, index) => ({ node, index }))
	.filter(entry => entry.node.deutschlandTicketPriority)
	.slice(0, 2)
	.map(entry => entry.index))

/**
 * Finds the cheapest way to cover one connection with a chain of tickets, of any
 * length. It prices every i->j sub-segment the budget allows and runs a shortest-
 * path DP over them, so a three-ticket split beats the best two-ticket one when
 * DB prices it lower - a strict generalisation of the old single-split scan.
 *
 * The through fare (node 0 -> last) is NOT re-fetched: it is `connection.price`,
 * so it seeds the DP as the "no split" cost and saves one request. Every other
 * pair costs one request, so K split candidates cost C(K+2, 2) - 1 requests
 * (K = 4 -> 14, comparable to the old scan's 12).
 *
 * Returns null when the question cannot be asked - no through price, a partial
 * one, or nothing to split at - and otherwise a result whose `options` (the
 * cheapest split plus every viable two-ticket alternative, from the same priced
 * data) may be empty. `connection.price` must be known.
 */
export const findSplit = async (
	api: DbApi,
	connection: Connection,
	{ origin, destination }: { origin: Station, destination: Station },
	options: FareOptions,
	{ maxCandidates = DEFAULT_MAX_CANDIDATES, concurrency = 2, spacingMs = 400, pool, onProgress, sellerResolver, vouchers = [] }: FindSplitOptions = {},
): Promise<SplitResult | null> => {
	// Comparing against a price that does not cover the whole journey would
	// manufacture a saving out of nothing.
	if (connection.price === null || connection.hasPartialPrice) {
		return null
	}
	const candidates = splitCandidates(connection, maxCandidates)
	if (candidates.length === 0) {
		return null
	}
	const holders = options.travellers.filter(traveller => traveller.deutschlandTicket === true).length
	const originalPrice = await throughReference({
		api, connection, throughFare: connection.price, origin, destination, options, pool, vouchers,
	})
	const nodes = splitNodes(connection, origin, destination, candidates)
	const search: SplitSearch = {
		api, connection, options, nodes, pool, sellerResolver, holders,
		dticketNodes: priorityNodes(nodes),
		originalPrice,
	}

	const pairs = segmentPairs(nodes.length)
	const sellerCandidates = sellerResolver ? pickStops(candidates, MAX_SELLER_SPLIT_CANDIDATES) : []
	const sellerPairs = sellerPairsFor(nodes, sellerCandidates)
	const checksTotal = pairs.length + sellerPairs.length

	let checked = 0
	const table = await priceDbPairs(search, pairs, {
		concurrency, spacingMs,
		onChecked: () => {
			checked++
			onProgress?.(checked, checksTotal)
		},
	})
	const sellerFailures = await applySellerOffers(search, table, sellerPairs, done => onProgress?.(pairs.length + done, checksTotal))

	return {
		options: await viableOptions(search, table, candidateChains(table.price, nodes.length - 1)),
		originalPrice,
		candidatesChecked: candidates.length,
		stopsTotal: usableStopCount(connection),
		...(sellerResolver ? { sellerCandidatesChecked: sellerCandidates.length, sellerFailures } : {}),
	}
}
