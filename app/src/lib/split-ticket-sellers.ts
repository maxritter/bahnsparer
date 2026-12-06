// Exact web-shop quotes for the tickets either side of a split point, offered
// only where they undercut DB's own fare for that exact movement.

import type { SplitSellerOffer } from './split-seller.js'
import type { SplitStop } from './split-ticket-candidates.js'
import { exactPart, nodeStation, type NodePair, type SplitNode } from './split-ticket-chains.js'
import type { PriceTable, SplitSearch } from './split-ticket-pricing.js'
import { runPool, type PoolResult } from './throttle.js'
import type { Connection } from './types.js'

/** Each seller candidate is asked for the two tickets either side of it. */
export const sellerPairsFor = (nodes: SplitNode[], sellerCandidates: SplitStop[]): NodePair[] => {
	const last = nodes.length - 1
	return sellerCandidates.flatMap((stop): NodePair[] => {
		const index = nodes.findIndex(node => node.id === stop.id)
		return [[0, index], [index, last]]
	})
}

const isUsableOffer = (offer: SplitSellerOffer | null): offer is SplitSellerOffer =>
	offer !== null && Number.isFinite(offer.price) && offer.price > 0

const undercuts = (offer: SplitSellerOffer, dbPrice: number | null): boolean =>
	dbPrice === null || offer.price < dbPrice

interface SellerPairResult {
	i: number
	j: number
	part: Connection | null
	offer: SplitSellerOffer | null
	failures: string[]
}

/**
 * Asks the sellers for every pair. Provider adapters own their pacing. Never
 * hold a DB pool slot while a seller opens its official quote flow; that can
 * deadlock nested requests.
 */
const quoteSellerPairs = (
	search: SplitSearch,
	sellerPairs: NodePair[],
	onProgress: (done: number) => void,
): Promise<Array<PoolResult<SellerPairResult>>> => {
	const { connection, nodes, options, sellerResolver } = search
	return runPool(sellerPairs.map(([i, j]) => async (): Promise<SellerPairResult> => {
		const part = exactPart(connection, nodes[i], nodes[j])
		if (!part || !sellerResolver) {
			return { i, j, part, offer: null, failures: [] }
		}
		const result = await sellerResolver({ connection: part, origin: nodeStation(nodes[i]), destination: nodeStation(nodes[j]), options })
		return { i, j, part, ...result }
	}), {
		concurrency: 2, spacingMs: 0, retries: 0,
		onProgress,
	})
}

/** A usable seller quote replaces the pair it undercuts. */
const adoptOffer = (table: PriceTable, { i, j, part, offer }: SellerPairResult): void => {
	if (part && isUsableOffer(offer) && undercuts(offer, table.price[i][j])) {
		table.sellers[i][j] = offer
		table.price[i][j] = offer.price
		table.matched[i][j] = part
	}
}

/**
 * Lets an exact web-shop quote replace a pair it undercuts, and reports the
 * shops that could not answer.
 */
export const applySellerOffers = async (
	search: SplitSearch,
	table: PriceTable,
	sellerPairs: NodePair[],
	onProgress: (done: number) => void,
): Promise<string[]> => {
	const failures = new Set<string>()
	for (const result of await quoteSellerPairs(search, sellerPairs, onProgress)) {
		if (!result.ok) {
			failures.add('Ticket-Shops')
			continue
		}
		for (const name of result.value.failures) {
			failures.add(name)
		}
		adoptOffer(table, result.value)
	}
	return [...failures]
}
