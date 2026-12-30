import { ALL_PRODUCTS, type BahnCard, type ProductKey, type Traveller, type TravellerType } from './types.js'
import type { ShopStation } from './shop-link.js'

// ---------------------------------------------------------------------------
// Reading a link back in
// ---------------------------------------------------------------------------

/**
 * Everything a pasted bahn.de link can tell us about a search.
 *
 * This is the shortest path from "I already found the train on bahn.de" to a
 * price watch: the traveller copies the address bar, pastes it here, and the
 * route, class, travellers and date arrive without a single station lookup.
 */
export interface ParsedShopLink {
	origin: ShopStation
	destination: ShopStation
	/** Berlin wall-clock departure, when the link carried one. */
	departure: string | null
	/** Travel day of the return leg, when the link was a round trip. */
	returnDay: string | null
	firstClass: boolean
	travellers: Traveller[]
	bikeCarriage: boolean
	deutschlandTicketOnly: boolean
	maxTransfers: number | null
	products: ProductKey[]
}

const TRAVELLER_BY_CODE: Record<number, TravellerType> = {
	13: 'ERWACHSENER',
	12: 'SENIOR',
	9: 'JUGENDLICHER',
	10: 'KIND',
	11: 'KIND',
	8: 'KLEINKIND',
	14: 'HUND',
}

const CARD_BY_CODE: Record<string, BahnCard> = {
	'17|KLASSE_2': 'BC25_2',
	'17|KLASSE_1': 'BC25_1',
	'23|KLASSE_2': 'BC50_2',
	'23|KLASSE_1': 'BC50_1',
	'19|KLASSE_2': 'BCB25_2',
	'19|KLASSE_1': 'BCB25_1',
	'18|KLASSE_2': 'BCB50_2',
	'18|KLASSE_1': 'BCB50_1',
	'20|KLASSENLOS': 'VC_AT',
	'7|KLASSE_2': 'KTO_AT',
	'21|KLASSENLOS': 'HT_CH',
	'1|KLASSE_2': 'GA_CH_2',
	'1|KLASSE_1': 'GA_CH_1',
	'22|KLASSENLOS': 'NS40_NL',
	'34|KLASSENLOS': 'NS100_NL',
}

const RETURN_DAY = /^\d{4}-\d{2}-\d{2}/

/** The product at a `vm` index, or nothing for a code outside bahn.de's list. */
const productAt = (code: string): ProductKey[] => {
	const index = Number(code)
	return Number.isInteger(index) && index >= 0 && index < ALL_PRODUCTS.length ? [ALL_PRODUCTS[index]] : []
}

/** Hand-parsed rather than via URL/URLSearchParams, which the runner lacks. */
const hashParams = (link: string): Record<string, string> => {
	const hash = link.indexOf('#')
	if (hash === -1) {
		return {}
	}
	const params: Record<string, string> = {}
	for (const pair of link.slice(hash + 1).split('&')) {
		const eq = pair.indexOf('=')
		if (eq <= 0) {
			continue
		}
		try {
			params[pair.slice(0, eq)] = decodeURIComponent(pair.slice(eq + 1))
		} catch {
			params[pair.slice(0, eq)] = pair.slice(eq + 1)
		}
	}
	return params
}

const parseTravellers = (raw: string | undefined): Traveller[] => {
	const travellers: Traveller[] = []
	for (const group of (raw ?? '').split(',')) {
		const parts = group.split(':')
		if (parts.length < 4) {
			continue
		}
		const type = TRAVELLER_BY_CODE[Number(parts[0])]
		if (!type) {
			continue
		}
		const bahncard = CARD_BY_CODE[`${Number(parts[1])}|${parts[2]}`] ?? null
		const count = Math.max(1, Math.min(9, Number(parts[3]) || 1))
		for (let i = 0; i < count; i++) {
			travellers.push({ type, bahncard })
		}
	}
	return travellers
}

const returnDayOf = (rd: string | undefined): string | null =>
	rd !== undefined && RETURN_DAY.test(rd) ? rd.slice(0, 10) : null

/**
 * Parses a bahn.de search link. Returns null when it is not one, or when it
 * lacks the location ids - a link without `soid`/`zoid` silently loses the
 * date and lands on an empty result page, so accepting one would be worse than
 * refusing it.
 */
export const parseShopLink = (link: string): ParsedShopLink | null => {
	if (!/bahn\.de\//.test(link)) {
		return null
	}
	const params = hashParams(link)
	if (!params.soid || !params.zoid) {
		return null
	}

	const products = (params.vm ?? '').split(',').flatMap(productAt)

	const travellers = parseTravellers(params.r)

	return {
		origin: { name: params.so ?? '', id: params.soid },
		destination: { name: params.zo ?? '', id: params.zoid },
		departure: params.hd ?? null,
		// Only the day. `rd` carries a time, but bahn.de defaults it to 12:00 for
		// a return the traveller has not picked a train for yet, and importing
		// that as a departure would silently narrow the search to the afternoon.
		returnDay: returnDayOf(params.rd),
		firstClass: params.kl === '1',
		travellers: travellers.length > 0 ? travellers : [{ type: 'ERWACHSENER', bahncard: null }],
		bikeCarriage: params.fm === 'true',
		// `dlt` is the filter under bahn.de's current semantics (see the header of shop-link.ts);
		// `dltv` is ownership and must not be imported as a restriction.
		deutschlandTicketOnly: params.dlt === 'true',
		maxTransfers: params.d === 'true' ? 0 : null,
		products: products.length > 0 ? products : [...ALL_PRODUCTS],
	}
}
