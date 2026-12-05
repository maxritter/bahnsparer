import { memo, type ReactNode } from 'react'
import { formatDurationCell, OCCUPANCY_ATTRIBUTIVE } from '../lib/filters.js'
import { MONTHS_SHORT, WEEKDAYS_LONG, WEEKDAYS_SHORT } from '../lib/labels.js'
import type { OperatorTrip } from '../lib/operators.js'
import type { CalendarCell } from '../lib/types.js'

const shortOperator = (name: string): string => {
	const words = name.trim().split(/\s+/).filter(Boolean)
	const first = words[0] ?? 'Bahn'
	if (/^[A-Z0-9\u00c0-\u00de]{2,5}$/.test(first)) return first
	if (words.length > 1) return words.map(word => word[0]).join('').slice(0, 4)
	return first.slice(0, 4)
}

/**
 * One day.
 *
 * Memoised, and the scan replaces cells rather than mutating them, so a 28-day
 * scan repaints 28 cells instead of 84 x 28. That is the difference between a
 * grid that fills in smoothly and one that stutters on a mid-range phone.
 */
const Cell = memo(({
	cell, marked, selected, blocked, hidePrice, action, operatorFare, sellerName, cheapest, readOnly, detailedStatus, onOpen,
}: {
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
}) => {
	const date = new Date(`${cell.isoDay}T12:00:00Z`)
	const dayOfMonth = date.getUTCDate()

	const dayLabel = cell.fromNow
		? <span className="fare-day fare-today">Heute</span>
		: (
			<span className="fare-day">
				{dayOfMonth}
				{dayOfMonth === 1 && <span className="fare-month"> {MONTHS_SHORT[date.getUTCMonth()]}</span>}
			</span>
		)

	const providerWins = operatorFare !== undefined &&
		(typeof cell.price !== 'number' || cell.partial || operatorFare.price < cell.price)
	const price = providerWins ? operatorFare.price : cell.price
	const hasPrice = typeof price === 'number'
	const approximate = providerWins && operatorFare.priceApproximation !== undefined
	const classes = [
		hasPrice ? '' : 'is-empty',
		!hidePrice && cheapest ? 'is-cheapest' : '',
		cell.resolved ? 'is-resolved' : '',
		cell.past ? 'is-past' : '',
		cell.skipped ? 'is-skipped' : '',
		// An outline rather than a fill, so it can sit on top of the cheapest
		// day's green wash and the dear band alike without fighting either. The
		// named day and the cheapest day are frequently NOT the same cell, and
		// the whole point of the neighbours is showing when they differ.
		marked ? 'is-marked' : '',
		// A stronger ring than the named-day mark: selection stays obvious without
		// erasing the fare tier or the cheapest day's green treatment underneath.
		selected ? 'is-selected' : '',
		blocked ? 'is-blocked' : '',
		!hidePrice && hasPrice && cell.priceTier ? `is-${cell.priceTier}` : '',
	].filter(Boolean).join(' ')

	// A day the return cannot use is shown rather than hidden: a gap in the grid
	// would read as "no price", and the reason it is unavailable is the choice
	// the traveller just made one step earlier.
	if (blocked) {
		return (
			<td className={classes || undefined}>
				<div className="fare-cell" aria-label={`${dayOfMonth}. ${MONTHS_SHORT[date.getUTCMonth()]}, liegt vor der Hinfahrt`}>
					{dayLabel}
					<span className="fare-price">{'\u2013'}</span>
				</div>
			</td>
		)
	}

	// Shown rather than hidden, for the same reason as a blocked day: a hole in
	// the grid reads as "no fare", and this day very likely has one - the
	// traveller just said they cannot take it. The label says which of the two it
	// is, because the cell alone cannot.
	if (cell.skipped) {
		return (
			<td className={classes || undefined}>
				<div
					className="fare-cell"
					aria-label={`${dayOfMonth}. ${MONTHS_SHORT[date.getUTCMonth()]}, ${
						WEEKDAYS_LONG[(date.getUTCDay() + 6) % 7]} ist abgew\u00e4hlt`}
				>
					{dayLabel}
					<span className="fare-price">{'\u2013'}</span>
				</div>
			</td>
		)
	}

	if (hidePrice && hasPrice) {
		return (
			<td className={classes || undefined}>
				<button
					type="button"
					className="fare-cell is-tappable is-dticket"
					onClick={() => onOpen(cell)}
					aria-pressed={selected || undefined}
					aria-label={`${dayOfMonth}. ${MONTHS_SHORT[date.getUTCMonth()]}${
						marked ? ', dein Reisetag' : ''}${selected ? ', ausgew\u00e4hlt' : ''}${action}`}
				>
					{dayLabel}
					<span className="fare-dticket-check">pr&uuml;fen</span>
				</button>
			</td>
		)
	}

	if (!hasPrice) {
		if (cell.fareUnavailable && !cell.past) {
			return <td className={classes || undefined}>
				<button type="button" className="fare-cell is-tappable" disabled={readOnly}
					aria-pressed={selected || undefined} onClick={() => onOpen(cell)}
					aria-label={`${dayOfMonth}. ${MONTHS_SHORT[date.getUTCMonth()]}, Gesamtpreis nicht ermittelbar${action}`}>
					{dayLabel}<span className="fare-price">{'\u2013'}</span>
				</button>
			</td>
		}
		const unknownStatus = cell.failed ? 'Laden fehlgeschlagen'
			: cell.pending ? 'Wird geladen' : cell.resolved ? 'Kein Preis' : 'Nicht geladen'
		return (
			<td className={classes || undefined}>
				<div
					className="fare-cell"
					aria-label={detailedStatus && !cell.past ? `${dayOfMonth}. ${MONTHS_SHORT[date.getUTCMonth()]}, ${unknownStatus}` : cell.fromNow
						? `Heute, ${dayOfMonth}. ${MONTHS_SHORT[date.getUTCMonth()]}, ab jetzt, keine buchbare Verbindung mehr`
						: undefined}
				>
					{dayLabel}
					{/* Not yet asked, or asked and still open: both show the ellipsis
					    while the scan runs; only an answered day without a fare shows
					    the dash. */}
					<span className="fare-price">
						{cell.pending || (readOnly && !cell.resolved && !cell.past && !cell.skipped) ? '\u2026' : '\u2013'}
					</span>
					{detailedStatus && !cell.past && !cell.pending && !cell.resolved && <span className="fare-meta">{cell.failed ? 'fehlt' : 'offen'}</span>}
				</div>
			</td>
		)
	}

	const [euros, cents] = (price as number).toFixed(2).split('.')
	// "133 99" is wider than a phone's seventh of the screen at the fare size and
	// was clipped on both sides (Pixel 7a, 2026-09-29); longer figures step down.
	const priceClass = euros.length >= 4 ? 'fare-price is-longer'
		: euros.length === 3 ? 'fare-price is-long' : 'fare-price'
	const detail = formatDurationCell(providerWins ? operatorFare.durationMs : cell.durationMs)
	const direct = (providerWins ? operatorFare.changes : cell.changes) === 0

	// Only the two exceptions are marked, and that is a signal-to-noise decision
	// rather than a shortcut. A mark on every cell of a seven-column grid is
	// texture, not information: the traveller looking for an EMPTY train already
	// has the occupancy filter, which reprices the whole grid for free, while
	// nothing at all warns the one about to book a full train or a Baustellentag.
	//
	// `undefined` (a day restored from a summary written before these existed)
	// deliberately marks nothing - a missing mark must never read as an all-clear,
	// which is why neither comparison treats it as a value.
	const busy = !providerWins && typeof cell.occupancy === 'number' && cell.occupancy >= 3
	// HOCH only. A NIEDRIG notice rides on every connection of a Bauarbeiten
	// weekend and would flag the entire month.
	const disrupted = !providerWins && cell.disruption === 'HOCH'
	const nativePrice = providerWins && operatorFare.originalPrice
		? `, ${operatorFare.originalPrice.amount} ${operatorFare.originalPrice.currency}`
		: ''
	const seller = providerWins ? sellerName ?? operatorFare.operator : ''
	// "bei FlixTrain, faehrt als DB Regio + FlixTrain" - the same two facts the
	// day list states, in the same order, so the two screens name one fare alike.
	const soldBy = providerWins
		? `bei ${seller}${operatorFare.operator !== seller ? `, f\u00e4hrt als ${operatorFare.operator}` : ''}`
		: ''

	const meta = (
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
			{providerWins && (
				<span
					className="fare-alt"
					title={`${approximate ? 'Ungef\u00e4hrer Preis' : 'Preis'} ${soldBy}`}
				>
					{approximate ? 'ca.' : shortOperator(seller)}
				</span>
			)}
			{/* One token, never two. A 42px column fits the operator badge OR the
			    travel time, and setting both on the line pushed the second word
			    into the next day - measured by the geometry guard, which reads
			    the text's own box and is not satisfied by clipping it. On a day
			    an operator won, WHO sells it outranks how long it takes; the
			    duration is one tap away on the Zug step, with its connection. */}
			{providerWins
				? null
				: cell.partial
					? <span className="fare-partial" title="Preis deckt nur einen Teil der Strecke">Teilpreis</span>
					: direct
						? <span className="fare-duration">direkt</span>
						: !cell.fromNow && detail && <span className="fare-duration">{detail}</span>}
		</span>
	)

	// While the scan runs the cell is a statement, not a control: a button
	// that does nothing yet would be a lie to the finger and to the screen
	// reader alike.
	if (readOnly) {
		return (
			<td className={classes || undefined}>
				<div
					className="fare-cell"
					aria-label={`${dayOfMonth}. ${MONTHS_SHORT[date.getUTCMonth()]}, ${euros},${cents} Euro`}
				>
					{dayLabel}
					<span className={priceClass}>{euros}<sup>{cents}</sup></span>
					{meta}
				</div>
			</td>
		)
	}

	return (
		<td className={classes || undefined}>
			<button
				type="button"
				className="fare-cell is-tappable"
				onClick={() => onOpen(cell)}
				aria-pressed={selected || undefined}
				aria-label={`${cell.fromNow ? 'Heute, ' : ''}${dayOfMonth}. ${MONTHS_SHORT[date.getUTCMonth()]}, ${
					approximate ? 'etwa ' : ''}${euros},${cents} Euro${nativePrice}${
					providerWins ? ` ${soldBy}` : ''}${
					cell.fromNow ? ', ab jetzt' : ''}${
					marked ? ', dein Reisetag' : ''}${
					selected ? ', ausgew\u00e4hlt' : ''}${
					cheapest ? ', g\u00fcnstigster Tag' : ''}${direct ? ', direkt' : ''}${
					busy ? `, ${OCCUPANCY_ATTRIBUTIVE[cell.occupancy as number]} Auslastung erwartet` : ''}${
					disrupted ? ', St\u00f6rung gemeldet' : ''}${
					!providerWins && cell.partial ? ', Preis nur f\u00fcr einen Teil der Strecke' : ''}${action}`}
			>
				{dayLabel}
				<span className={priceClass}>{euros}<sup>{cents}</sup></span>
				{meta}
			</button>
		</td>
	)
})

