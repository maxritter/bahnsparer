import type { ReactNode } from 'react'
import { formatClock, formatDurationCompact, formatEuro, windowLabel } from '../lib/filters.js'
import type { DelayTable } from '../lib/delay-table.js'
import { longDate } from '../lib/labels.js'
import type { OperatorTrip } from '../lib/operators.js'
import type { ConnectionScore } from '../lib/score.js'
import type { Connection, FareInterval, Station } from '../lib/types.js'
import { SAME_PRICE_TOLERANCE } from './ConnectionPickerFares.js'
import { ConnectionRow } from './ConnectionRow.js'
import { CheckIcon } from './Icons.js'

export const CHOSEN_LABEL = 'Gew\u00e4hlt'

export const CHOOSE_LABEL = 'W\u00e4hlen'

export const CHECKING_LABEL = 'Wird gepr\u00fcft'

export const FIRST_CLASS_MARK = 'best-mark is-first-class'

interface PricedWindow {
	from: string
	to: string
	price: number
}

const lowestPrice = (connections: Connection[]): number | null => {
	const prices = connections
		.map(connection => connection.price)
		.filter((price): price is number => typeof price === 'number')
	return prices.length ? Math.min(...prices) : null
}

/**
 * Unfiltered, DB's own per-window best is the right number and is left alone.
 * Filtered, it is a promise the list below cannot keep - it would advertise
 * 27,99 EUR for a window whose only fare at that price was just hidden. So
 * the headline is re-derived from what the traveller can actually see.
 */
const windowPrice = (interval: FareInterval, matching: Connection[], filtered: boolean): number | null => {
	if (!filtered) {
		return interval.price
	}
	return lowestPrice(matching.filter(
		connection => connection.departure >= interval.from && connection.departure < interval.to,
	))
}

const pricedWindows = (intervals: FareInterval[], matching: Connection[], filtered: boolean): PricedWindow[] =>
	intervals.flatMap(interval => {
		const price = windowPrice(interval, matching, filtered)
		return price === null ? [] : [{ from: interval.from, to: interval.to, price }]
	})

const intervalClass = (window: PricedWindow, cheapest: number, active: string | null): string => {
	const classes = ['interval']
	if (window.price === cheapest) {
		classes.push('is-cheapest')
	}
	if (window.from === active) {
		classes.push('is-active')
	}
	return classes.join(' ')
}

/**
 * The trains of one day, to choose one from.
 *
 * This used to be a panel that opened somewhere below the calendar after a
 * second tap on "Verbindungen ansehen", and every row carried its own link to
 * bahn.de. Both were wrong. A day in the grid IS a question about trains, so the
 * list belongs directly under the grid that was tapped; and booking one leg from
 * a list is how a traveller ends up buying half a round trip and starting again
 * for the other half. So the row now CHOOSES, and the hand-off happens once, on
 * the last step, for the whole trip.
 *
 * The list itself costs no request - the calendar scan already stored the
 * intervals. The one exception is a day restored from the stored summary, which
 * kept prices but no trains; that costs exactly one request instead of the
 * twenty-eight a rescan would.
 */
export const IntervalStrip = ({ intervals, matching, filtered, active, onPick }: {
	intervals: FareInterval[]
	/** The connections actually listed below, already filtered. */
	matching: Connection[]
	/** Whether any filter is on, and the headline therefore has to be re-derived. */
	filtered: boolean
	/** The window currently narrowing the list, if any. */
	active: string | null
	onPick: (from: string) => void
}) => {
	const priced = pricedWindows(intervals, matching, filtered)
	if (priced.length === 0) {
		return null
	}
	const cheapest = Math.min(...priced.map(interval => interval.price))

	return (
		<fieldset className="interval-strip" aria-label="Preise nach Tageszeit">
			{priced.map(interval => (
				<button
					key={interval.from}
					type="button"
					className={intervalClass(interval, cheapest, active)}
					aria-pressed={interval.from === active}
					onClick={() => onPick(interval.from)}
				>
					<span className="caption">{windowLabel(interval.from, interval.to)}</span>
					<span className="num">{formatEuro(interval.price)}</span>
				</button>
			))}
		</fieldset>
	)
}

const operatorOriginalMoney = (trip: OperatorTrip): string | null => {
	if (!trip.originalPrice) {
		return null
	}
	const amount = Number.isInteger(trip.originalPrice.amount)
		? String(trip.originalPrice.amount)
		: trip.originalPrice.amount.toFixed(2).replace('.', ',')
	return `${amount} ${trip.originalPrice.currency}`
}

const transferLabel = (changes: number): string => {
	if (changes === 0) {
		return 'Direkt'
	}
	return `${changes} ${changes === 1 ? 'Umstieg' : 'Umstiege'}`
}

