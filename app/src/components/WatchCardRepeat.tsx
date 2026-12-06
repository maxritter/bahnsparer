import { useState } from 'react'
import { WEEKDAYS_SHORT } from '../lib/labels.js'
import { MAX_REPEAT_WEEKS, type Watch, type WatchConfig } from '../lib/types.js'

const clampWeeks = (weeks: number): number => Math.max(1, Math.min(MAX_REPEAT_WEEKS, Math.round(weeks)))

/**
 * A watch's weekday rule (P5): the seven weekday chips, how far ahead it
 * reaches and how many travel days that makes.
 */
export const WeekdayBlock = ({ watch, id, weeks, total, title, onPatch, onEmptied }: {
	watch: Watch
	id: string
	weeks: number
	total: number
	title: string
	onPatch: (id: string, part: Partial<WatchConfig>) => void
	/** The last weekday was removed; the controls must stay on the card. */
	onEmptied: () => void
}) => {
	const [weeksDraft, setWeeksDraft] = useState<string | null>(null)
	const repeat = watch.repeat
	const weekdays = repeat?.weekdays ?? []

	/**
	 * Adds or removes one weekday; the last one removed drops the rule. The
	 * controls stay on the card while that happens, so the chip just tapped
	 * does not vanish under the finger.
	 */
	const toggleWeekday = (day: number): void => {
		const next = weekdays.includes(day)
			? weekdays.filter(item => item !== day)
			: [...weekdays, day].sort((a, b) => a - b)
		if (next.length === 0) {
			onEmptied()
			onPatch(watch.id, { repeat: undefined })
			return
		}
		onPatch(watch.id, { repeat: { weekdays: next, weeks } })
	}

	const changeWeeks = (next: string): void => {
		setWeeksDraft(next)
		const parsed = Number(next)
		if (next === '' || !repeat || !Number.isFinite(parsed)) {
			return
		}
		onPatch(watch.id, { repeat: { weekdays: repeat.weekdays, weeks: clampWeeks(parsed) } })
	}

	return (
		<div className="watch-repeat" id={id}>
			<span className="caption is-strong">Wochentage</span>
			<fieldset className="watch-weekdays" aria-label="Wochentage">
				{WEEKDAYS_SHORT.map((name, day) => (
					<button
						key={name}
						type="button"
						className="chip-button"
						aria-pressed={weekdays.includes(day)}
						onClick={() => toggleWeekday(day)}
					>
						{name}
					</button>
				))}
			</fieldset>
			<span className="caption">
				{weekdays.length > 0
					? <>{weeks} Wochen im Voraus {'\u00b7'} {total} {total === 1 ? 'Termin' : 'Termine'} {'\u00b7'} verl&auml;ngert sich automatisch</>
					: <>Aus {'\u2013'} es gelten die Reisetage oben.</>}
			</span>
			<label className="watch-weeks">
				Wochen im Voraus<input
					type="number" inputMode="numeric" min="1" max={MAX_REPEAT_WEEKS} step="1"
					value={weeksDraft ?? String(weeks)}
					disabled={!repeat}
					aria-label={`Wochen im Voraus f\u00fcr ${title}`}
					onChange={event => changeWeeks(event.target.value)}
					onBlur={() => setWeeksDraft(null)}
				/>
			</label>
			{/* Only at the cap, or while someone types past it: below it the
			    sentence answers a question nobody asked. */}
			{(weeks >= MAX_REPEAT_WEEKS || Number(weeksDraft ?? 0) > MAX_REPEAT_WEEKS) && (
				<span className="caption">Weiter als {MAX_REPEAT_WEEKS} Wochen im Voraus liegen noch keine Preise vor.</span>
			)}
		</div>
	)
}
