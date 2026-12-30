import type { SearchProgress } from './components/SearchForm.js'
import type { GridSpan, SearchWindow } from './lib/calendar.js'
import { cheapestUnderFilters } from './lib/filters.js'
import type { OperatorTrip } from './lib/operators.js'
import { toCachedDay, type CachedDay } from './lib/history.js'
import { noFilters, type CalendarCell } from './lib/types.js'

export type Leg = 'outbound' | 'inbound'

/** What one direction of a completed search covered. */
export interface SearchedLeg {
	span: GridSpan
	/** The exact date question this completed scan answered. */
	window: SearchWindow
	/** The travel day this leg was about, for a "Fester Termin" search. */
	day?: string
}

/** The travel day a "Fester Termin" window names; a range names none. */
export const windowDay = (window: SearchWindow): string | undefined =>
	window.kind === 'day' ? window.day : undefined

export const searchedLeg = (span: GridSpan, window: SearchWindow): SearchedLeg => ({
	span,
	window,
	...(window.kind === 'day' ? { day: window.day } : {}),
})

type LegProgress = { done: number, total: number }

/** The outbound leg while it is still running, then the return leg once it has started. */
export const visibleProgress = (byLeg: Partial<Record<Leg, LegProgress>>): SearchProgress | null => {
	const outbound = byLeg.outbound
	if (outbound && outbound.done < outbound.total) {
		return { leg: 'outbound', ...outbound }
	}
	if (byLeg.inbound) {
		return { leg: 'inbound', ...byLeg.inbound }
	}
	return outbound ? { leg: 'outbound', ...outbound } : null
}

/**
 * The freshly scanned days worth storing. A day restored from the cache has no
 * connections to summarise and would overwrite a good entry with a copy of itself.
 */
export const cacheableDays = (cells: CalendarCell[], firstClass: boolean): Record<string, CachedDay> => {
	const days: Record<string, CachedDay> = {}
	for (const cell of cells) {
		if (cell.past || !cell.intervals || cell.fromCache || cell.fromNow) {
			continue
		}
		days[cell.isoDay] = toCachedDay(cell.intervals, cheapestUnderFilters(cell.intervals, noFilters(), firstClass))
	}
	return days
}

export const cheapestPrice = (cells: CalendarCell[]): number | null => {
	let cheapest: number | null = null
	for (const cell of cells) {
		if (typeof cell.price === 'number' && (cheapest === null || cell.price < cheapest)) {
			cheapest = cell.price
		}
	}
	return cheapest
}

/**
 * A reported horizon only ever moves the ceiling OUT: the state updater that
 * keeps whichever of the two lies further ahead.
 */
export const extendHorizon = (reported: string) => (current: string | null): string =>
	current !== null && current > reported ? current : reported

export type OperatorFareCandidates = Record<Leg, Record<string, OperatorTrip[]>>

/** Atomically replaces one provider's scanned candidates for a day so retries update prices and drop sold-out fares. */
export const withOperatorFares = (
	leg: Leg,
	isoDay: string,
	trips: readonly OperatorTrip[],
	providerId?: string,
) =>
	(previous: OperatorFareCandidates): OperatorFareCandidates => {
		const current = previous[leg][isoDay] ?? []
		const replacedProviders = providerId
			? new Set([providerId])
			: new Set(trips.map(trip => trip.providerId))
		const kept = current.filter(trip => !replacedProviders.has(trip.providerId))
		const nextDay = [...kept, ...trips]
		if (nextDay.length === 0) {
			if (!(isoDay in previous[leg])) {
				return previous
			}
			const nextLeg = { ...previous[leg] }
			delete nextLeg[isoDay]
			return { ...previous, [leg]: nextLeg }
		}
		return {
			...previous,
			[leg]: {
				...previous[leg],
				[isoDay]: nextDay,
			},
		}
	}

/** A complete DB fare wins ties. A partial or absent DB fare cannot hide a complete provider-only journey. */
export const dbFareWins = (db: CalendarCell | undefined, trip: OperatorTrip): boolean =>
	typeof db?.price === 'number' && !db.partial && db.price <= trip.price

export const providerFareStatus = (days: number): string => days === 1
	? 'Preis bei einer anderen Bahn gefunden.'
	: `Preise anderer Bahnen f\u00fcr ${days} Tage gefunden.`

export const noPriceStatus = (window: SearchWindow): string =>
	window.kind === 'range' ? 'Keine Preise gefunden.' : ''

/** The status line once the DB scan of every direction is done. */
export const scanDoneStatus = ({ priced, fareUnavailable, operatorsPending, window }: {
	priced: number
	fareUnavailable: boolean
	operatorsPending: boolean
	window: SearchWindow
}): string => {
	if (priced > 0 || fareUnavailable) {
		return ''
	}
	return operatorsPending ? 'Preise weiterer Bahnen werden gepr\u00fcft.' : noPriceStatus(window)
}

/** One direction of the fare calendar and the scan messages beside it. */
export interface Direction {
	cells: CalendarCell[]
	messages: string[]
}

/**
 * The state updater that replaces only the day that resolved, so every other
 * memoised cell keeps its object identity and skips the re-render.
 */
export const withScannedCell = (cell: CalendarCell, show: (cell: CalendarCell) => CalendarCell) =>
	(previous: Direction): Direction => ({
		...previous,
		cells: previous.cells.map(item => (item.isoDay === cell.isoDay ? show(cell) : item)),
	})

/** A copy's name: the alert's own label, or its route when it has none. */
export const copyLabel = (label: string | undefined, originName: string, destinationName: string): string => {
	const name = label || `${originName} \u2192 ${destinationName}`
	return `${name} (Kopie)`
}