/** The chip every selectable row ends with. */
export const ChooseButton = ({ selected, onSelect }: { selected: boolean, onSelect: () => void }) => (
	<button
		type="button"
		className="chip-button"
		aria-pressed={selected}
		onClick={onSelect}
	>
		{selected ? CHOSEN_LABEL : CHOOSE_LABEL}
	</button>
)

/**
 * One competing departure, in the same list as the DB ones and chosen the same
 * way.
 *
 * It is selectable because a traveller comparing prices is choosing a journey,
 * not reading a footnote - but the summary then has to hand off to THIS
 * provider's checkout rather than to bahn.de, which is why the trip carries its
 * provider with it.
 */
export const OperatorRow = ({ trip, providerName, dbCheapest, selected, onSelect }: {
	trip: OperatorTrip
	/** The provider whose checkout sells this trip. */
	providerName: string
	/** The cheapest DB fare of the same day, when there is one. */
	dbCheapest: number | null
	selected: boolean
	onSelect: () => void
}) => {
	const saving = dbCheapest === null ? null : dbCheapest - trip.price
	const originalMoney = operatorOriginalMoney(trip)
	const approximation = trip.priceApproximation ? 'ca. ' : ''
	return (
		<li className={`connection is-alt${selected ? ' is-selected' : ''}`}>
			{/*
			  * The same anchors as a DB row - clock, duration, price - so both
			  * inherit one stylesheet and line up column for column; the dashed
			  * frame says this one is bought elsewhere. The footer states only
			  * facts the provider supplied: no empty reliability or occupancy.
			  */}
			<div className="connection-head">
				<span className="connection-clock num">
					<span className="connection-clock-part">{formatClock(trip.departure)}</span>
					<span className="connection-clock-separator">{'\u2013'}</span>
					<span className="connection-clock-part">{formatClock(trip.arrival)}</span>
				</span>
				<span className="connection-duration num">{formatDurationCompact(trip.durationMs)}</span>
				<span className="connection-price num">
					{approximation}{formatEuro(trip.price)} {'\u20ac'}
				</span>
				<span className="connection-trains caption">
					<span className="operator-tag">{providerName}</span>
					{trip.operator !== providerName && <> {'\u00b7'} f&auml;hrt als {trip.operator}</>}
					{trip.className && <> {'\u00b7'} {trip.className}</>}
					{trip.seatIncluded && !trip.className?.includes('Sitzplatz') && (
						<> {'\u00b7'} <span className="seat-included-tag">Sitzplatz inkl.</span></>
					)}
				</span>
				<span className="connection-transfer caption">{transferLabel(trip.changes)}</span>
				{saving !== null && saving > SAME_PRICE_TOLERANCE && (
					<span className="connection-price-source caption">
						{approximation}{formatEuro(saving)} {'\u20ac'} g&uuml;nstiger als DB
					</span>
				)}
			</div>
			<div className="connection-foot">
				<span className="caption operator-meta">
					<span>Buchung bei {providerName} {'\u00b7'} keine DB-Messwerte</span>
					{trip.departureStation.length > 0 && <span>ab {trip.departureStation}</span>}
					{originalMoney && trip.priceApproximation && (
						<span>{originalMoney} &middot; EZB-Kurs vom {longDate(trip.priceApproximation.observedOn)}</span>
					)}
				</span>
				<span className="connection-actions">
					<button
						type="button"
						className={`chip-button${selected ? ' is-chosen' : ''}`}
						aria-pressed={selected}
						onClick={onSelect}
					>
						{selected ? CHOSEN_LABEL : CHOOSE_LABEL}
					</button>
				</span>
			</div>
		</li>
	)
}

export const DeutschlandTicketAlternativeRow = ({
	connection, expanded, selected, delays, score, onToggle, onSelect,
}: {
	connection: Connection
	expanded: boolean
	selected: boolean
	delays: DelayTable | null
	score: ConnectionScore | null
	onToggle: () => void
	onSelect: () => void
}) => (
	<ConnectionRow
		connection={connection}
		expanded={expanded}
		selected={selected}
		firstClass={false}
		className="is-station-comparison is-dticket-alternative"
		eyebrow={<span className={FIRST_CLASS_MARK}>Alternative ohne D-Ticket</span>}
		note={<>Au&szlig;erhalb des D-Ticket-Filters. Der Preis gilt f&uuml;r die ganze Verbindung.</>}
		delays={delays}
		score={score}
		action={<ChooseButton selected={selected} onSelect={onSelect} />}
		onToggle={onToggle}
	/>
)

