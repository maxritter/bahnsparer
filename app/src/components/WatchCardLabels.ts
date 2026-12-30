import { daysInRange } from '../lib/calendar.js'
import { formatTimeOfDay, OCCUPANCY_LABELS } from '../lib/filters.js'
import { BAHNCARD_LABELS, PRODUCT_LABELS, shortDate, travellerSummary, WEEKDAYS_SHORT } from '../lib/labels.js'
import { watchedDays } from '../lib/watch-check.js'
import { ALL_PRODUCTS, type FareFilters, type Watch, type WatchConfig } from '../lib/types.js'
import type { OperatorProvider } from '../lib/operators.js'
import { durationText } from './FilterBarChips.js'
import { windowLabel } from './SearchWhen.js'

const byDay = (a: string, b: string): number => a.localeCompare(b)

/** "Mo, Do" for a rule, in week order rather than the order they were tapped. */
const weekdayNames = (weekdays: number[]): string =>
	[...weekdays].sort((a, b) => a - b).map(day => WEEKDAYS_SHORT[day]).join(', ')

const appointments = (count: number): string => (count === 1 ? 'Termin' : 'Termine')

/** Upcoming days, sorted, ending on `last`: one day, a range or a count. */
const upcomingSpan = (upcoming: string[], last: string): string => {
	const first = upcoming[0]
	if (upcoming.length === 1) {
		return shortDate(first)
	}
	if (daysInRange(first, last).length === upcoming.length) {
		return windowLabel({ kind: 'range', from: first, to: last })
	}
	return `${upcoming.length} Termine ab ${shortDate(first)}`
}

/**
 * The days a watch still covers - "11.-17. Sep." for a range, "Fr, 14. Aug."
 * for one day, never "1 Tage".
 */
export const spanLabel = (watch: WatchConfig, today: string): string => {
	if (watch.repeat && watch.repeat.weekdays.length > 0) {
		const count = watchedDays(watch, today).length
		return `Jeden ${weekdayNames(watch.repeat.weekdays)} \u00b7 ${count} ${appointments(count)}`
	}
	const dates = [...(watch.dates ?? [])].sort(byDay)
	const last = dates.at(-1)
	if (last === undefined) {
		return `N\u00e4chste ${watch.days} Tage`
	}
	const upcoming = dates.filter(isoDay => isoDay >= today)
	if (upcoming.length > 0) {
		return upcomingSpan(upcoming, last)
	}
	return dates.length === 1 ? shortDate(last) : `${dates.length} Termine bis ${shortDate(last)}`
}

/** "BC 25": the card, without the class the ticket line already states. */
const bahncardShort = (label: string): string =>
	label.replace('BahnCard ', 'BC ').replace(/, \d\. Kl\.$/, '')

const travellersLabel = (watch: WatchConfig): string => {
	const cards = watch.options.travellers
		.map(traveller => traveller.bahncard)
		.filter((card): card is NonNullable<typeof card> => card !== null)
	const who = travellerSummary(watch.options.travellers.map(traveller => traveller.type))
	return cards.length > 0 ? `${who} (${bahncardShort(BAHNCARD_LABELS[cards[0]])})` : who
}

const transfersLabel = (maxTransfers: number | null): string | null => {
	if (maxTransfers === 0) {
		return 'direkt'
	}
	return typeof maxTransfers === 'number' ? `max. ${maxTransfers} Umst.` : null
}

const productsLabel = (products: WatchConfig['options']['products']): string | null => {
	if (products.length === 1 && products[0] === 'ICE') {
		return 'nur ICE'
	}
	return products.length === ALL_PRODUCTS.length
		? null
		: products.map(product => PRODUCT_LABELS[product]).join('/')
}

const isLabel = (part: string | null | false): part is string => typeof part === 'string'

/** "1 Erwachsener (BC 25) - 2. Klasse - nur ICE": the fare question, once. */
export const optionsLabel = (watch: WatchConfig): string => {
	const { options } = watch
	return [
		travellersLabel(watch),
		options.firstClass ? '1. Klasse' : '2. Klasse',
		transfersLabel(options.maxTransfers),
		options.bikeCarriage && 'mit Fahrrad',
		options.deutschlandTicketOnly && 'nur D-Ticket',
		productsLabel(options.products),
		...options.via.map(stop => `\u00fcber ${stop.name}`),
	].filter(isLabel).join(' \u00b7 ')
}

const timeChip = (minutes: number | null, label: (time: string) => string): string | null =>
	minutes === null ? null : label(formatTimeOfDay(minutes))

const OVERNIGHT_CHIPS: Partial<Record<FareFilters['overnight'], string>> = {
	only: 'nur Nachtzug',
	exclude: 'ohne Nachtzug',
}

/**
 * Every filter the watch carries, as chips.
 *
 * A watch keeps the filters that were active when it was created, and the
 * background check honours them - so a watch made under "Abfahrt ab 06:00"
 * really does only report morning fares. Unsaid, that watch looks like it
 * covers the whole day and its silence reads as a broken background check.
 *
 * All of them, not the five that happened to be listed: a watch filtered to
 * "hoechstens 30 min Umstieg" or "nur Nachtzuege" was silently narrower than
 * its own card claimed, which is the same bug one level quieter.
 */
export const filterChips = (filters: FareFilters, operators: OperatorProvider[] = []): string[] => [
	timeChip(filters.departureAfterMinutes, time => `ab ${time} Uhr`),
	timeChip(filters.departureBeforeMinutes, time => `Abfahrt bis ${time} Uhr`),
	timeChip(filters.arrivalAfterMinutes, time => `Ankunft ab ${time} Uhr`),
	timeChip(filters.arrivalBeforeMinutes, time => `an bis ${time} Uhr`),
	filters.maxDurationHours !== null && `h\u00f6chstens ${filters.maxDurationHours} h`,
	filters.maxExtraDurationMinutes !== null && `Umweg bis ${durationText(filters.maxExtraDurationMinutes)}`,
	filters.maxTransferWaitMinutes !== null && `max. ${filters.maxTransferWaitMinutes} min Wartezeit`,
	filters.excludeBus && 'ohne Bus',
	// The word, not the level: "Auslastung bis 2" was a number out of a scale
	// the card never showed.
	filters.maxOccupancy !== null &&
		`h\u00f6chstens ${OCCUPANCY_LABELS[filters.maxOccupancy] ?? filters.maxOccupancy} Auslastung`,
	filters.excludeDisrupted && 'schwere St\u00f6rungen ausgeblendet',
	OVERNIGHT_CHIPS[filters.overnight] ?? null,
	...operators.filter(provider => filters.hiddenOperators.includes(provider.id)).map(provider => `ohne ${provider.name}`),
].filter(isLabel)

/** The lowest fare a watch has ever recorded, for a watch that is over. */
export const lowestEver = (watch: Watch): number | null => {
	const points = Object.values(watch.observations ?? {}).flat()
	return points.reduce<number | null>(
		(low, point) => (low === null || point.price < low ? point.price : low),
		null,
	)
}

export const nativeMoney = (price: { amount: number, currency: string }): string => {
	const amount = Number.isInteger(price.amount)
		? String(price.amount)
		: price.amount.toFixed(2).replace('.', ',')
	return `${amount} ${price.currency}`
}
