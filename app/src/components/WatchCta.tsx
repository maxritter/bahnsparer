import { createContext, useContext, useId, useState } from 'react'
import { formatEuro } from '../lib/filters.js'
import { shortDate } from '../lib/labels.js'
import { alertSentence, scheduleSentence } from '../lib/watch-view.js'
import { windowLabel } from './SearchWhen.js'
import { Sheet } from './Sheet.js'
import { BellIcon } from './Icons.js'
import type { PriceStats } from '../lib/calendar.js'

/**
 * Both offers use one row and one limit per direction. A named-day watch stores
 * that one date; a flexible watch stores the searched range. Their interaction
 * stays identical so a return journey never hides two independent watches
 * behind one shared input or button.
 */

export interface WatchDay {
	leg: 'outbound' | 'inbound'
	isoDay: string
	price: number | null
	from: string
	to: string
	/** This exact day already has a watch of its own on this route. */
	watched: boolean
}

export const defaultWatchThreshold = (price: number | null): string =>
	(typeof price === 'number' && Number.isFinite(price)
		? Math.max(0.01, Math.round((price - 1) * 100) / 100).toFixed(2)
		: '')

const parsedThreshold = (value: string): number | null => {
	const parsed = Number(value.replace(',', '.'))
	return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

/**
 * How `NamedDayWatch` is drawn where it is placed. The day step shows it as
 * rows with one Beobachten each; the booking summary hosts it as one switch
 * row with the limits behind Aendern (2026-09 design, 2b). The summary sets
 * this from outside because it never owns the days or their limits.
 */
export const NamedDayWatchSwitch = createContext(false)

/**
 * One direction as a row (2026-08 design): which day, the limit and the
 * current low as a caption, one tap to watch. The limit becomes an input only
 * while it is being changed, so the default path stays one tap.
 */
const WatchDayRow = ({ day, roundTrip, value, disabled, busy, editor = false, onChange, onAdd }: {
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
	const direction = roundTrip
		? (day.leg === 'inbound' ? 'R\u00fcckfahrt' : 'Hinfahrt')
		: 'Diese Fahrt'
	const limit = parsedThreshold(value)

	return (
		<li className="watch-day-row">
			<div className="watch-day-copy">
				<strong>{direction} {'\u00b7'} {shortDate(day.isoDay)}</strong>
				<span className="caption">{day.from} {'\u2192'} {day.to}</span>
				{(editing || editor) && !disabled
					? (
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
								<button type="button" className="link-button caption" onClick={() => setEditing(false)}>
									Fertig
								</button>
							)}
						</label>
					)
					: (
						<span className="caption watch-day-facts">
							{limit !== null
								? <>Limit {formatEuro(limit)} {'\u20ac'}</>
								: 'Noch kein Limit'}
							{typeof day.price === 'number' && <> {'\u00b7'} aktuell {formatEuro(day.price)} {'\u20ac'}</>}
							{!disabled && !editor && (
								<>
									{' '}
									<button type="button" className="link-button caption" onClick={() => setEditing(true)}>
										&Auml;ndern
									</button>
								</>
							)}
						</span>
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
					{disabled ? 'Beobachtet' : busy ? 'Wird hinzugef\u00fcgt \u2026' : 'Beobachten'}
				</button>
			)}
		</li>
	)
}

/**
 * Watch the chosen travel days individually, one row per direction, with a
 * limit one euro below that day's current low (2026-08 design, P8): the
 * bridge from a search into Preise.
 */
