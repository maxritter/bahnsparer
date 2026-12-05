import { formatDuration, formatEuro } from '../lib/filters.js'
import { shortDate } from '../lib/labels.js'
import type { CalendarCell } from '../lib/types.js'
import type { OperatorTrip } from '../lib/operators.js'

export const FareDayList = ({ cells, selectedDay, minDay, operatorFares = {}, operatorNames = {}, hidePrices = false, readOnly = false, onOpenDay }: {
	cells: CalendarCell[]
	selectedDay?: string
	minDay?: string
	operatorFares?: Record<string, OperatorTrip>
	operatorNames?: Record<string, string>
	hidePrices?: boolean
	readOnly?: boolean
	onOpenDay: (cell: CalendarCell) => void
}) => {
	const days = cells.filter(cell => !cell.past && !cell.skipped && (minDay === undefined || cell.isoDay >= minDay))
	const priceOf = (cell: CalendarCell): number | null => {
		const provider = operatorFares[cell.isoDay]
		if (provider && (cell.partial || typeof cell.price !== 'number' || provider.price < cell.price)) return provider.price
		return !cell.partial && typeof cell.price === 'number' ? cell.price : null
	}
	const prices = days.map(priceOf).filter((price): price is number => price !== null)
	const cheapest = prices.length ? Math.min(...prices) : null
	return (
		<ol className="fare-day-list" aria-label="Reisetage">
			{days.map(cell => {
				const candidate = operatorFares[cell.isoDay]
				const provider = candidate && (cell.partial || typeof cell.price !== 'number' || candidate.price < cell.price) ? candidate : undefined
				const price = provider?.price ?? cell.price
				const known = typeof price === 'number'
				const partial = !provider && cell.partial === true
				const status = cell.pending ? 'Wird geladen' : cell.failed ? 'Laden fehlgeschlagen'
					: cell.fareUnavailable ? 'Gesamtpreis nicht ermittelbar'
					: !cell.resolved && !cell.fromCache && !known && !cell.intervals ? 'Nicht geladen' : 'Kein Preis'
				const meta = provider
					? `${operatorNames[provider.providerId] ?? provider.operator} \u00b7 ${formatDuration(provider.durationMs)}`
					: partial ? 'Preis deckt nur einen Teil der Strecke'
						: `${formatDuration(cell.durationMs)}${cell.changes === 0 ? ' \u00b7 direkt' : ''}`
				const priceText = !known ? status : hidePrices ? 'pr\u00fcfen'
					: `${provider?.priceApproximation ? 'ca. ' : ''}${formatEuro(price)}\u00a0\u20ac`
				const selected = cell.isoDay === selectedDay
				return (
					<li key={cell.isoDay}>
						<button type="button"
							className={`fare-list-row${hidePrices ? ' is-dticket' : ''}${!hidePrices && cheapest !== null && priceOf(cell) === cheapest ? ' is-cheapest' : ''}${selected ? ' is-selected' : ''}`}
							disabled={(!known && !cell.fareUnavailable) || readOnly}
							aria-pressed={selected || undefined}
							onClick={() => onOpenDay(cell)}
						>
							<span className="fare-list-description"><strong>{shortDate(cell.isoDay)}</strong>
								{known && <span className="caption">{meta}</span>}
								{provider?.originalPrice && <span className="caption">{formatEuro(provider.originalPrice.amount)} {provider.originalPrice.currency}</span>}
							</span>
							<span className={known && !hidePrices ? 'fare-list-price num' : 'fare-list-state'}>{priceText}</span>
						</button>
					</li>
				)
			})}
		</ol>
	)
}
