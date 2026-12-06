import { formatDuration, formatEuro } from '../lib/filters.js'
import type { CalendarCell } from '../lib/types.js'
import type { OperatorTrip } from '../lib/operators.js'

// An operator fare wins when the DB price is partial, missing or higher.
export const winningProvider = (cell: CalendarCell, candidate: OperatorTrip | undefined): OperatorTrip | undefined => {
	if (!candidate) {
		return undefined
	}
	if (cell.partial || typeof cell.price !== 'number' || candidate.price < cell.price) {
		return candidate
	}
	return undefined
}

export const cellPrice = (cell: CalendarCell, provider: OperatorTrip | undefined): number | null => {
	if (provider) {
		return provider.price
	}
	return !cell.partial && typeof cell.price === 'number' ? cell.price : null
}

const hasLoadedCell = (cell: CalendarCell, known: boolean): boolean =>
	Boolean(cell.resolved || cell.fromCache || known || cell.intervals)

export const cellStatus = (cell: CalendarCell, known: boolean): string => {
	if (cell.pending) {
		return 'Wird geladen'
	}
	if (cell.failed) {
		return 'Laden fehlgeschlagen'
	}
	if (cell.fareUnavailable) {
		return 'Gesamtpreis nicht ermittelbar'
	}
	return hasLoadedCell(cell, known) ? 'Kein Preis' : 'Nicht geladen'
}

export const cellMeta = (cell: CalendarCell, provider: OperatorTrip | undefined, operatorNames: Record<string, string>): string => {
	if (provider) {
		return `${operatorNames[provider.providerId] ?? provider.operator} \u00b7 ${formatDuration(provider.durationMs)}`
	}
	if (cell.partial === true) {
		return 'Preis deckt nur einen Teil der Strecke'
	}
	const directSuffix = cell.changes === 0 ? ' \u00b7 direkt' : ''
	return `${formatDuration(cell.durationMs)}${directSuffix}`
}

export const cellPriceText = (price: number | null | undefined, provider: OperatorTrip | undefined, hidePrices: boolean, status: string): string => {
	if (typeof price !== 'number') {
		return status
	}
	if (hidePrices) {
		return 'pr\u00fcfen'
	}
	const approximation = provider?.priceApproximation ? 'ca. ' : ''
	return `${approximation}${formatEuro(price)}\u00a0\u20ac`
}

export const rowClassName = ({ hidePrices, cheapest, selected }: { hidePrices: boolean, cheapest: boolean, selected: boolean }): string => {
	let className = 'fare-list-row'
	if (hidePrices) {
		className += ' is-dticket'
	}
	if (!hidePrices && cheapest) {
		className += ' is-cheapest'
	}
	if (selected) {
		className += ' is-selected'
	}
	return className
}
