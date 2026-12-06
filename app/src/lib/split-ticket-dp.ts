// The shortest-path DP over priced ticket pairs: which pairs to price, and the
// chains of tickets worth turning into split options.

import type { Chain, Matrix, NodePair } from './split-ticket-chains.js'

/** Every pair except the through fare (0 -> last), which is already known. */
export const segmentPairs = (size: number): NodePair[] => {
	const last = size - 1
	const pairs: NodePair[] = []
	for (let i = 0; i < size; i++) {
		for (let j = i + 1; j < size; j++) {
			if (i !== 0 || j !== last) {
				pairs.push([i, j])
			}
		}
	}
	return pairs
}

/** Shortest-path DP: the cheapest chain of priced tickets from the origin to the last node. */
const cheapestChain = (price: Matrix<number>, last: number): Chain | null => {
	const size = last + 1
	// dp[j] is the cheapest total to reach node j from the origin.
	const dp = new Array<number>(size).fill(Number.POSITIVE_INFINITY)
	const prev = new Array<number>(size).fill(-1)
	dp[0] = 0
	for (let j = 1; j < size; j++) {
		for (let i = 0; i < j; i++) {
			const segmentPrice = price[i][j]
			if (segmentPrice !== null && dp[i] + segmentPrice < dp[j]) {
				dp[j] = dp[i] + segmentPrice
				prev[j] = i
			}
		}
	}
	const reachable = dp[last] < Number.POSITIVE_INFINITY
	if (!reachable) {
		return null
	}
	const chain: Chain = []
	for (let k = last; k > 0; k = prev[k]) {
		chain.unshift([prev[k], k])
	}
	return chain
}

/** The cheapest chain, plus every two-ticket split - all from the priced pairs. */
export const candidateChains = (price: Matrix<number>, last: number): Chain[] => {
	const chains: Chain[] = []
	const cheapest = cheapestChain(price, last)
	if (cheapest) {
		chains.push(cheapest)
	}
	for (let c = 1; c < last; c++) {
		if (price[0][c] !== null && price[c][last] !== null) {
			chains.push([[0, c], [c, last]])
		}
	}
	return chains
}
