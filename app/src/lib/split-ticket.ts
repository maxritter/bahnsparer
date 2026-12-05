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

import { runPool, type RequestPool } from './throttle.js'
import type { DbApi } from './db-api.js'
import { deutschlandTicketOfferForConnection } from './dticket.js'
import { uicFromLid } from './provider-network.js'
import type { SplitSellerOffer, SplitSellerResolver } from './split-seller.js'
import { sellerQuoteRequestForConnection } from './seller-request.js'
import { sellerItinerariesMatch } from './seller-match.js'
import { applyVoucher, type DbVoucher } from './voucher.js'
import {
	hasDeutschlandTicket, LONG_DISTANCE_PRODUCTS, REGIONAL_PRODUCTS,
	type Connection, type FareOptions, type Station, type Stopover,
} from './types.js'

// Four split candidates -> six nodes -> C(6,2) - 1 = 14 priced pairs, comparable
// to the old single-split scan's 12 requests, but now feeding the full DP.
export const DEFAULT_MAX_CANDIDATES = 4
/** Exact web-shop quotes are much more expensive than DB fare requests. */
export const MAX_SELLER_SPLIT_CANDIDATES = 2

/** A stopover the journey could be split at. */
export interface SplitStop extends Stopover {
	/**
	 * The original journey already changes trains here. Such a split needs no
	 * same-train argument at all, which is why the budget goes to these first.
	 */
	transfer: boolean
	/** Country boundary or regional/long-distance transition. */
	deutschlandTicketPriority: boolean
	internationalBoundary?: boolean
}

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

/**
 * Stops the journey passes, with a change's two records folded into one.
 *
 * DB lists a change twice: the arriving leg's last stop carries only an arrival,
 * the departing leg's first stop only the onward departure. Read separately,
 * neither half has both times - so the change, the one split point that needs no
 * same-train proof, would be dropped. Only ADJACENT records are folded: a train
 * that returns to a station later in the journey is not a change, and pairing
 * the first arrival with the second departure would leave the stretch between
 * them covered by neither ticket.
 */
const mergeStops = (stopovers: Stopover[]): SplitStop[] => {
	const stops: SplitStop[] = []
	for (const stop of stopovers) {
		if (!stop.id) continue
		const previous = stops[stops.length - 1]
		if (previous && previous.id === stop.id) {
			previous.arrival = previous.arrival ?? stop.arrival
			previous.departure = stop.departure ?? previous.departure
			previous.transfer = true
			continue
		}
		stops.push({ ...stop, transfer: false, deutschlandTicketPriority: false })
	}
	return stops
}

/** `count` entries spread evenly across `list`, both ends kept. */
const spread = <T>(list: T[], count: number): T[] => {
	if (count <= 0) return []
	if (list.length <= count) return list
	if (count === 1) return [list[0]]
	const step = (list.length - 1) / (count - 1)
	return Array.from({ length: count }, (_, index) => list[Math.round(index * step)])
}

/**
 * Which stops get the request budget. Changes come first - a split there is
 * always usable, and DB prices the two halves independently anyway - then the
 * remaining through-stops evenly spread, so a long route is sampled across its
 * length rather than only near the origin.
 */
const pickStops = (stops: SplitStop[], max: number): SplitStop[] => {
	if (stops.length <= max) return stops
	const chosen = new Set([
		...stops.filter(stop => stop.transfer),
		...stops.filter(stop => !stop.transfer && (stop.internationalBoundary || stop.deutschlandTicketPriority)),
	].slice(0, max))
	const rest = stops.filter(stop => !chosen.has(stop))
	for (const stop of spread(rest, max - chosen.size)) chosen.add(stop)
	// Journey order, not selection order, so the UI can list them front to back.
	return stops.filter(stop => chosen.has(stop))
}

/**
 * Intermediate stops that could serve as a split point. The first and last stop
 * are excluded - splitting there is the original journey.
 */