export const NamedDayWatch = ({
	days, native = true, schedule = true, title = 'Preis weiter beobachten', onWatch, onUnwatch,
}: {
	days: WatchDay[]
	/** One sentence on which active filters the background run carries. */
	filterNote?: string | null
	/** Android or iOS: the only platforms with background checks to promise. */
	native?: boolean
	/** Say how often the checks run; false where the surface around already does. */
	schedule?: boolean
	/** The card's heading; a surface that already names the step passes none. */
	title?: string | null
	onWatch: (day: WatchDay, threshold: number) => Promise<void> | void
	/**
	 * Takes back an alarm this switch laid in this session (Entwurf E2,
	 * 2026-09-07). Absent, the switch stays on once set, as it did before.
	 */
	onUnwatch?: (day: WatchDay) => Promise<void> | void
}) => {
	const roundTrip = days.length > 1
	const asSwitch = useContext(NamedDayWatchSwitch)
	const switchId = useId()
	const [limits, setLimits] = useState<Record<string, string>>(() => Object.fromEntries(
		days.map(day => [day.leg, defaultWatchThreshold(day.price)]),
	))
	const [busy, setBusy] = useState<'outbound' | 'inbound' | null>(null)
	const [added, setAdded] = useState<Set<'outbound' | 'inbound'>>(() => new Set())
	const [editing, setEditing] = useState(false)

	const add = async (day: WatchDay): Promise<void> => {
		const threshold = parsedThreshold(limits[day.leg] ?? '')
		if (threshold === null) return
		setBusy(day.leg)
		try {
			await onWatch(day, threshold)
			setAdded(current => new Set(current).add(day.leg))
		} finally {
			setBusy(null)
		}
	}

	if (asSwitch) {
		/*
		 * One switch for every chosen day (2026-09 design, 2b): on means each
		 * direction gets its own alarm at its own limit - the same watches the
		 * rows below add one by one. An alarm laid HERE, in this session, comes
		 * back off with the switch (Entwurf E2, 2026-09-07); one that already
		 * existed before the summary opened is Preise's to remove, because it may
		 * have collected prices the traveller wants to keep.
		 */
		const pending = days.filter(day => !day.watched && !added.has(day.leg))
		const done = pending.length === 0
		const undoable = onUnwatch !== undefined && added.size > 0
		const thresholds = days.map(day => parsedThreshold(limits[day.leg] ?? ''))
		const ready = pending.every(day => parsedThreshold(limits[day.leg] ?? '') !== null)
		const shown = thresholds.every(threshold => threshold === thresholds[0])
			? thresholds.slice(0, 1)
			: thresholds
		const limitFigures = shown.every((threshold): threshold is number => threshold !== null)
			? shown.map(threshold => `${formatEuro(threshold)} \u20ac`).join(' / ')
			: null
		const limitLine = limitFigures !== null ? <>Limit {limitFigures}</> : 'Noch kein Limit'
		const watchAll = async (): Promise<void> => {
			if (busy !== null || !ready) return
			for (const day of pending) await add(day)
		}
		const unwatchAll = async (): Promise<void> => {
			if (busy !== null || !onUnwatch) return
			const laid = days.filter(day => added.has(day.leg))
			if (laid.length === 0) return
			setBusy(laid[0].leg)
			try {
				for (const day of laid) await onUnwatch(day)
				setAdded(new Set())
			} finally {
				setBusy(null)
			}
		}
		return (
			<div className="watch-switch">
				<div className="switch-row">
					<input
						type="checkbox"
						id={switchId}
						checked={done}
						disabled={(done && !undoable) || busy !== null || (!done && !ready)}
						aria-describedby={`${switchId}-note`}
						onChange={() => { void (done ? unwatchAll() : watchAll()) }}
					/>
					<span className="switch-row-copy">
						<label htmlFor={switchId}>{roundTrip ? 'Preise beobachten' : 'Preis beobachten'}</label>
						<span className="caption">
							<span id={`${switchId}-note`}>
								{roundTrip && !undoable && <>je Richtung ein Alarm, </>}
								{busy !== null
									? (done ? 'Wird zur\u00fcckgenommen \u2026' : 'Wird hinzugef\u00fcgt \u2026')
									: undoable && limitFigures !== null
										? <>Beobachtet ab {limitFigures}</>
										: limitLine}
							</span>
							{!done && (
								<>
									{' \u00b7 '}
									<button
										type="button"
										className="link-button caption"
										aria-expanded={editing}
										onClick={() => setEditing(current => !current)}
									>
										{editing ? 'Fertig' : <>&Auml;ndern</>}
									</button>
								</>
							)}
							{undoable && busy === null && (
								<>
									{' \u00b7 '}
									{/* Change = take back and reopen the limit; the same alarm cannot be re-limited here. */}
									<button
										type="button"
										className="link-button caption"
										onClick={() => { void unwatchAll().then(() => setEditing(true)) }}
									>
										&Auml;ndern
									</button>
									{' \u00b7 '}
									<button
										type="button"
										className="link-button caption"
										onClick={() => { void unwatchAll() }}
									>
										R&uuml;ckg&auml;ngig
									</button>
								</>
							)}
						</span>
					</span>
				</div>
				{editing && !done && (
					<ul className="watch-day-list">
						{days.map(day => (
							<WatchDayRow
								key={day.leg + '-' + day.isoDay}
								day={day}
								roundTrip={roundTrip}
								value={limits[day.leg] ?? ''}
								disabled={day.watched || added.has(day.leg)}
								busy={busy === day.leg}
								editor
								onChange={value => setLimits(current => ({ ...current, [day.leg]: value }))}
							/>
						))}
					</ul>
				)}
			</div>
		)
	}

	return (
		<div className="watch-cta watch-days">
			{title && <h4 className="watch-days-title">{title}</h4>}
			<p className="caption">
				{roundTrip
					? <>Je Richtung ein Alarm; Startlimit 1 {'\u20ac'} unter dem jeweiligen Tagestiefstpreis.</>
					: <>Startlimit: 1 {'\u20ac'} unter dem Tiefstpreis des Tages.</>}
			</p>
			<ul className="watch-day-list">
				{days.map(day => (
					<WatchDayRow
						key={day.leg + '-' + day.isoDay}
						day={day}
						roundTrip={roundTrip}
						value={limits[day.leg] ?? ''}
						disabled={day.watched || added.has(day.leg)}
						busy={busy === day.leg}
						onChange={value => setLimits(current => ({ ...current, [day.leg]: value }))}
						onAdd={() => { void add(day) }}
					/>
				))}
			</ul>
			<p className="caption">
				{alertSentence(true)}
				{schedule && <> {scheduleSentence(native)}</>}
			</p>
		</div>
	)
}

