import { useEffect, useRef, type RefObject } from 'react'
import { formatEuro } from '../lib/filters.js'
import { WatchDayRow } from './WatchCta-day-row.js'
import { limitFor, type WatchDay, type WatchLeg } from './WatchCta-model.js'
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

const UndoActions = ({ changeRef, onChange, onUndo }: {
	changeRef: RefObject<HTMLButtonElement | null>
	onChange: () => void
	onUndo: () => void
}) => (
	<>
		{SEPARATOR}
		<button
			ref={changeRef}
			type="button"
			className="link-button caption"
			aria-expanded={false}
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

const ChangeLimit = ({ changeRef, onOpen }: {
	changeRef: RefObject<HTMLButtonElement | null>
	onOpen: () => void
}) => (
	<>
		{SEPARATOR}
		<button ref={changeRef} type="button" className="link-button caption" aria-expanded={false} onClick={onOpen}>
			&Auml;ndern
		</button>
	</>
)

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
 * to activate or update them, the outlined button below. No checkbox, no Beobachten per row.
 */
const SwitchLimitEditor = ({ days, editableLegs, updating, state, title, ready, onActivate, onCancel }: {
	days: WatchDay[]
	editableLegs: ReadonlySet<WatchLeg>
	updating: boolean
	state: NamedDayWatchState
	title: string
	ready: boolean
	onActivate: () => void
	onCancel: () => void
}) => {
	const confirmLabel = updating
		? 'Speichern'
		: (days.length > 1 ? 'Mit diesen Limits beobachten' : 'Mit diesem Limit beobachten')
	return (
		<>
			<strong className="watch-switch-title">{title}</strong>
			<ul className="watch-day-list">
				{days.map(day => (
					<WatchDayRow
						key={day.leg + '-' + day.isoDay}
						day={day}
						roundTrip={days.length > 1}
						value={state.limits[day.leg] ?? ''}
						disabled={!editableLegs.has(day.leg)}
						busy={state.busy !== null}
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
					{confirmLabel}
				</button>
				<button type="button" className="text-action" disabled={state.busy !== null} onClick={onCancel}>
					Abbrechen
				</button>
			</div>
		</>
	)
}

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
	const editable = done ? days.filter(day => added.has(day.leg)) : pending
	const editableLegs = new Set<WatchLeg>(editable.map(day => day.leg))
	const ready = (editing ? editable : pending).every(day => limitFor(limits, day.leg) !== null)
	const idle = busy === null
	const locked = done ? !undoable : !ready
	// What the limits were when the editor opened, so Abbrechen can put them back.
	const opened = useRef(limits)
	const rootRef = useRef<HTMLDivElement>(null)
	const switchRef = useRef<HTMLInputElement>(null)
	const changeButtonRef = useRef<HTMLButtonElement>(null)
	const wasEditing = useRef(false)
	const exitTarget = useRef<'change' | 'switch'>('change')

	const showEditor = editing && editable.length > 0

	useEffect(() => {
		if (wasEditing.current === showEditor) {
			return
		}
		wasEditing.current = showEditor
		if (showEditor) {
			rootRef.current?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus()
			return
		}
		const target = exitTarget.current === 'switch' && switchRef.current && !switchRef.current.disabled
			? switchRef.current
			: (changeButtonRef.current ?? switchRef.current)
		target?.focus()
	}, [showEditor])

	const toggle = (): void => {
		void (done ? unwatchAll(state, days, onUnwatch) : state.addMany(pending))
	}
	const openEditor = (): void => {
		opened.current = limits
		setEditing(true)
	}
	const activate = (): void => {
		exitTarget.current = 'switch'
		void state.addMany(editable).then(saved => {
			if (saved) {
				setEditing(false)
			}
		})
	}
	const cancel = (): void => {
		exitTarget.current = 'change'
		for (const day of days) {
			state.setLimit(day.leg, opened.current[day.leg] ?? '')
		}
		setEditing(false)
	}
	const undo = (): void => {
		void unwatchAll(state, days, onUnwatch)
	}

	if (showEditor) {
		return (
			<div ref={rootRef} className="watch-switch is-editing">
				<SwitchLimitEditor
					days={days}
					editableLegs={editableLegs}
					updating={done}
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
		<div ref={rootRef} className="watch-switch">
			<div className="switch-row">
				<input
					ref={switchRef}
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
						{!done && <ChangeLimit changeRef={changeButtonRef} onOpen={openEditor} />}
						{undoable && idle && <UndoActions changeRef={changeButtonRef} onChange={openEditor} onUndo={undo} />}
					</span>
				</span>
			</div>
		</div>
	)
}