const stationDifferenceNote = (difference: number, place: string): string => {
	if (Math.abs(difference) < SAME_PRICE_TOLERANCE) {
		return `Gleicher Preis wie ${place}.`
	}
	return difference > 0
		? `${formatEuro(difference)} \u20ac mehr als ${place}.`
		: `${formatEuro(Math.abs(difference))} \u20ac weniger als ${place}.`
}

/**
 * The cheapest connection to or from the SECOND station the traveller named.
 *
 * Deliberately the same anatomy as the first-class comparison above: a tinted
 * surface and a named heading, never a coloured left edge, and it SELECTS
 * rather than linking out - booking one leg straight from the list is how a
 * traveller buys half a round trip.
 *
 * Unlike the first-class row this comparison needs no fare ladder: both fares
 * are complete tickets to two different places, so the difference between them
 * is real money rather than a supplement. The one thing that could make it a
 * lie is a partial fare, and `alternativeBest` refuses those.
 */
export const StationComparisonRow = ({
	connection, stop, namedStop, arrival, namedPrice, firstClass, expanded, selected,
	deutschlandTicketUnchecked, delays, score, onToggle, onSelect,
}: {
	connection: Connection
	/** The second station, as the traveller typed it. */
	stop: Station
	/** The station the search named, which this is compared against. */
	namedStop: Station
	/** True when the second station is where the journey ENDS, false when it starts. */
	arrival: boolean
	/**
	 * The day's cheapest complete fare on the named route.
	 *
	 * Null when the day's own cheapest is partial, and then no comparison is
	 * made - the same rule the grid follows.
	 */
	namedPrice: number | null
	/** The class the SEARCH used; this row never changes it. */
	firstClass: boolean
	/** The shown fare has not yet been checked against the traveller's D-Ticket. */
	deutschlandTicketUnchecked: boolean
	expanded: boolean
	selected: boolean
	delays: DelayTable | null
	score: ConnectionScore | null
	onToggle: () => void
	onSelect: () => void
}) => {
	const preposition = arrival ? 'nach' : 'ab'
	const differenceNote = namedPrice === null || connection.price === null
		? null
		: stationDifferenceNote(connection.price - namedPrice, `${preposition} ${namedStop.name}`)
	const note: ReactNode = (
		<>
			G&uuml;nstigste {arrival ? 'zum zweiten Ziel' : 'vom zweiten Start'}.
			{differenceNote && <> {differenceNote}</>}
			{deutschlandTicketUnchecked && <> Preis ohne D-Ticket. Pr&uuml;fe die Abdeckung nach der Auswahl in der &Uuml;bersicht.</>}
		</>
	)

	return (
		<ConnectionRow
			connection={connection}
			expanded={expanded}
			selected={selected}
			firstClass={firstClass}
			className="is-station-comparison"
			eyebrow={(
				<span className={FIRST_CLASS_MARK}>
					{/* The station itself stands in the train line ("nach Lueneburg"); the
					    chip stays one short label so it never wraps (2026-09 audit, C2). */}
					{arrival ? 'Zweites Ziel' : 'Zweiter Start'}
				</span>
			)}
			trainNote={<>{preposition} {stop.name}</>}
			delays={delays}
			score={score}
			note={note}
			action={<ChooseButton selected={selected} onSelect={onSelect} />}
			onToggle={onToggle}
		/>
	)
}

/** A comparison request that failed, with the one way to ask again. */
export const ComparisonError = ({ children, onRetry }: { children: ReactNode, onRetry: () => void }) => (
	<div className="first-class-error" role="status">
		<p className="caption">{children}</p>
		<button
			type="button"
			className="is-quiet is-compact"
			onClick={onRetry}
		>
			Erneut versuchen
		</button>
	</div>
)

/** The heading over the covered 0-EUR chains that close the list. */
export const CoveredGroupHead = () => (
	<li className="connection-group-head">
		<strong>
			Mit deinem Deutschlandticket {'\u00b7'}{' '}
			<span className="num connection-group-price">0 {'\u20ac'}</span>
		</strong>
		<span className="caption">Nahverkehr, deutlich l&auml;nger</span>
	</li>
)

/** One choice in the sort sheet; picking it sorts and closes the sheet. */
export const SortOption = <T extends string>({ choice, current, onPick }: {
	choice: { value: T, label: string, hint: string }
	current: T
	onPick: (value: T) => void
}) => (
	<button
		type="button"
		role="radio"
		className="sort-option"
		aria-checked={current === choice.value}
		onClick={() => onPick(choice.value)}
	>
		<span className="sort-option-copy">
			<strong>{choice.label}</strong>
			<span className="caption">{choice.hint}</span>
		</span>
		{current === choice.value && <CheckIcon />}
	</button>
)