export interface ThresholdRoute {
	leg: 'outbound' | 'inbound'
	from: string
	to: string
	stats: PriceStats | null
	/** The searched days, for the sheet's caption. */
	window: { from: string, to: string }
	/**
	 * Stored as exact dates rather than a rolling window, which is what makes
	 * the watch also report a rise - the same rule App uses when it saves one.
	 */
	dated: boolean
}

/** One direction inside the sheet: its limit, and what that limit means. */
const ThresholdOption = ({ route, roundTrip, value, disabled, busy, onChange, onAdd }: {
	route: ThresholdRoute
	roundTrip: boolean
	value: string
	disabled: boolean
	busy: boolean
	onChange: (next: string) => void
	onAdd: () => void
}) => {
	const direction = route.leg === 'inbound' ? 'R\u00fcckfahrt' : 'Hinfahrt'
	const cheapest = route.stats?.cheapest ?? null
	const preset = defaultWatchThreshold(cheapest)
	const limitNote = cheapest === null
		? 'Noch kein vollst\u00e4ndiger Preis.'
		: value === preset
			? `1,00 \u20ac unter dem aktuellen Tiefstpreis (${formatEuro(cheapest)} \u20ac)`
			: `Aktueller Tiefstpreis ${formatEuro(cheapest)} \u20ac \u00b7 ${shortDate(route.stats!.cheapestDay)}`
	const valid = parsedThreshold(value) !== null

	return (
		<div className="watch-sheet-route">
			<p className="caption">
				{roundTrip && <><strong>{direction}</strong> {'\u00b7'} </>}
				{route.from} {'\u2192'} {route.to} {'\u00b7'} {windowLabel({ kind: 'range', ...route.window })}
				{!roundTrip && <> {'\u00b7'} mit deinen Optionen</>}
			</p>
			<div className="watch-sheet-limit">
				<span className="caption is-strong">Melden, wenn der Preis unter</span>
				<span className="watch-sheet-input">
					<input
						type="number"
						className="num"
						inputMode="decimal"
						min="0.01"
						step="0.01"
						value={value}
						disabled={disabled || busy}
						aria-label={'Preislimit f\u00fcr ' + direction + ' in Euro'}
						onChange={event => onChange(event.target.value)}
					/>
					<strong>{'\u20ac'}</strong>
				</span>
				<span className="caption">{limitNote}</span>
			</div>
			{roundTrip && (
				<button
					type="button"
					className="book is-quiet is-block"
					disabled={disabled || busy || !valid}
					onClick={onAdd}
				>
					{disabled ? `${direction} wird beobachtet` : busy ? 'Wird hinzugef\u00fcgt ...' : `${direction} beobachten`}
				</button>
			)}
		</div>
	)
}

