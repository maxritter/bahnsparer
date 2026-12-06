import { useState } from 'react'
import { formatEuro } from '../lib/filters.js'
import { shortDate } from '../lib/labels.js'
import { dayDirection, parsedThreshold, watchActionLabel, type WatchDay } from './WatchCta-model.js'

const DAY_ACTION_LABELS = {
	watched: 'Beobachtet',
	busy: 'Wird hinzugef\u00fcgt \u2026',
	idle: 'Beobachten',
}

/** The open limit input; outside the summary's editor it closes with Fertig. */
const DayLimitInput = ({ direction, value, busy, editor, onChange, onDone }: {
	direction: string
	value: string
	busy: boolean
	editor: boolean
	onChange: (next: string) => void
	onDone: () => void
}) => (
	<label className="watch-day-limit">
		<span className="caption">Preislimit</span>
		<span className="watch-sheet-input">
			<input
				type="number"
				className="num"
				inputMode="decimal"
				min="0.01"
				step="0.01"
				value={value}
				disabled={busy}
				aria-label={'Preislimit f\u00fcr ' + direction + ' in Euro'}
				onChange={event => onChange(event.target.value)}
			/>
			<strong>{'\u20ac'}</strong>
		</span>
		{!editor && (
			<button type="button" className="link-button caption" onClick={onDone}>
				Fertig
			</button>
		)}
	</label>
)

/** The limit and current low as a caption, with Aendern while the row can still change. */
const DayLimitFacts = ({ limit, price, changeable, onChange }: {
	limit: number | null
	price: number | null
	changeable: boolean
	onChange: () => void
}) => (
	<span className="caption watch-day-facts">
		{limit === null
			? 'Noch kein Limit'
			: <>Limit {formatEuro(limit)} {'\u20ac'}</>}
		{typeof price === 'number' && <> {'\u00b7'} aktuell {formatEuro(price)} {'\u20ac'}</>}
		{changeable && (
			<>
				{' '}
				<button type="button" className="link-button caption" onClick={onChange}>
					&Auml;ndern
				</button>
			</>
		)}
	</span>
)

/**
 * One direction as a row (2026-08 design): which day, the limit and the
 * current low as a caption, one tap to watch. The limit becomes an input only
 * while it is being changed, so the default path stays one tap.
 */
export const WatchDayRow = ({ day, roundTrip, value, disabled, busy, editor = false, onChange, onAdd }: {
	day: WatchDay
	roundTrip: boolean
	value: string
	disabled: boolean
	busy: boolean
	/**
	 * Inside the summary's Aendern block: the limit input stands open and the
	 * row has no Beobachten of its own - the switch above watches every day.
	 */
	editor?: boolean
	onChange: (next: string) => void
	onAdd?: () => void
}) => {
	const [editing, setEditing] = useState(false)
	const direction = dayDirection(day, roundTrip)
	const limit = parsedThreshold(value)
	const inputOpen = (editing || editor) && !disabled

	return (
		<li className="watch-day-row">
			<div className="watch-day-copy">
				<strong>{direction} {'\u00b7'} {shortDate(day.isoDay)}</strong>
				<span className="caption">{day.from} {'\u2192'} {day.to}</span>
				{inputOpen
					? (
						<DayLimitInput
							direction={direction}
							value={value}
							busy={busy}
							editor={editor}
							onChange={onChange}
							onDone={() => setEditing(false)}
						/>
					)
					: (
						<DayLimitFacts
							limit={limit}
							price={day.price}
							changeable={!disabled && !editor}
							onChange={() => setEditing(true)}
						/>
					)}
			</div>
			{!editor && (
				<button
					type="button"
					className="chip-button"
					aria-label={direction + ' beobachten'}
					aria-pressed={disabled}
					disabled={disabled || busy || limit === null}
					onClick={onAdd}
				>
					{watchActionLabel(disabled, busy, DAY_ACTION_LABELS)}
				</button>
			)}
		</li>
	)
}
