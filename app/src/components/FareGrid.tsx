import { memo, type ReactNode } from 'react'
import { WEEKDAYS_LONG, WEEKDAYS_SHORT } from '../lib/labels.js'
import type { OperatorTrip } from '../lib/operators.js'
import type { CalendarCell } from '../lib/types.js'
import { type CellProps, DashCell, describeDay, PricedCell, UnpricedCell } from './FareGridCells.js'
import { cellClasses, MARKED_SUFFIX, SELECTED_SUFFIX, when } from './FareGridFormat.js'
import {
	cheapestEffectivePrice,
	chunkWeeks,
	effectivePrice,
	isBeforeMinDay,
	isOutsideVisibleRange,
	winningProvider,
} from './FareGridPricing.js'

/**
 * One day.
 *
 * Memoised, and the scan replaces cells rather than mutating them, so a 28-day
 * scan repaints 28 cells instead of 84 x 28. That is the difference between a
 * grid that fills in smoothly and one that stutters on a mid-range phone.
 */
const Cell = memo((props: CellProps) => {
	const { cell, marked, selected, blocked, hidePrice, action, cheapest, onOpen } = props
	const day = describeDay(cell)
	const winner = winningProvider(cell, props.operatorFare)
	const price = winner ? winner.price : cell.price
	const hasPrice = typeof price === 'number'
	const className = cellClasses({ cell, hasPrice, hidePrice, cheapest, marked, selected, blocked })

	// A day the return cannot use is shown rather than hidden: a gap in the grid
	// would read as "no price", and the reason it is unavailable is the choice
	// the traveller just made one step earlier.
	if (blocked) {
		return (
			<DashCell
				className={className}
				label={`${day.dayOfMonth}. ${day.month}, liegt vor der Hinfahrt`}
				dayLabel={day.label}
			/>
		)
	}

	// Shown rather than hidden, for the same reason as a blocked day: a hole in
	// the grid reads as "no fare", and this day very likely has one - the
	// traveller just said they cannot take it. The label says which of the two it
	// is, because the cell alone cannot.
	if (cell.skipped) {
		return (
			<DashCell
				className={className}
				label={`${day.dayOfMonth}. ${day.month}, ${day.weekday} ist abgew\u00e4hlt`}
				dayLabel={day.label}
			/>
		)
	}

	if (!hasPrice) {
		return (
			<UnpricedCell
				cell={cell}
				day={day}
				className={className}
				selected={selected}
				action={action}
				readOnly={props.readOnly}
				detailedStatus={props.detailedStatus}
				onOpen={onOpen}
			/>
		)
	}

	if (hidePrice) {
		return (
			<td className={className}>
				<button
					type="button"
					className="fare-cell is-tappable is-dticket"
					onClick={() => onOpen(cell)}
					aria-pressed={selected || undefined}
					aria-label={`${day.dayOfMonth}. ${day.month}${when(marked, MARKED_SUFFIX)}${when(selected, SELECTED_SUFFIX)}${action}`}
				>
					{day.label}
					<span className="fare-dticket-check">pr&uuml;fen</span>
				</button>
			</td>
		)
	}

	return <PricedCell props={props} day={day} className={className} price={price} winner={winner} />
})

Cell.displayName = 'FareCell'

const DEFAULT_CAPTION = <>G&uuml;nstigster Preis pro Tag. Tippe einen Tag f&uuml;r die Verbindungen.</>

export const FareGrid = ({
	cells, markDay, selectedDay, minDay, caption, action, hidePrices = false, operatorFares, operatorNames,
	readOnly = false, visibleFrom, visibleUntil, onOpenDay,
}: {
	cells: CalendarCell[]
	/** The named travel day, for a "Fester Termin" search. */
	markDay?: string
	/** The day chosen for this leg, when the grid is a step in a round trip. */
	selectedDay?: string
	/** Earliest day this leg may use. Everything before it is shown but dead. */
	minDay?: string
	/** Overrides the default caption; null removes it for a read-only loading grid. */
	caption?: ReactNode
	/** Appended to each cell's label, for the same reason. */
	action?: string
	/** Hides ordinary fares when the selected ticket makes them inapplicable. */
	hidePrices?: boolean
	/** Per ISO day, a complete provider fare that wins against DB or fills a DB gap. */
	operatorFares?: Record<string, OperatorTrip>
	/** Provider display names by provider id, so a cell names who sells a fare. */
	operatorNames?: Record<string, string>
	/** Shown while the scan fills it in: cells resolve, none opens a day yet. */
	readOnly?: boolean
	/** Day-view paging draws only real comparison dates, leaving alignment cells blank. */
	visibleFrom?: string
	visibleUntil?: string
	onOpenDay: (cell: CalendarCell) => void
}) => {
	const cheapestPrice = cheapestEffectivePrice(cells, minDay, operatorFares)
	const resolvedCaption = caption === undefined ? DEFAULT_CAPTION : caption

	const renderCell = (cell: CalendarCell): ReactNode => {
		if (isOutsideVisibleRange(cell.isoDay, visibleFrom, visibleUntil)) {
			return <td key={cell.isoDay} className="fare-placeholder" aria-hidden="true" />
		}
		const operatorFare = operatorFares?.[cell.isoDay]
		return (
			<Cell
				key={cell.isoDay}
				cell={cell}
				marked={cell.isoDay === markDay && !cell.past}
				selected={cell.isoDay === selectedDay}
				blocked={cell.blocked === true || (isBeforeMinDay(cell.isoDay, minDay) && !cell.past)}
				hidePrice={hidePrices}
				action={action ?? ', Verbindungen anzeigen'}
				operatorFare={operatorFare}
				sellerName={operatorNames?.[operatorFare?.providerId ?? '']}
				cheapest={cheapestPrice !== null && effectivePrice(cell, minDay, operatorFares) === cheapestPrice}
				readOnly={readOnly}
				detailedStatus={visibleFrom !== undefined}
				onOpen={onOpenDay}
			/>
		)
	}

	return (
		<>
		{cells.some(cell => cell.fromNow) && (
			<p className="fare-today-note">
				<strong>Heute &middot; ab jetzt</strong> &ndash; nur noch bevorstehende Abfahrten.
			</p>
		)}
		<table className="fare-grid">
			{resolvedCaption !== null && <caption className="caption">{resolvedCaption}</caption>}
			<thead>
				<tr>
					{WEEKDAYS_SHORT.map((short, index) => (
						// `abbr` supplies a SHORTER form, so it cannot expand "Mo" into
						// "Montag" - a hidden span is the only thing that reads correctly.
						<th key={short} scope="col">
							<span aria-hidden="true">{short}</span>
							<span className="sr-only">{WEEKDAYS_LONG[index]}</span>
						</th>
					))}
				</tr>
			</thead>
			<tbody>
				{chunkWeeks(cells).map(week => (
					<tr key={week[0].isoDay}>
						{week.map(renderCell)}
					</tr>
				))}
			</tbody>
		</table>

		</>
	)
}
