import type { ReactNode } from 'react'
import { formatEuro } from '../lib/filters.js'
import { shortDate } from '../lib/labels.js'
import type { OperatorProvider } from '../lib/operators.js'
import type { FareFilters, Station } from '../lib/types.js'
import { ConfirmationDialog } from './ConfirmationDialog.js'
import { SortOption } from './ConnectionPickerRows.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'
import { FilterFields } from './FilterBar.js'
import { ChevronIcon, CloseIcon, PencilIcon, SlidersIcon, TicketIcon } from './Icons.js'
import { Sheet } from './Sheet.js'

/** "1 Verbindung" or "n Verbindungen". */
export const connectionCount = (count: number): string => (count === 1 ? '1 Verbindung' : `${count} Verbindungen`)

const DIRECTION_LABELS: Record<'outbound' | 'inbound', ReactNode> = {
	inbound: <>R&uuml;ckfahrt &middot; </>,
	outbound: <>Hinfahrt &middot; </>,
}

/**
 * Direction and route once, the day as the heading, and under it the
 * one thing said ONCE for every row below: the count the filters left
 * and the class (2026-09-05 audit, 1b). No card around any of it.
 */
export const DayHead = ({
	direction, origin, destination, isoDay, count, summary, onEditDay, editDayLabel,
}: {
	direction?: 'outbound' | 'inbound'
	origin: Station
	destination: Station
	isoDay: string
	/** The count line, already worded for the active filters. */
	count: ReactNode
	/** Class and comparisons after the count. */
	summary: ReactNode
	onEditDay?: () => void
	editDayLabel: string
}) => (
	<div className="flow-day-head">
		<div className="flow-day-copy">
			<span className="caption flow-day-route">
				{direction && DIRECTION_LABELS[direction]}
				{origin.name} <span aria-hidden="true">&rarr;</span> {destination.name}
			</span>
			<h3>{shortDate(isoDay)}</h3>
			<span className="caption">
				{count}
				{summary}
			</span>
		</div>
		{onEditDay && (
			<button type="button" className="link-button caption flow-day-edit" onClick={onEditDay}>
				<PencilIcon />
				{editDayLabel}
			</button>
		)}
	</div>
)

interface SortChoiceLike<T extends string> {
	value: T
	label: string
	hint: string
}

/**
 * One stable control names the current order; the sheet gives every
 * ranking equal space for its explanation without crowding this row.
 */
export const SortControls = <T extends string>({
	sort, primary, more, open, filterCount, onOpen, onClose, onPick, onOpenFilters,
}: {
	sort: T
	primary: Array<SortChoiceLike<T>>
	more: Array<SortChoiceLike<T>>
	open: boolean
	filterCount: number
	onOpen: () => void
	onClose: () => void
	onPick: (next: T) => void
	/** Absent where the picker owns no filter surface. */
	onOpenFilters?: () => void
}) => (
	<>
		<div className="sort-row">
			<button
				type="button"
				className="sort-menu"
				aria-haspopup="dialog"
				aria-expanded={open}
				onClick={onOpen}
			>
				<span className="sort-menu-copy">
					<span className="caption">Sortiert nach</span> <strong>{[...primary, ...more].find(choice => choice.value === sort)?.label}</strong>
				</span>
				<ChevronIcon />
			</button>
			{onOpenFilters && (
				<button
					type="button"
					className="filter-open"
					aria-label={filterCount > 0 ? `Filter (${filterCount})` : 'Filter'}
					aria-haspopup="dialog"
					onClick={onOpenFilters}
				>
					<SlidersIcon />
					<span>Filter</span>
					{filterCount > 0 && (
						<span className="filter-count num" aria-hidden="true">{filterCount}</span>
					)}
				</button>
			)}
		</div>
		<Sheet open={open} title="Sortieren" onClose={onClose}>
			<div className="sort-options" role="radiogroup" aria-label="Sortieren">
				{primary.map(choice => (
					<SortOption key={choice.value} choice={choice} current={sort} onPick={onPick} />
				))}
				<details className="sort-more" open={more.some(choice => choice.value === sort) || undefined}>
					<summary>
						<span>Weitere Sortierungen</span>
						<span className="caption num">{more.length}</span>
					</summary>
					<fieldset className="sort-group" aria-label="Weitere Sortierungen">
						{more.map(choice => (
							<SortOption key={choice.value} choice={choice} current={sort} onPick={onPick} />
						))}
					</fieldset>
				</details>
			</div>
			<p className="caption">Ein Tipp sortiert und schlie&szlig;t das Blatt. Filter bleiben, wie sie sind.</p>
		</Sheet>
	</>
)

/**
 * The active filters as chips the traveller can drop one by one, and
 * the day's cheapest under them - re-derived, because the calendar's
 * figure may have been filtered away (2026-08 design).
 */
export const ActiveFilterChips = ({ entries, cheapestNow, onFilters, onReset }: {
	entries: Array<{ key: string, label: string, without: FareFilters }>
	/** Shown only when the filters hid something. */
	cheapestNow: number | null
	onFilters: (next: FareFilters) => void
	onReset: () => void
}) => (
	<div className="filter-chips">
		<fieldset className="chips" aria-label="Aktive Filter">
			{entries.map(entry => (
				<button
					key={entry.key}
					type="button"
					className="chip is-active"
					aria-label={`${entry.label} entfernen`}
					onClick={() => onFilters(entry.without)}
				>
					{entry.label}
					<CloseIcon />
				</button>
			))}
			<button type="button" className="link-button caption" onClick={onReset}>
				Zur&uuml;cksetzen
			</button>
		</fieldset>
		{cheapestNow !== null && (
			<p className="caption">g&uuml;nstigste jetzt {formatEuro(cheapestNow)} {'\u20ac'}</p>
		)}
	</div>
)