Cell.displayName = 'FareCell'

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
	caption?: ReactNode | null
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
	const weeks: CalendarCell[][] = []
	for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7))

	const effectivePrice = (cell: CalendarCell): number | null => {
		if (cell.past || cell.skipped || cell.blocked || (minDay !== undefined && cell.isoDay < minDay)) return null
		const provider = operatorFares?.[cell.isoDay]
		const price = provider && (cell.partial || typeof cell.price !== 'number' || provider.price < cell.price)
			? provider.price : cell.partial ? null : cell.price
		return typeof price === 'number' ? price : null
	}
	const prices = cells.map(effectivePrice).filter((price): price is number => typeof price === 'number')
	const cheapestPrice = prices.length > 0 ? Math.min(...prices) : null
	const hasFromNow = cells.some(cell => cell.fromNow)
	const resolvedCaption = caption === undefined
		? <>G&uuml;nstigster Preis pro Tag. Tippe einen Tag f&uuml;r die Verbindungen.</>
		: caption

	return (
		<>
		{hasFromNow && (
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
				{weeks.map(week => (
					<tr key={week[0].isoDay}>
						{week.map(cell => (visibleFrom !== undefined && cell.isoDay < visibleFrom) ||
							(visibleUntil !== undefined && cell.isoDay > visibleUntil)
							? <td key={cell.isoDay} className="fare-placeholder" aria-hidden="true" />
							: <Cell
								key={cell.isoDay}
								cell={cell}
								marked={cell.isoDay === markDay && !cell.past}
								selected={cell.isoDay === selectedDay}
								blocked={cell.blocked === true || (minDay !== undefined && cell.isoDay < minDay && !cell.past)}
								hidePrice={hidePrices}
								action={action ?? ', Verbindungen anzeigen'}
								operatorFare={operatorFares?.[cell.isoDay]}
								sellerName={operatorNames?.[operatorFares?.[cell.isoDay]?.providerId ?? '']}
								cheapest={cheapestPrice !== null && effectivePrice(cell) === cheapestPrice}
								readOnly={readOnly}
								detailedStatus={visibleFrom !== undefined}
								onOpen={onOpenDay}
							/>
						)}
					</tr>
				))}
			</tbody>
		</table>

		</>
	)
}