export const splitCandidates = (connection: Connection, max = DEFAULT_MAX_CANDIDATES): SplitStop[] => {
	const stops = mergeStops(connection.stopovers)
	const regional = new Set<string>(REGIONAL_PRODUCTS)
	const longDistance = new Set<string>(LONG_DISTANCE_PRODUCTS)
	const trainLegs = connection.legs.filter(one => one.product !== 'WALK')
	for (let index = 0; index < trainLegs.length - 1; index++) {
		const left = trainLegs[index]
		const right = trainLegs[index + 1]
		const targetedTransition =
			(regional.has(left.product) && longDistance.has(right.product)) ||
			(longDistance.has(left.product) && regional.has(right.product))
		if (!targetedTransition) continue
		const extId = left.toExtId ?? right.fromExtId
		if (!extId) continue
		const stop = stops.find(candidate => candidate.extId === extId)
		if (stop) stop.deutschlandTicketPriority = true
	}
	for (let index = 0; index < stops.length - 1; index++) {
		const left = stops[index].extId.slice(0, 2)
		const right = stops[index + 1].extId.slice(0, 2)
		if (/^\d{7}$/.test(stops[index].extId) && /^\d{7}$/.test(stops[index + 1].extId) && left !== right) {
			stops[index].internationalBoundary = true
			stops[index + 1].internationalBoundary = true
		}
		if (left === right || (left !== '80' && right !== '80')) continue
		stops[index].deutschlandTicketPriority = true
		stops[index + 1].deutschlandTicketPriority = true
	}
	const seen = new Set<string>()
	const candidates: SplitStop[] = []
	for (const stop of stops) {
		if (!stop.arrival || !stop.departure) continue
		// Endpoints of the whole journey are not split points.
		if (stop.arrival <= connection.departure || stop.departure >= connection.arrival) continue
		if (seen.has(stop.id)) continue
		seen.add(stop.id)
		candidates.push(stop)
	}
	return pickStops(candidates, max)
}

/** Every stop the journey could in principle be split at, before the budget. */
const usableStopCount = (connection: Connection): number =>
	splitCandidates(connection, Number.MAX_SAFE_INTEGER).length

/** Two ISO timestamps referring to the same minute. */
const sameMinute = (a: string, b: string): boolean =>
	Math.abs(new Date(a).getTime() - new Date(b).getTime()) < 60_000

/**
 * Finds the journey in `candidates` that is the same train movement as the
 * original: identical departure and arrival instants.
 */
const matchSegment = (candidates: Connection[], departure: string, arrival: string): Connection | null =>
	candidates.find(candidate =>
		sameMinute(candidate.departure, departure) &&
		sameMinute(candidate.arrival, arrival) &&
		candidate.price !== null &&
		// A partial fare covers only the stretch DB can sell. Adding two of them
		// up and calling the result a saving is exactly how a split-ticket
		// feature sends someone to a checkout that charges more.
		!candidate.hasPartialPrice) ?? null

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

/** One node of the DP: an endpoint or a split point, with its through times. */
interface SplitNode {
	id: string
	extId: string
	name: string
	uic?: string
	/** When a ticket STARTING here leaves, on the original journey. */
	departure: string
	/** When a ticket ENDING here arrives, on the original journey. */
	arrival: string
	/** The original journey changes trains here (so a split here is always usable). */
	transfer: boolean
	deutschlandTicketPriority: boolean
}

const nodeStation = (node: SplitNode): Station => ({
	id: node.id, extId: node.extId, name: node.name,
	...(node.uic || uicFromLid(node.id) ? { uic: node.uic ?? uicFromLid(node.id) as string } : {}),
})