export const PendingComparisons = ({ labels }: { labels: string[] }) => (
	<div className="picker-loading-status" role="status" aria-live="polite">
		<span className="picker-loading-spinner" aria-hidden="true" />
		<span className="picker-loading-copy">
			<strong>Weitere Verbindungen werden erg&auml;nzt.</strong>
			<span className="caption">{labels.join(' \u00b7 ')}</span>
		</span>
	</div>
)

export const ListLoading = () => (
	<div className="picker-loading-status" role="status" aria-live="polite">
		<span className="picker-loading-spinner" aria-hidden="true" />
		<strong>Verbindungen werden geladen.</strong>
	</div>
)

/**
 * Under the sort control it qualifies, and naming the operator rather
 * than "andere Anbieter": occupancy, waiting time and punctuality are
 * DB figures, so under those sorts the trips follow the DB rows, and
 * the line says exactly whose rows and why.
 */
export const OperatorOrderNote = ({ names }: { names: string[] }) => (
	<p className="caption">
		{names.length === 1
			? <>{names[0]} steht ohne P&uuml;nktlichkeits- und Auslastungsdaten am Ende.</>
			: <>Verbindungen ohne P&uuml;nktlichkeits- und Auslastungsdaten stehen am Ende.</>}
	</p>
)

const WatchDayOffer = ({ watched, offerWatch, onWatch }: {
	watched: boolean
	offerWatch: boolean
	onWatch: () => void
}) => {
	if (watched) {
		return <p className="caption"><TicketIcon /> Dieser Tag wird beobachtet. Du findest den Preisalarm unter Preise.</p>
	}
	if (!offerWatch) {
		return null
	}
	return (
		<>
			<button type="button" className="is-primary" onClick={onWatch}>
				Preis f&uuml;r diesen Tag beobachten
			</button>
			<p className="caption">
				Die App meldet jeden neuen Tiefstpreis f&uuml;r diesen Tag.
			</p>
		</>
	)
}

export const DayFooter = ({ watched, offerWatch, onWatch, shopLink }: {
	watched: boolean
	offerWatch: boolean
	onWatch: () => void
	shopLink: string
}) => (
	<div className="day-footer">
		{/*
		  * Watching ONE day, not a window. Someone who already knows they
		  * travel on the 14th does not want the 3rd to be checked - and a
		  * rolling watch spends most of its request budget on days they will
		  * never book.
		  */}
		<WatchDayOffer watched={watched} offerWatch={offerWatch} onWatch={onWatch} />

		<ExternalBookingAction
			href={shopLink}
			className="caption"
		>
			Alle Verbindungen f&uuml;r diesen Tag auf bahn.de
		</ExternalBookingAction>
		{/* "Preise unverbindlich" is said once, on the booking step where
		    the hand-off happens (2026-09-05 audit, B2). */}
	</div>
)

/**
 * The filter sheet over its own draft, and the question a changed draft asks
 * when it is closed without applying.
 */
export const FilterSheets = ({
	draft, operators, valid, count, askDiscard, calendarOnly = false, applyLabel,
	onChange, onValidityChange, onReset, onClose, onApply, onKeepDraft, onDiscard,
}: {
	draft: FareFilters | null
	operators: OperatorProvider[]
	valid: boolean
	/** How many connections the draft would show; absent when `applyLabel` words the button. */
	count?: number
	askDiscard: boolean
	/** The Tag step's sheet: no quality fields, and the footer says `applyLabel` instead of a count. */
	calendarOnly?: boolean
	applyLabel?: string
	onChange: (next: FareFilters) => void
	onValidityChange: (valid: boolean) => void
	onReset: () => void
	onClose: () => void
	onApply: () => void
	onKeepDraft: () => void
	onDiscard: () => void
}) => {
	const showLabel = applyLabel ?? `${connectionCount(count ?? 0)} zeigen`
	return (
		<>
			<Sheet
				open={draft !== null}
				title="Filter"
				action={(
					<button
						type="button"
						className="link-button caption"
						onClick={onReset}
					>
						Zur&uuml;cksetzen
					</button>
				)}
				onClose={onClose}
				footer={(
					<>
						{/* The sheet answers with the list it produces, not a bare "Fertig". */}
						<button type="button" className="is-primary is-block" onClick={onApply} disabled={!valid}>
							{showLabel}
						</button>
						<p className="caption">Standards legst du im Profil fest.</p>
					</>
				)}
			>
				{draft && (
					<FilterFields
						filters={draft}
						operators={operators}
						onChange={onChange}
						onValidityChange={onValidityChange}
						calendarOnly={calendarOnly}
					/>
				)}
			</Sheet>
			<ConfirmationDialog
				open={askDiscard}
				title="Filter anwenden?"
				description={'Du hast Filter ge\u00e4ndert. Ohne Anwenden bleibt die Liste, wie sie ist.'}
				cancelLabel="Verwerfen"
				confirmLabel={showLabel}
				onClose={onKeepDraft}
				onCancel={onDiscard}
				onConfirm={onApply}
				confirmDisabled={!valid}
			/>
		</>
	)
}
