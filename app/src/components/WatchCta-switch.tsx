import { useRef } from 'react'
import { formatEuro } from '../lib/filters.js'
import { WatchDayRow } from './WatchCta-day-row.js'
import { limitFor, type WatchDay } from './WatchCta-model.js'
import type { NamedDayWatchState } from './WatchCta-state.js'

const SEPARATOR = ' \u00b7 '
const INVALID_LIMIT = 'Bitte g\u00fcltige Preislimits gr\u00f6\u00dfer als 0 \u20ac eingeben.'

/** Every day's limit in euro, one figure when all match, or null while one is missing. */
const limitFiguresOf = (days: WatchDay[], limits: Record<string, string>): string | null => {
	const thresholds = days.map(day => limitFor(limits, day.leg))
	const shown = thresholds.every(threshold => threshold === thresholds[0])
		? thresholds.slice(0, 1)
		: thresholds
	return shown.every((threshold): threshold is number => threshold !== null)
		? shown.map(threshold => `${formatEuro(threshold)} \u20ac`).join(' / ')
		: null
}

/** The caption beside the switch: progress while busy, else the limit or what is watched. */
const switchNote = ({ busy, done, undoable, limitFigures }: {
	busy: boolean
	done: boolean
	undoable: boolean
	limitFigures: string | null
}): string => {
	if (busy) {
		return done ? 'Wird zur\u00fcckgenommen \u2026' : 'Wird hinzugef\u00fcgt \u2026'
	}
	if (limitFigures === null) {
		return 'Noch kein Limit'
	}
	return undoable ? `Beobachtet ab ${limitFigures}` : `Limit ${limitFigures}`
}

const UndoActions = ({ onChange, onUndo }: { onChange: () => void, onUndo: () => void }) => (
	<>
		{SEPARATOR}
		{/* Change = take back and reopen the limit; the same alarm cannot be re-limited here. */}
		<button
			type="button"
			className="link-button caption"
			onClick={onChange}
		>
			&Auml;ndern
		</button>
		{SEPARATOR}
		<button
			type="button"
			className="link-button caption"
			onClick={onUndo}
		>
			R&uuml;ckg&auml;ngig
		</button>
	</>
)

const ChangeLimit = ({ onOpen }: { onOpen: () => void }) => (
	<>
		{SEPARATOR}
		<button type="button" className="link-button caption" aria-expanded={false} onClick={onOpen}>
			&Auml;ndern
		</button>
	</>
)

/** Lays every pending day's alarm in turn once nothing else runs and every limit is set. */
const watchAll = async (state: NamedDayWatchState, pending: WatchDay[], ready: boolean): Promise<void> => {
	if (state.busy !== null || !ready) {
		return
	}
	for (const day of pending) {
		await state.add(day)
	}
}

/** Takes back every alarm laid in this session, one direction after the other. */
const unwatchAll = async (
	state: NamedDayWatchState,
	days: WatchDay[],
	onUnwatch: ((day: WatchDay) => Promise<void> | void) | undefined,
): Promise<void> => {
	const laid = days.filter(day => state.added.has(day.leg))
	const first = laid[0]
	if (state.busy !== null || !onUnwatch || first === undefined) {
		return
	}
	state.setBusy(first.leg)
	try {
		for (const day of laid) {
			await onUnwatch(day)
		}
		state.setAdded(new Set())
	} finally {
		state.setBusy(null)
	}
}

/**
 * The open limits in place of the switch: one input per day and exactly one way
 * to activate them, the outlined button below. No checkbox, no Beobachten per row.
 */