/** Slice the selected movement, never a different cheaper departure from a day search. */
const exactPart = (connection: Connection, from: SplitNode, to: SplitNode): Connection | null => {
	const start = Date.parse(from.departure)
	const end = Date.parse(to.arrival)
	if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null
	const legs = connection.legs.filter(leg =>
		Date.parse(leg.departure) < end && Date.parse(leg.arrival) > start)
	const first = legs[0]
	const last = legs.at(-1)
	if (!first || !last || first.product === 'WALK' || last.product === 'WALK' ||
		Date.parse(first.departure) > start || Date.parse(last.arrival) < end) return null
	const origin = nodeStation(from)
	const destination = nodeStation(to)
	return {
		...connection, departure: from.departure, arrival: to.arrival, durationMs: end - start,
		price: null, hasPartialPrice: false, refreshToken: undefined,
		endpoints: { origin, destination },
		legs: legs.map((leg, index) => ({
			...leg,
			...(index === 0 ? { from: from.name, fromExtId: from.extId, fromUic: origin.uic ?? null, departure: from.departure } : {}),
			...(index === legs.length - 1 ? { to: to.name, toExtId: to.extId, toUic: destination.uic ?? null, arrival: to.arrival } : {}),
		})),
		changes: Math.max(0, legs.filter(leg => leg.product !== 'WALK').length - 1),
		stopovers: connection.stopovers.filter(stop => {
			const time = Date.parse(stop.arrival ?? stop.departure ?? '')
			return time >= start && time <= end
		}),
	}
}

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
	origin: Station,
	destination: Station,
	options: FareOptions,
	{ maxCandidates = DEFAULT_MAX_CANDIDATES, concurrency = 2, spacingMs = 400, pool, onProgress, sellerResolver, vouchers = [] }: FindSplitOptions = {},
): Promise<SplitResult | null> => {
	// Comparing against a price that does not cover the whole journey would
	// manufacture a saving out of nothing.
	if (connection.price === null || connection.hasPartialPrice) return null
	const candidates = splitCandidates(connection, maxCandidates)
	if (candidates.length === 0) return null
	const holders = options.travellers.filter(traveller => traveller.deutschlandTicket === true).length
	const throughOffer = hasDeutschlandTicket(options.travellers)
		? await deutschlandTicketOfferForConnection(
			api, origin.id, destination.id, connection, options, pool,
		)
		: null
	const throughPrice = throughOffer?.price ?? connection.price
	const originalPrice = applyVoucher(throughPrice, vouchers)?.price ?? throughPrice

	const nodes: SplitNode[] = [
		{
			id: origin.id, extId: origin.extId, name: origin.name,
			...(origin.uic ? { uic: origin.uic } : {}),
			departure: connection.departure, arrival: connection.departure,
			transfer: false, deutschlandTicketPriority: false,
		},
		...candidates.map((stop): SplitNode => ({
			id: stop.id, extId: stop.extId, name: stop.name,
			departure: stop.departure as string, arrival: stop.arrival as string,
			transfer: stop.transfer,
			deutschlandTicketPriority: stop.deutschlandTicketPriority,
		})),
		{
			id: destination.id, extId: destination.extId, name: destination.name,
			...(destination.uic ? { uic: destination.uic } : {}),
			departure: connection.arrival, arrival: connection.arrival,
			transfer: false, deutschlandTicketPriority: false,
		},
	]
	const n = nodes.length
	const last = n - 1

	// Every pair except the through fare (0 -> last), which is already known.
	const pairs: Array<[number, number]> = []
	for (let i = 0; i < n; i++) {
		for (let j = i + 1; j < n; j++) {
			if (i === 0 && j === last) continue
			pairs.push([i, j])
		}
	}
	const sellerCandidates = sellerResolver ? pickStops(candidates, MAX_SELLER_SPLIT_CANDIDATES) : []
	const sellerPairs = sellerCandidates.flatMap(stop => {
		const index = nodes.findIndex(node => node.id === stop.id)
		return [[0, index], [index, last]] as Array<[number, number]>
	})
	const checksTotal = pairs.length + sellerPairs.length

	const price: Array<Array<number | null>> = nodes.map(() => nodes.map(() => null))
	const matched: Array<Array<Connection | null>> = nodes.map(() => nodes.map(() => null))
	price[0][last] = originalPrice
	matched[0][last] = connection

	let checked = 0
	const results = await runPool<{ i: number, j: number, match: Connection | null }>(
		pairs.map(([i, j]) => async () => {
			const legs = await api.journeysAt(nodes[i].id, nodes[j].id, nodes[i].departure, options)
			checked++
			onProgress?.(checked, checksTotal)
			// Same movement as the original: the sub-journey with these exact
			// endpoints. A partial fare is excluded inside matchSegment.
			const expected = exactPart(connection, nodes[i], nodes[j])
			const expectedRequest = expected && sellerQuoteRequestForConnection(expected, nodeStation(nodes[i]), nodeStation(nodes[j]), options)
			const exactLegs = expectedRequest ? legs.filter(candidate => {
				const request = sellerQuoteRequestForConnection(candidate, nodeStation(nodes[i]), nodeStation(nodes[j]), options)
				return request !== null && sellerItinerariesMatch(request.itinerary, expectedRequest.itinerary)
			}) : legs
			const match = matchSegment(exactLegs, nodes[i].departure, nodes[j].arrival)
			return { i, j, match }
		}),
		{ concurrency, spacingMs, pool },
	)
	for (const result of results) {
		if (!result.ok) continue
		matched[result.value.i][result.value.j] = result.value.match
		price[result.value.i][result.value.j] = result.value.match?.price ?? null
	}

	const dbMatched = matched.map(row => [...row])
	const dbPrices = price.map(row => [...row])
	const sellers: Array<Array<SplitSellerOffer | null>> = nodes.map(() => nodes.map(() => null))
	const sellerFailures = new Set<string>()
	// Provider adapters own their pacing. Never hold a DB pool slot while a
	// seller opens its official quote flow; that can deadlock nested requests.
	const sellerResults = await runPool(sellerPairs.map(([i, j]) => async () => {
		const part = exactPart(connection, nodes[i], nodes[j])
		if (!part || !sellerResolver) return { i, j, part, offer: null, failures: [] as string[] }
		const result = await sellerResolver({ connection: part, origin: nodeStation(nodes[i]), destination: nodeStation(nodes[j]), options })
		return { i, j, part, ...result }
	}), {
		concurrency: 2, spacingMs: 0, retries: 0,
		onProgress: done => onProgress?.(pairs.length + done, checksTotal),
	})
	for (const result of sellerResults) {
		if (!result.ok) { sellerFailures.add('Ticket-Shops'); continue }
		const { i, j, part, offer, failures } = result.value
		for (const name of failures) sellerFailures.add(name)
		if (!part || !offer || !Number.isFinite(offer.price) || offer.price <= 0 ||
			(price[i][j] !== null && offer.price >= (price[i][j] as number))) continue
		sellers[i][j] = offer
		price[i][j] = offer.price
		matched[i][j] = part
	}

	// Shortest-path DP: dp[j] is the cheapest total to reach node j from the origin.
	const dp = Array(n).fill(Number.POSITIVE_INFINITY)
	const prev = Array(n).fill(-1)
	dp[0] = 0
	for (let j = 1; j < n; j++) {
		for (let i = 0; i < j; i++) {
			const segmentPrice = price[i][j]
			if (segmentPrice === null) continue
			if (dp[i] + segmentPrice < dp[j]) { dp[j] = dp[i] + segmentPrice; prev[j] = i }
		}
	}

	const dticketNodes = new Set(nodes
		.map((node, index) => ({ node, index }))
		.filter(entry => entry.node.deutschlandTicketPriority)
		.slice(0, 2)
		.map(entry => entry.index))

	const buildOption = async (chain: Array<[number, number]>): Promise<SplitOption | null> => {
		// A single segment is the through journey, not a split.
		if (chain.length < 2) return null
		const useDticket = holders > 0 && chain.length === 2 && dticketNodes.has(chain[0][1])
		const segments: SplitSegment[] = []
		for (const [i, j] of chain) {
			const segmentPrice = price[i][j]
			const segmentConnection = matched[i][j]
			if (segmentPrice === null || segmentConnection === null) return null
			let seller = sellers[i][j]
			const offer = useDticket && dbMatched[i][j]
				? await deutschlandTicketOfferForConnection(
					api,
					nodes[i].id,
					nodes[j].id,
					dbMatched[i][j] as Connection,
					options,
					pool,
				)
				: null
			if (seller && offer && offer.price < seller.price) seller = null
			const actualPrice = seller?.price ?? offer?.price ?? segmentPrice
			segments.push({
				from: nodes[i].name, to: nodes[j].name,
				fromId: nodes[i].id, toId: nodes[j].id,
				departure: nodes[i].departure, arrival: nodes[j].arrival,
				regularPrice: seller ? seller.price : dbPrices[i][j] ?? segmentPrice,
				price: actualPrice,
				deutschlandTicketCoveredTravellers:
					offer && segmentPrice - actualPrice > 0.01 ? holders : 0,
				...(seller ? { seller } : {}),
			})
		}
		const total = segments.reduce((sum, segment) => sum + segment.price, 0)
		if (originalPrice - total <= 0.01) return null
		return {
			vias: chain.slice(0, -1).map(([, j]) => nodes[j].name),
			segments,
			total,
			saving: originalPrice - total,
			allTransfers: chain.slice(1).every(([start]) => nodes[start].transfer),
		}
	}

	// The cheapest chain, plus every two-ticket split - all from the priced pairs.
	const chains: Array<Array<[number, number]>> = []
	if (dp[last] < Number.POSITIVE_INFINITY) {
		const cheapestChain: Array<[number, number]> = []
		for (let k = last; k > 0; k = prev[k]) cheapestChain.unshift([prev[k], k])
		chains.push(cheapestChain)
	}
	for (let c = 1; c < last; c++) {
		if (price[0][c] !== null && price[c][last] !== null) chains.push([[0, c], [c, last]])
	}

	const viable = new Map<string, SplitOption>()
	for (const chain of chains) {
		const option = await buildOption(chain)
		if (!option) continue
		const key = option.vias.join('|')
		const previous = viable.get(key)
		if (!previous || option.total < previous.total) viable.set(key, option)
	}

	return {
		options: [...viable.values()].sort((a, b) => a.total - b.total),
		originalPrice,
		candidatesChecked: candidates.length,
		stopsTotal: usableStopCount(connection),
		...(sellerResolver ? { sellerCandidatesChecked: sellerCandidates.length, sellerFailures: [...sellerFailures] } : {}),
	}
}
