import type { ReactNode } from 'react'
import { formatDurationCell } from '../lib/filters.js'
import { MONTHS_SHORT, WEEKDAYS_LONG } from '../lib/labels.js'
import type { OperatorTrip } from '../lib/operators.js'
import type { CalendarCell } from '../lib/types.js'
import {
	DASH,
	type DayFacts,
	ELLIPSIS,
	isStillLoading,
	pricedCellLabel,
	priceClassFor,
	shortOperator,
	showsOpenMeta,
	soldByText,
	unpricedLabel,
} from './FareGridFormat.js'

export type DayInfo = DayFacts & {
	label: ReactNode
}

export type CellProps = {
	cell: CalendarCell
	/** The travel day the user named, when this search was about one. */
	marked: boolean
	/** The day currently chosen for this leg of a round trip. */
	selected: boolean
	/** Unreachable for this leg - a return cannot leave before the outbound. */
	blocked: boolean
	/** The day is selectable, but its regular fare is not the traveller's price. */
	hidePrice: boolean
	/** What a tap does, spelled into the label: the grid means two things now. */
	action: string
	/** Complete provider fare that beats DB or covers a day DB did not price. */
	operatorFare: OperatorTrip | undefined
	/**
	 * Who sells `operatorFare`, when the caller knows the provider by name.
	 *
	 * The trip's own `operator` is the brand RUNNING it, and for a Flix
	 * itinerary that read "DB Regio + FlixTrain" - so the cell said "DB" and the
	 * traveller looked for that price among the DB trains (reported 2026-09-02).
	 * The badge answers where the fare is bought, exactly as the day list does.
	 */
	sellerName: string | undefined
	/** Cheapest effective fare across DB and providers in the rendered range. */
	cheapest: boolean
	/** The scan is still running: fares show, nothing is tappable yet. */
	readOnly: boolean
	detailedStatus: boolean
	onOpen: (cell: CalendarCell) => void
}

export const describeDay = (cell: CalendarCell): DayInfo => {
	const date = new Date(`${cell.isoDay}T12:00:00Z`)
	const dayOfMonth = date.getUTCDate()
	const month = MONTHS_SHORT[date.getUTCMonth()]
	const label = cell.fromNow
		? <span className="fare-day fare-today">Heute</span>
		: (
			<span className="fare-day">
				{dayOfMonth}
				{dayOfMonth === 1 && <span className="fare-month"> {month}</span>}
			</span>
		)
	return { dayOfMonth, month, weekday: WEEKDAYS_LONG[(date.getUTCDay() + 6) % 7], label }
}

/** A day with a dash and a spoken reason, never a control. */
export const DashCell = ({ className, label, dayLabel }: {
	className: string | undefined
	label: string
	dayLabel: ReactNode
}) => (
	<td className={className}>
		<div className="fare-cell" aria-label={label}>
			{dayLabel}
			<span className="fare-price">{DASH}</span>
		</div>
	</td>
)

export const UnpricedCell = ({ cell, day, className, selected, action, readOnly, detailedStatus, onOpen }: {
	cell: CalendarCell
	day: DayInfo
	className: string | undefined
	selected: boolean
	action: string
	readOnly: boolean
	detailedStatus: boolean
	onOpen: (cell: CalendarCell) => void
}) => {
	if (cell.fareUnavailable && !cell.past) {
		return (
			<td className={className}>
				<button
					type="button"
					className="fare-cell is-tappable"
					disabled={readOnly}
					aria-pressed={selected || undefined}
					onClick={() => onOpen(cell)}
					aria-label={`${day.dayOfMonth}. ${day.month}, Gesamtpreis nicht ermittelbar${action}`}
				>
					{day.label}<span className="fare-price">{DASH}</span>
				</button>
			</td>
		)
	}
	return (
		<td className={className}>
			<div className="fare-cell" aria-label={unpricedLabel(cell, day, detailedStatus)}>
				{day.label}
				{/* Not yet asked, or asked and still open: both show the ellipsis
				    while the scan runs; only an answered day without a fare shows
				    the dash. */}
				<span className="fare-price">
					{isStillLoading(cell, readOnly) ? ELLIPSIS : DASH}
				</span>
				{showsOpenMeta(cell, detailedStatus) && <span className="fare-meta">{cell.failed ? 'fehlt' : 'offen'}</span>}
			</div>
		</td>
	)
}

