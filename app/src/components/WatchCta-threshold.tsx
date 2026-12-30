import { useState } from 'react'
import { formatEuro } from '../lib/filters.js'
import { shortDate } from '../lib/labels.js'
import { scheduleSentence } from '../lib/watch-view.js'
import { windowLabel } from './SearchWhen.js'
import { Sheet } from './Sheet.js'
import { BellIcon } from './Icons.js'
import type { PriceStats } from '../lib/calendar.js'
import {
	defaultWatchThreshold,
	legDirection,
	limitFor,
	parsedThreshold,
	watchActionLabel,
	type WatchLeg,
} from './WatchCta-model.js'

const SHEET_ADDING_LABEL = 'Wird hinzugef\u00fcgt ...'

export interface ThresholdRoute {
	leg: WatchLeg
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

/** What the limit means against the current low, or that no complete price exists yet. */
const limitNoteFor = (stats: PriceStats | null, value: string): string => {
	if (stats === null) {
		return 'Noch kein vollst\u00e4ndiger Preis.'
	}
	const cheapest = formatEuro(stats.cheapest)
	return value === defaultWatchThreshold(stats.cheapest)
		? `1,00 \u20ac unter dem aktuellen Tiefstpreis (${cheapest} \u20ac)`
		: `Aktueller Tiefstpreis ${cheapest} \u20ac \u00b7 ${shortDate(stats.cheapestDay)}`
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
	const direction = legDirection(route.leg)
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
				<span className="caption">{limitNoteFor(route.stats, value)}</span>
			</div>
			{roundTrip && (
				<button
					type="button"
					className="book is-quiet is-block"
					disabled={disabled || busy || !valid}
					onClick={onAdd}
				>
					{watchActionLabel(disabled, busy, {
						watched: `${direction} wird beobachtet`,
						busy: SHEET_ADDING_LABEL,
						idle: `${direction} beobachten`,
					})}
				</button>
			)}
		</div>
	)
}

/** The sheet's single-route action: watch the one direction at its limit. */
const SingleWatchButton = ({ added, busy, valid, onAdd }: {
	added: boolean
	busy: boolean
	valid: boolean
	onAdd: () => void
}) => (
	<button
		type="button"
		className="is-primary is-block"
		disabled={added || busy || !valid}
		onClick={onAdd}
	>
		<BellIcon /> {watchActionLabel(added, busy, {
			watched: 'Wird beobachtet',
			busy: SHEET_ADDING_LABEL,
			idle: 'Beobachten',
		})}
	</button>
)

/**
 * Watch a whole range against a price limit - one quiet button under the
 * calendar, and a sheet that asks exactly one thing per line (2026-08 design).
 *
 * A round trip makes TWO watches, one per direction, and the limit applies to
 * each of them separately - so both routes are named here rather than left to
 * be discovered on the watch list. "Ab 30 EUR" beside a Berlin-Munich round
 * trip otherwise reads as a limit on the 60 EUR total, which it is not.
 */
export const ThresholdWatch = ({ filterNote, routes, native, onWatch }: {
	/** One sentence on which active filters the background run carries. */
	filterNote?: string | null
	/** The routes that will be watched, in travel order. */
	routes: ThresholdRoute[]
	/** Android or iOS: the only platforms with background checks to promise. */
	native: boolean
	onWatch: (leg: WatchLeg, threshold: number) => Promise<void> | void
}) => {
	const roundTrip = routes.length > 1
	const [open, setOpen] = useState(false)
	const [limits, setLimits] = useState<Record<string, string>>(() => Object.fromEntries(
		routes.map(route => [route.leg, defaultWatchThreshold(route.stats?.cheapest ?? null)]),
	))
	const [busy, setBusy] = useState<WatchLeg | null>(null)
	const [added, setAdded] = useState<Set<WatchLeg>>(() => new Set())

	const add = async (route: ThresholdRoute): Promise<void> => {
		const threshold = limitFor(limits, route.leg)
		if (threshold === null) {
			return
		}
		setBusy(route.leg)
		try {
			await onWatch(route.leg, threshold)
			setAdded(current => new Set(current).add(route.leg))
			if (!roundTrip) {
				setOpen(false)
			}
		} finally {
			setBusy(null)
		}
	}

	const single = roundTrip ? undefined : routes[0]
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
						{single && (
							<SingleWatchButton
								added={added.has(single.leg)}
								busy={busy !== null}
								valid={limitFor(limits, single.leg) !== null}
								onAdd={() => { void add(single) }}
							/>
						)}
						{filterNote && <p className="caption">{filterNote}</p>}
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
