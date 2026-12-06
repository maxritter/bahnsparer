import { formatEuro } from '../lib/filters.js'
import { shortDate } from '../lib/labels.js'
import type { CalendarCell } from '../lib/types.js'
import type { OperatorTrip } from '../lib/operators.js'
import { cellMeta, cellPrice, cellPriceText, cellStatus, rowClassName, winningProvider } from './FareDayList-format.js'

const FareDayRow = ({ cell, candidate, selected, cheapest, operatorNames, hidePrices, readOnly, onOpenDay }: {
	cell: CalendarCell
	candidate: OperatorTrip | undefined
	selected: boolean
	cheapest: number | null
	operatorNames: Record<string, string>
	hidePrices: boolean
	readOnly: boolean
	onOpenDay: (cell: CalendarCell) => void
}) => {
	const provider = winningProvider(cell, candidate)
	const price = provider?.price ?? cell.price
	const known = typeof price === 'number'
	const meta = cellMeta(cell, provider, operatorNames)
	const priceText = cellPriceText(price, provider, hidePrices, cellStatus(cell, known))
	const isCheapest = cheapest !== null && cellPrice(cell, provider) === cheapest
	return (
		<li>
			<button type="button"
				className={rowClassName({ hidePrices, cheapest: isCheapest, selected })}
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
}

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
	const prices = days
		.map(cell => cellPrice(cell, winningProvider(cell, operatorFares[cell.isoDay])))
		.filter((price): price is number => price !== null)
	const cheapest = prices.length ? Math.min(...prices) : null
	return (
		<ol className="fare-day-list" aria-label="Reisetage">
			{days.map(cell => (
				<FareDayRow key={cell.isoDay}
					cell={cell}
					candidate={operatorFares[cell.isoDay]}
					selected={cell.isoDay === selectedDay}
					cheapest={hidePrices ? null : cheapest}
					operatorNames={operatorNames}
					hidePrices={hidePrices}
					readOnly={readOnly}
					onOpenDay={onOpenDay}
				/>
			))}
		</ol>
	)
}
