import { createContext, useContext, useId } from 'react'
import { alertSentence, scheduleSentence } from '../lib/watch-view.js'
import { WatchDayRow } from './WatchCta-day-row.js'
import type { WatchDay } from './WatchCta-model.js'
import { useNamedDayWatchState } from './WatchCta-state.js'
import { NamedDayWatchSwitchRow } from './WatchCta-switch.js'

export { defaultWatchThreshold, type WatchDay } from './WatchCta-model.js'
export { ThresholdWatch, type ThresholdRoute } from './WatchCta-threshold.js'

/**
 * Both offers use one row and one limit per direction. A named-day watch stores
 * that one date; a flexible watch stores the searched range. Their interaction
 * stays identical so a return journey never hides two independent watches
 * behind one shared input or button.
 */

/**
 * How `NamedDayWatch` is drawn where it is placed. The day step shows it as
 * rows with one Beobachten each; the booking summary hosts it as one switch
 * row with the limits behind Aendern (2026-09 design, 2b). The summary sets
 * this from outside because it never owns the days or their limits.
 */
export const NamedDayWatchSwitch = createContext(false)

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
	const state = useNamedDayWatchState(days, onWatch)
	const { limits, setLimit, busy, added, add } = state

	if (asSwitch) {
		return <NamedDayWatchSwitchRow days={days} switchId={switchId} state={state} onUnwatch={onUnwatch} />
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
						onChange={value => setLimit(day.leg, value)}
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