const SwitchLimitEditor = ({ days, state, title, ready, onActivate, onCancel }: {
	days: WatchDay[]
	state: NamedDayWatchState
	title: string
	ready: boolean
	onActivate: () => void
	onCancel: () => void
}) => (
	<>
		<strong className="watch-switch-title">{title}</strong>
		<ul className="watch-day-list">
			{days.map(day => (
				<WatchDayRow
					key={day.leg + '-' + day.isoDay}
					day={day}
					roundTrip={days.length > 1}
					value={state.limits[day.leg] ?? ''}
					disabled={day.watched || state.added.has(day.leg)}
					busy={state.busy === day.leg}
					editor
					onChange={value => state.setLimit(day.leg, value)}
				/>
			))}
		</ul>
		{!ready && <p className="error" role="alert">{INVALID_LIMIT}</p>}
		<div className="watch-switch-actions">
			<button
				type="button"
				className="watch-switch-activate"
				disabled={!ready || state.busy !== null}
				onClick={onActivate}
			>
				{days.length > 1 ? 'Mit diesen Limits beobachten' : 'Mit diesem Limit beobachten'}
			</button>
			<button type="button" className="text-action" disabled={state.busy !== null} onClick={onCancel}>
				Abbrechen
			</button>
		</div>
	</>
)

/**
 * One switch for every chosen day (2026-09 design, 2b): on means each
 * direction gets its own alarm at its own limit - the same watches the
 * rows below add one by one. An alarm laid HERE, in this session, comes
 * back off with the switch (Entwurf E2, 2026-09-07); one that already
 * existed before the summary opened is Preise's to remove, because it may
 * have collected prices the traveller wants to keep.
 */
export const NamedDayWatchSwitchRow = ({ days, switchId, state, onUnwatch }: {
	days: WatchDay[]
	switchId: string
	state: NamedDayWatchState
	onUnwatch?: (day: WatchDay) => Promise<void> | void
}) => {
	const { limits, busy, added, editing, setEditing } = state
	const roundTrip = days.length > 1
	const title = roundTrip ? 'Preise beobachten' : 'Preis beobachten'
	const pending = days.filter(day => !day.watched && !added.has(day.leg))
	const done = pending.length === 0
	const undoable = onUnwatch !== undefined && added.size > 0
	const ready = pending.every(day => limitFor(limits, day.leg) !== null)
	const idle = busy === null
	const locked = done ? !undoable : !ready
	// What the limits were when the editor opened, so Abbrechen can put them back.
	const opened = useRef(limits)
	const toggle = (): void => {
		void (done ? unwatchAll(state, days, onUnwatch) : watchAll(state, pending, ready))
	}
	const openEditor = (): void => {
		opened.current = limits
		setEditing(true)
	}
	const activate = (): void => {
		void watchAll(state, pending, ready).then(() => setEditing(false))
	}
	const cancel = (): void => {
		for (const day of days) {
			state.setLimit(day.leg, opened.current[day.leg] ?? '')
		}
		setEditing(false)
	}
	const reopen = (): void => {
		void unwatchAll(state, days, onUnwatch).then(openEditor)
	}
	const undo = (): void => {
		void unwatchAll(state, days, onUnwatch)
	}

	if (editing && !done) {
		return (
			<div className="watch-switch is-editing">
				<SwitchLimitEditor
					days={days}
					state={state}
					title={title}
					ready={ready}
					onActivate={activate}
					onCancel={cancel}
				/>
			</div>
		)
	}

	return (
		<div className="watch-switch">
			<div className="switch-row">
				<input
					type="checkbox"
					id={switchId}
					checked={done}
					disabled={locked || !idle}
					aria-describedby={`${switchId}-note`}
					onChange={toggle}
				/>
				<span className="switch-row-copy">
					<label htmlFor={switchId}>{title}</label>
					<span className="caption">
						<span id={`${switchId}-note`}>
							{roundTrip && !undoable && !done && idle && <>Je Richtung ein Alarm{SEPARATOR}</>}
							{switchNote({ busy: !idle, done, undoable, limitFigures: limitFiguresOf(days, limits) })}
						</span>
						{!done && <ChangeLimit onOpen={openEditor} />}
						{undoable && idle && <UndoActions onChange={reopen} onUndo={undo} />}
					</span>
				</span>
			</div>
		</div>
	)
}