/** The one token under a DB fare: partial price, direct, or the travel time. */
const dbMetaToken = (cell: CalendarCell, direct: boolean, detail: string): ReactNode => {
	if (cell.partial) {
		return <span className="fare-partial" title="Preis deckt nur einen Teil der Strecke">Teilpreis</span>
	}
	if (direct) {
		return <span className="fare-duration">direkt</span>
	}
	if (!cell.fromNow && detail) {
		return <span className="fare-duration">{detail}</span>
	}
	return null
}

const PricedMeta = ({ cell, winner, approximate, seller, soldBy, direct, detail }: {
	cell: CalendarCell
	winner: OperatorTrip | undefined
	approximate: boolean
	seller: string
	soldBy: string
	direct: boolean
	detail: string
}) => (
	<span className="fare-meta">
		{/* A direct day says so in a word (2026-08 design): the traveller
		    scanning for one finds it faster than a duration that happens to
		    be short, and the word alone is what a 46px column can hold. Its
		    duration is one tap away on the Zug step. */}
		{/*
		  * One visible token fits the seven-column grid. Occupancy and disruption
		  * remain in the cell's accessible name and on the connection step; here
		  * provider, partial state, directness or duration owns the line.
		  * Graphite, not green and not amber. Green belongs to the
		  * cheapest DB day and amber to fare figures; a third meaning in
		  * either colour would make both ambiguous.
		  */}
		{/* One token, never two. A 42px column fits the operator badge OR the
		    travel time, and setting both on the line pushed the second word
		    into the next day - measured by the geometry guard, which reads
		    the text's own box and is not satisfied by clipping it. On a day
		    an operator won, WHO sells it outranks how long it takes; the
		    duration is one tap away on the Zug step, with its connection. */}
		{winner
			? (
				<span
					className="fare-alt"
					title={`${approximate ? 'Ungef\u00e4hrer Preis' : 'Preis'} ${soldBy}`}
				>
					{approximate ? 'ca.' : shortOperator(seller)}
				</span>
			)
			: dbMetaToken(cell, direct, detail)}
	</span>
)

const fareOf = (cell: CalendarCell, winner: OperatorTrip | undefined) => winner
	? { durationMs: winner.durationMs, changes: winner.changes }
	: { durationMs: cell.durationMs, changes: cell.changes }

export const PricedCell = ({ props, day, className, price, winner }: {
	props: CellProps
	day: DayInfo
	className: string | undefined
	price: number
	winner: OperatorTrip | undefined
}) => {
	const { cell, selected, readOnly, onOpen } = props
	const [euros, cents] = price.toFixed(2).split('.')
	const priceClass = priceClassFor(euros)
	const fare = fareOf(cell, winner)
	const direct = fare.changes === 0
	const approximate = winner?.priceApproximation !== undefined
	const seller = winner ? props.sellerName ?? winner.operator : ''
	const soldBy = winner ? soldByText(seller, winner.operator) : ''
	const meta = (
		<PricedMeta
			cell={cell}
			winner={winner}
			approximate={approximate}
			seller={seller}
			soldBy={soldBy}
			direct={direct}
			detail={formatDurationCell(fare.durationMs)}
		/>
	)

	// While the scan runs the cell is a statement, not a control: a button
	// that does nothing yet would be a lie to the finger and to the screen
	// reader alike.
	if (readOnly) {
		return (
			<td className={className}>
				<div
					className="fare-cell"
					aria-label={`${day.dayOfMonth}. ${day.month}, ${euros},${cents} Euro`}
				>
					{day.label}
					<span className={priceClass}>{euros}<sup>{cents}</sup></span>
					{meta}
				</div>
			</td>
		)
	}

	const label = pricedCellLabel({
		cell, day, euros, cents, winner, soldBy, approximate, direct,
		marked: props.marked,
		selected,
		cheapest: props.cheapest,
		action: props.action,
	})

	return (
		<td className={className}>
			<button
				type="button"
				className="fare-cell is-tappable"
				onClick={() => onOpen(cell)}
				aria-pressed={selected || undefined}
				aria-label={label}
			>
				{day.label}
				<span className={priceClass}>{euros}<sup>{cents}</sup></span>
				{meta}
			</button>
		</td>
	)
}
