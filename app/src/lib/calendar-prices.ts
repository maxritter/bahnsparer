import { cheapestUnderFilters } from './filters.js'
import { weekdayIndex } from './calendar-dates.js'
import { noFilters, type CalendarCell, type FareFilters, type FareInterval } from './types.js'

/** Cheapest fare for a day under the given filters. */
export const cheapestOf = (intervals: FareInterval[], filters: FareFilters = noFilters(), firstClass = false) =>
	cheapestUnderFilters(intervals, filters, firstClass)

/**
 * Share of days at or below a price.
 *
 * Banding by the VALUE at the 33rd index breaks on a bimodal month: eight
 * days at 39.99 and twenty at 59.99 put 59.99 at that index, so every day in
 * the month came back "cheap" and the whole grid went one colour. Ranking by
 * how many days a price beats cannot do that.
 */
const shareAtOrBelow = (price: number, prices: number[]): number =>
	prices.filter(value => value <= price).length / prices.length

const tierOfShare = (share: number): NonNullable<CalendarCell['priceTier']> => {
	if (share <= 1 / 3) {
		return 'cheap'
	}
	return share <= 2 / 3 ? 'mid' : 'dear'
}

const priceTierOf = (price: number, prices: number[], flat: boolean): CalendarCell['priceTier'] =>
	(flat ? 'mid' : tierOfShare(shareAtOrBelow(price, prices)))

/** The cell with its cheapest flag and band; the same object when neither changed. */
const markedCell = (cell: CalendarCell, cheapest: number, prices: number[], flat: boolean): CalendarCell => {
	const price = cell.price
	if (typeof price !== 'number') {
		return cell.isCheapest === false && cell.priceTier === undefined
			? cell
			: { ...cell, isCheapest: false, priceTier: undefined }
	}
	const isCheapest = price === cheapest
	const priceTier = priceTierOf(price, prices, flat)
	return cell.isCheapest === isCheapest && cell.priceTier === priceTier
		? cell
		: { ...cell, isCheapest, priceTier }
}

/**
 * Marks the cheapest day and sorts every priced day into a cheap/mid/dear band.
 *
 * Terciles of the actual distribution, not a min-max gradient: one Flexpreis
 * outlier would otherwise push every real fare into the "cheap" end and flatten
 * the whole month to one colour. The banding is what lets someone see the cheap
 * *weeks* rather than only the single cheapest day.
 *
 * Mutates in place and returns the same array positions, but replaces each
 * changed cell with a new object so memoised rows can skip untouched cells.
 */
export const markCheapest = (cells: CalendarCell[]): number | null => {
	const prices = cells
		.flatMap(cell => (typeof cell.price === 'number' ? [cell.price] : []))
		.sort((a, b) => a - b)

	if (prices.length === 0) {
		for (let i = 0; i < cells.length; i++) {
			cells[i] = { ...cells[i], isCheapest: false, priceTier: undefined }
		}
		return null
	}

	const cheapest = prices[0]
	// Every day the same price is not a cheap month and not a dear one.
	const flat = cheapest === prices.at(-1)

	for (let i = 0; i < cells.length; i++) {
		cells[i] = markedCell(cells[i], cheapest, prices, flat)
	}
	return cheapest
}

export interface PriceStats {
	cheapest: number
	dearest: number
	median: number
	/** Days that carried a price. */
	priced: number
	/** ISO day of the cheapest fare. */
	cheapestDay: string
	/** Monday-first weekday index that is cheapest on average, or null. */
	cheapestWeekday: number | null
}

type PricedCell = CalendarCell & { price: number }

const hasPrice = (cell: CalendarCell): cell is PricedCell => typeof cell.price === 'number'

/** Median of ascending prices; the mean of the middle two for an even count. */
const medianOf = (sortedPrices: number[]): number => {
	const middle = Math.floor(sortedPrices.length / 2)
	return sortedPrices.length % 2 === 0
		? (sortedPrices[middle - 1] + sortedPrices[middle]) / 2
		: sortedPrices[middle]
}

/** Monday-first weekday with the lowest average fare over at least two samples, or null. */
const cheapestWeekdayOf = (priced: PricedCell[]): number | null => {
	const byWeekday: Array<{ sum: number, count: number }> = Array.from({ length: 7 }, () => ({ sum: 0, count: 0 }))
	for (const cell of priced) {
		const slot = byWeekday[weekdayIndex(cell.isoDay)]
		slot.sum += cell.price
		slot.count++
	}
	let cheapestWeekday: number | null = null
	let bestAverage = Infinity
	for (let day = 0; day < 7; day++) {
		const slot = byWeekday[day]
		// One sample is an anecdote, not a weekday pattern.
		if (slot.count < 2) {
			continue
		}
		const average = slot.sum / slot.count
		if (average < bestAverage) {
			bestAverage = average
			cheapestWeekday = day
		}
	}
	return cheapestWeekday
}

/**
 * Summary of a scanned window. The median is the honest reference point for
 * "is this cheap": a mean is dragged around by one Flexpreis outlier.
 */
export const priceStats = (cells: CalendarCell[]): PriceStats | null => {
	const priced = cells.filter(hasPrice)
	// Two, not one. Every figure here is a COMPARISON - cheapest day, median,
	// spread - and with a single priced day all three are that one price
	// restated: "Guenstigster Tag 49,99, Typischer Preis 49,99, Spanne
	// 49,99-49,99". Same rule the cheapest weekday already applies below, and
	// it is what a named day scanned without its neighbours now hits every
	// time. The grid cell underneath still says what the day costs.
	const sorted = [...priced].sort((a, b) => a.price - b.price)
	const first = sorted[0]
	const last = sorted.at(-1)
	if (priced.length < 2 || first === undefined || last === undefined) {
		return null
	}
	return {
		cheapest: first.price,
		dearest: last.price,
		median: medianOf(sorted.map(cell => cell.price)),
		priced: priced.length,
		cheapestDay: first.isoDay,
		cheapestWeekday: cheapestWeekdayOf(priced),
	}
}

/**
 * Recomputes prices from already-fetched interval data under new filters.
 * Changing a filter must never trigger another scan - the request budget is the
 * scarce resource and the data is already local.
 */
export const applyFilters = (cells: CalendarCell[], filters: FareFilters, firstClass = false): CalendarCell[] => {
	const next = cells.map(cell => {
		// A day restored from the stored summary has interval headlines but no
		// connections, so there is nothing here to filter on. Running the filter
		// anyway would blank it; the caller surfaces that these days need a
		// reload instead of quietly dropping them out of the month.
		if (cell.past || !cell.intervals || cell.fromCache) {
			return { ...cell }
		}
		const best = cheapestUnderFilters(cell.intervals, filters, firstClass)
		return {
			...cell,
			price: best?.price ?? null,
			durationMs: best?.durationMs ?? null,
			changes: best?.changes ?? null,
			partial: best?.partial === true,
			occupancy: best?.occupancy ?? null,
			disruption: best?.disruption ?? null,
		}
	})
	markCheapest(next)
	return next
}
