import { activeFilterChips } from './FilterBar.js'
import { travellerSummary } from '../lib/labels.js'
import {
	ALL_PRODUCTS, LONG_DISTANCE_PRODUCTS, REGIONAL_PRODUCTS, type CalendarCell, type FareFilters, type FareOptions, type Traveller,
} from '../lib/types.js'
import type { OperatorProvider } from '../lib/operators.js'

const SEPARATOR = ' \u00b7 '

const joinParts = (parts: Array<string | null | undefined | false>): string => parts.filter(Boolean).join(SEPARATOR)

const CARD_SUMMARY_NAME: Record<string, string> = {
	VC_AT: 'Vorteilscard',
	KTO_AT: 'KlimaTicket \u00d6',
	HT_CH: 'Halbtax',
	GA_CH: 'SBB GA',
	NS40_NL: 'NS 40 %',
	NS100_NL: 'NS 100 %',
}

const cardSummaryName = (kind: string): string =>
	CARD_SUMMARY_NAME[kind] ?? kind.replace(/^BCB(\d+)$/, 'BC Business $1').replace(/^BC(\d+)$/, 'BC $1')

/** "BC 25", "2 mit BC 50" or "2 mit BahnCard" - the party's cards in two words. */
export const bahnCardSummary = (travellers: Traveller[]): string | null => {
	const cards = travellers.flatMap(traveller => (traveller.bahncard ? [traveller.bahncard] : []))
	if (cards.length === 0) {
		return null
	}
	// The class the card was bought for does not change what it is called.
	const kinds = [...new Set(cards.map(card => card.replace(/_[12]$/, '')))]
	const allDbCards = cards.every(card => card.startsWith('BC'))
	const name = kinds.length === 1
		? cardSummaryName(kinds[0])
		: (allDbCards ? 'BahnCard' : 'Erm\u00e4\u00dfigung')
	return cards.length === travellers.length && kinds.length === 1 ? name : `${cards.length} mit ${name}`
}

const classLabel = (options: FareOptions): string => (options.firstClass ? '1. Klasse' : '2. Klasse')

/** "1 Erwachsener - BC 25 - 2. Klasse" - who travels, as a mark of its own (Tag head, T3). */
export const partySummary = (options: FareOptions): string => [
	travellerSummary(options.travellers.map(traveller => traveller.type)),
	bahnCardSummary(options.travellers),
	classLabel(options),
].filter((part): part is string => part !== null && part !== '').join(SEPARATOR)

const isLongDistanceOnly = (products: FareOptions['products']): boolean =>
	products.length === LONG_DISTANCE_PRODUCTS.length && products.every(product => LONG_DISTANCE_PRODUCTS.includes(product))

const isRegionalOnly = (products: FareOptions['products']): boolean =>
	products.length > 0 && products.every(product => REGIONAL_PRODUCTS.includes(product))

/** The search-shaping facts that change which prices a day shows: train choice and changes. */
const trainChoiceSummary = (options: FareOptions): string | null => {
	if (options.products.length === 1 && options.products[0] === 'ICE') {
		return 'nur ICE'
	}
	if (isLongDistanceOnly(options.products)) {
		return 'Fernverkehr'
	}
	if (isRegionalOnly(options.products)) {
		return 'Nur Nahverkehr'
	}
	return options.products.length < ALL_PRODUCTS.length ? 'Zugauswahl angepasst' : null
}

/** "direkt", "max. 1 Umstieg" or nothing when changes are not limited. */
const transfersFact = (maxTransfers: number | null): string | null => {
	if (maxTransfers === 0) {
		return 'direkt'
	}
	if (maxTransfers === null) {
		return null
	}
	return `max. ${maxTransfers} ${maxTransfers === 1 ? 'Umstieg' : 'Umstiege'}`
}

const firstClassComparison = (options: FareOptions, compareFirstClass: boolean): string | null =>
	(!options.firstClass && compareFirstClass ? '1. Klasse im Vergleich' : null)

/** "2 mit D-Ticket", or nothing when nobody holds one. */
const ticketHoldersFact = (travellers: Traveller[]): string | null => {
	const holders = travellers.filter(traveller => traveller.deutschlandTicket === true).length
	return holders > 0 ? `${holders} mit D-Ticket` : null
}

const viaLabel = (stop: FareOptions['via'][number]): string => {
	const dwell = stop.dwellMinutes === null ? '' : ` (mind. ${stop.dwellMinutes} min)`
	return `\u00fcber ${stop.name}${dwell}`
}

export const searchFacts = (options: FareOptions): string[] => [
	trainChoiceSummary(options),
	transfersFact(options.maxTransfers),
].filter((part): part is string => part !== null)

/** "1 Erwachsener - 2. Klasse - 1. Klasse im Vergleich": the query's one line. */
export const optionSummary = (options: FareOptions, compareFirstClass: boolean): string => joinParts([
	// Travellers first: who is going is the summary's subject, the class an
	// attribute of it - the design reads "1 Erwachsener - BC 25 - 2. Klasse".
	travellerSummary(options.travellers.map(traveller => traveller.type)),
	bahnCardSummary(options.travellers),
	classLabel(options),
	firstClassComparison(options, compareFirstClass),
	trainChoiceSummary(options),
	transfersFact(options.maxTransfers),
	ticketHoldersFact(options.travellers),
	options.bikeCarriage && 'Fahrrad',
	options.deutschlandTicketOnly && 'nur D-Ticket',
	options.arriveBy && 'nach Ankunft',
	...options.via.map(stop => `\u00fcber ${stop.name}`),
])

export const travellerOptionSummary = (options: FareOptions, compareFirstClass: boolean): string => joinParts([
	partySummary(options),
	firstClassComparison(options, compareFirstClass),
	ticketHoldersFact(options.travellers),
	options.deutschlandTicketOnly && 'nur D-Ticket',
	options.bikeCarriage && 'Fahrrad',
])

const minTransferFact = (minutes: number | null): string | null =>
	(minutes === null ? null : `mind. ${minutes} min Umsteigezeit`)

export const connectionOptionSummary = (options: FareOptions, filters: FareFilters, operators: OperatorProvider[]): string => {
	const active = activeFilterChips(filters, operators)
	const detour = active.find(label => label.startsWith('Umweg'))
	const other = active.filter(label => label !== detour)
	return joinParts([
		trainChoiceSummary(options) ?? 'Alle Zugarten',
		transfersFact(options.maxTransfers),
		minTransferFact(options.minTransferMinutes),
		options.arriveBy && 'Ankunftssuche',
		...options.via.map(viaLabel),
		detour,
		other[0],
		other.length > 1 && `+${other.length - 1}`,
	])
}

const isComparableCell = (cell: CalendarCell): cell is CalendarCell & { price: number } =>
	!cell.past && cell.partial !== true && typeof cell.price === 'number'

export const cheapestOf = (cells: CalendarCell[]): number | null => {
	let best: number | null = null
	for (const cell of cells) {
		if (isComparableCell(cell) && (best === null || cell.price < best)) {
			best = cell.price
		}
	}
	return best
}
