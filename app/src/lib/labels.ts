// German labels and date formatting.
//
// Every date is formatted by hand. `Intl` does not exist in the Background
// Runner's JS engine, and a module-level `Intl.DateTimeFormat` anywhere in
// src/lib once killed the runner for every event, not just the one that
// formatted a date. Source stays ASCII-only, so umlauts are escapes.

import type { BahnCard, ProductKey, TravellerType } from './types.js'

export const WEEKDAYS_SHORT = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']
export const WEEKDAYS_LONG = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag']
export const MONTHS_SHORT = ['Jan', 'Feb', 'M\u00e4r', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez']
export const MONTHS_LONG = [
	'Januar', 'Februar', 'M\u00e4rz', 'April', 'Mai', 'Juni',
	'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember',
]

/** "Donnerstag, 20. August" */
export const longDate = (isoDay: string): string => {
	const date = new Date(`${isoDay}T12:00:00Z`)
	const weekday = WEEKDAYS_LONG[(date.getUTCDay() + 6) % 7]
	return `${weekday}, ${date.getUTCDate()}. ${MONTHS_LONG[date.getUTCMonth()]}`
}

/** "Do, 20. Aug." */
export const shortDate = (isoDay: string): string => {
	const date = new Date(`${isoDay}T12:00:00Z`)
	const weekday = WEEKDAYS_SHORT[(date.getUTCDay() + 6) % 7]
	return `${weekday}, ${date.getUTCDate()}. ${MONTHS_SHORT[date.getUTCMonth()]}.`
}

export const monthName = (isoDay: string): string =>
	MONTHS_LONG[new Date(`${isoDay}T12:00:00Z`).getUTCMonth()]

/** A bare `YYYY-MM` as "Jan 2026", for naming the window a statistic covers. */
export const monthLabel = (month: string): string => {
	const [year, index] = month.split('-').map(Number)
	return MONTHS_SHORT[index - 1] ? `${MONTHS_SHORT[index - 1]} ${year}` : month
}

export const TRAVELLER_LABELS: Record<TravellerType, string> = {
	ERWACHSENER: '27 bis 64 Jahre',
	SENIOR: 'Ab 65 Jahren',
	JUGENDLICHER: '15 bis 26 Jahre',
	KIND: 'Kind (6 bis 14 Jahre)',
	KLEINKIND: 'Kind (0 bis 5 Jahre)',
	HUND: 'Hund',
}

/**
 * The types a user may add. Under-6s ride free at DB (requiring at least one
 * paying traveller), and are selectable so families can pass them to bahn.de
 * when booking seats in the Kleinkindabteil.
 */
export const SELECTABLE_TRAVELLERS: TravellerType[] =
	['ERWACHSENER', 'SENIOR', 'JUGENDLICHER', 'KIND', 'KLEINKIND', 'HUND']

/** True for traveller types that can hold a discount card. */
export const CAN_HOLD_BAHNCARD = (type: TravellerType): boolean =>
	type === 'ERWACHSENER' || type === 'SENIOR' || type === 'JUGENDLICHER'

export const BAHNCARD_LABELS: Record<BahnCard, string> = {
	BC25_2: 'BahnCard 25, 2. Kl.',
	BC25_1: 'BahnCard 25, 1. Kl.',
	BC50_2: 'BahnCard 50, 2. Kl.',
	BC50_1: 'BahnCard 50, 1. Kl.',
	BCB25_2: 'BC Business 25, 2. Kl.',
	BCB25_1: 'BC Business 25, 1. Kl.',
	BCB50_2: 'BC Business 50, 2. Kl.',
	BCB50_1: 'BC Business 50, 1. Kl.',
	VC_AT: '\u00d6BB Vorteilscard',
	KTO_AT: 'KlimaTicket \u00d6',
	HT_CH: 'SBB Halbtax',
	GA_CH_2: 'SBB GA, 2. Kl.',
	GA_CH_1: 'SBB GA, 1. Kl.',
	NS40_NL: 'NS 40 %',
	NS100_NL: 'NS 100 %',
}

export const BAHNCARD_ORDER: BahnCard[] =
	['BC25_2', 'BC25_1', 'BC50_2', 'BC50_1', 'BCB25_2', 'BCB25_1', 'BCB50_2', 'BCB50_1']

/** International rail discount cards verified live against DB stammdaten and bahn.de. */
export const INTERNATIONAL_CARD_ORDER: BahnCard[] =
	['VC_AT', 'KTO_AT', 'HT_CH', 'GA_CH_2', 'GA_CH_1', 'NS40_NL', 'NS100_NL']

export const ALL_DISCOUNT_CARDS: BahnCard[] = [...BAHNCARD_ORDER, ...INTERNATIONAL_CARD_ORDER]

export const isDiscountCard = (value: unknown): value is BahnCard =>
	typeof value === 'string' && Object.prototype.hasOwnProperty.call(BAHNCARD_LABELS, value)

export const PRODUCT_LABELS: Record<ProductKey, string> = {
	ICE: 'ICE',
	EC_IC: 'IC / EC',
	IR: 'IR / D',
	REGIONAL: 'Nahverkehr',
	SBAHN: 'S-Bahn',
	BUS: 'Bus',
	SCHIFF: 'Schiff',
	UBAHN: 'U-Bahn',
	TRAM: 'Tram',
	ANRUFPFLICHTIG: 'Anruf-Sammeltaxi',
}

const LONG_DISTANCE_PRODUCTS = ['ICE', 'EC_IC', 'IR']

/** Below long distance, the most significant product a station serves names it. */
const STATION_TYPE_BY_PRODUCT: ReadonlyArray<readonly [ProductKey, string]> = [
	['REGIONAL', 'Regionalverkehr'],
	['SBAHN', 'S-Bahn'],
	['UBAHN', 'U-Bahn'],
	['TRAM', 'Tram'],
	['BUS', 'Bus'],
	['SCHIFF', 'Schiff'],
	['ANRUFPFLICHTIG', 'Anruf-Sammeltaxi'],
]

/**
 * What kind of stop a station is, read off the product list DB's location
 * search returns for it. Null when DB sent nothing usable - the picker then
 * shows the name alone rather than inventing a type.
 */
export const stationTypeLabel = (products: string[] | undefined): string | null => {
	if (!products || products.length === 0) {
		return null
	}
	const has = (...keys: string[]): boolean => products.some(product => keys.includes(product))
	if (has(...LONG_DISTANCE_PRODUCTS)) {
		return has('SBAHN') ? 'Fern- und S-Bahn' : 'Fernverkehr'
	}
	return STATION_TYPE_BY_PRODUCT.find(([product]) => has(product))?.[1] ?? null
}

/** Short label for a train category, used on connection rows. */
export const productShort = (product: string): string => {
	if (product === 'ERSATZVERKEHR') {
		return 'SEV'
	}
	if (product === 'WALK') {
		return 'Fu\u00dfweg'
	}
	return PRODUCT_LABELS[product as ProductKey] ?? product
}

const TRAVELLER_WORDS: Record<TravellerType, [string, string]> = {
	ERWACHSENER: ['Erwachsener', 'Erwachsene'],
	SENIOR: ['Senior', 'Senioren'],
	JUGENDLICHER: ['Jugendlicher', 'Jugendliche'],
	KIND: ['Kind', 'Kinder'],
	KLEINKIND: ['Kleinkind', 'Kleinkinder'],
	HUND: ['Hund', 'Hunde'],
}

/** "Erwachsener" - one person's row title; the age band is the select's job. */
export const travellerName = (type: TravellerType): string => TRAVELLER_WORDS[type][0]

/** "2 Erwachsene, 1 Kind" - the passenger summary shown on the search card. */
export const travellerSummary = (types: TravellerType[]): string => {
	const plural = TRAVELLER_WORDS
	const order: TravellerType[] = []
	const counts: Record<string, number> = {}
	for (const type of types) {
		if (counts[type] === undefined) { counts[type] = 0; order.push(type) }
		counts[type]++
	}
	return order
		.map(type => `${counts[type]} ${plural[type][counts[type] === 1 ? 0 : 1]}`)
		.join(', ')
}

/**
 * How old a stored figure is, in words.
 *
 * A route chip carrying "ab 27,99 EUR" says nothing about whether that is from
 * this morning or from March, and a fare from March is not a fare. Deliberately
 * coarse: the exact hour does not change any decision, and the runner's engine
 * has no Intl to format one with.
 */
export const ageLabel = (timestamp: number, now: number): string => {
	const days = Math.floor((now - timestamp) / 86_400_000)
	if (days <= 0) {
		return 'heute'
	}
	if (days === 1) {
		return 'gestern'
	}
	if (days < 7) {
		return `vor ${days} Tagen`
	}
	const weeks = Math.floor(days / 7)
	return weeks === 1 ? 'vor 1 Woche' : `vor ${weeks} Wochen`
}