/**
 * Watch a whole range against a price limit - one quiet button under the
 * calendar, and a sheet that asks exactly one thing per line (2026-08 design).
 *
 * A round trip makes TWO watches, one per direction, and the limit applies to
 * each of them separately - so both routes are named here rather than left to
 * be discovered on the watch list. "Ab 30 EUR" beside a Berlin-Munich round
 * trip otherwise reads as a limit on the 60 EUR total, which it is not.
 */
export const ThresholdWatch = ({ routes, native, onWatch }: {
	/** One sentence on which active filters the background run carries. */
	filterNote?: string | null
	/** The routes that will be watched, in travel order. */
	routes: ThresholdRoute[]
	/** Android or iOS: the only platforms with background checks to promise. */
	native: boolean
	onWatch: (leg: 'outbound' | 'inbound', threshold: number) => Promise<void> | void
}) => {
	const roundTrip = routes.length > 1
	const [open, setOpen] = useState(false)
	const [limits, setLimits] = useState<Record<string, string>>(() => Object.fromEntries(
		routes.map(route => [route.leg, defaultWatchThreshold(route.stats?.cheapest ?? null)]),
	))
	const [busy, setBusy] = useState<'outbound' | 'inbound' | null>(null)
	const [added, setAdded] = useState<Set<'outbound' | 'inbound'>>(() => new Set())

	const add = async (route: ThresholdRoute): Promise<void> => {
		const threshold = parsedThreshold(limits[route.leg] ?? '')
		if (threshold === null) return
		setBusy(route.leg)
		try {
			await onWatch(route.leg, threshold)
			setAdded(current => new Set(current).add(route.leg))
			if (!roundTrip) setOpen(false)
		} finally {
			setBusy(null)
		}
	}

	const single = routes[0]
	const singleValid = single !== undefined && parsedThreshold(limits[single.leg] ?? '') !== null
	const allAdded = routes.every(route => added.has(route.leg))

	return (
		<div className="watch-cta">
			<button
				type="button"
				className="book is-quiet is-block watch-open"
				aria-haspopup="dialog"
				onClick={() => setOpen(true)}
			>
				<BellIcon /> {allAdded ? 'Preis wird beobachtet' : 'Preis f\u00fcr diesen Zeitraum beobachten'}
			</button>
			<Sheet
				open={open}
				title="Preis beobachten"
				onClose={() => setOpen(false)}
				footer={(
					<>
						{!roundTrip && single && (
							<button
								type="button"
								className="is-primary is-block"
								disabled={added.has(single.leg) || busy !== null || !singleValid}
								onClick={() => { void add(single) }}
							>
								<BellIcon /> {added.has(single.leg)
									? 'Wird beobachtet'
									: busy !== null ? 'Wird hinzugef\u00fcgt ...' : 'Beobachten'}
							</button>
						)}
						<p className="caption">{scheduleSentence(native)}</p>
					</>
				)}
			>
				{routes.map(route => (
					<ThresholdOption
						key={route.leg}
						route={route}
						roundTrip={roundTrip}
						value={limits[route.leg] ?? ''}
						disabled={added.has(route.leg)}
						busy={busy === route.leg}
						onChange={value => setLimits(current => ({ ...current, [route.leg]: value }))}
						onAdd={() => { void add(route) }}
					/>
				))}
			</Sheet>
		</div>
	)
}
