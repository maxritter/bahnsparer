import { useState } from 'react'
import { DateRangeCalendar } from './DateRangeCalendar.js'
import { CloseIcon, PlusIcon } from './Icons.js'
import { shortDate } from '../lib/labels.js'
import { windowFloor, type SearchWindow } from '../lib/calendar.js'

/**
 * When the traveller wants to go, and - when it is a round trip - when they want
 * to come back.
 *
 * One segmented date choice, then one compact control per direction. The
 * return is added where it belongs (2026-09 design, 8b): a dashed "+ Rueckfahrt"
 * beside the Hinfahrt card becomes the second card, with its own "x" in the
 * corner, so both cards keep one height (Pixel review, 2026-09-08). A
 * fixed day and range both open the same app-owned calendar. The fixed-day
 * variant closes after one tap; a range closes after its second.
 */

export interface SearchWhenProps {
	outbound: SearchWindow
	inbound: SearchWindow
	returnTrip: boolean
	/** First day this app offers for a fare scan: today in Europe/Berlin. */
	earliestDay: string
	/** Last day DB is currently selling, or null before the first search. */
	latestDay: string | null
	onOutbound: (next: SearchWindow) => void
	onInbound: (next: SearchWindow) => void
	onReturnTrip: (on: boolean) => void
	onMode: (kind: SearchWindow['kind']) => void
}

/** "11.-17. Sep." or "Di, 15. Sep." - the card's one-line answer. */
export const windowLabel = (window: SearchWindow): string => {
	if (window.kind === 'day') {
		return shortDate(window.day)
	}
	const from = new Date(`${window.from}T12:00:00Z`)
	const to = new Date(`${window.to}T12:00:00Z`)
	const toLabel = shortDate(window.to).replace(/^\w+, /, '')
	if (from.getUTCMonth() === to.getUTCMonth() && from.getUTCFullYear() === to.getUTCFullYear()) {
		return `${from.getUTCDate()}.\u2013${toLabel}`
	}
	return `${shortDate(window.from).replace(/^\w+, /, '')}\u2013${toLabel}`
}

const FixedDayCard = ({ legend, inputLabel, day, onOpen }: {
	legend: string
	/** The control's own name: "Reisetag" alone, or with its direction. */
	inputLabel: string
	day: string
	onOpen: () => void
}) => (
	<button
		type="button"
		className="when-card when-day-card"
		aria-label={`${inputLabel} ausw\u00e4hlen: ${windowLabel({ kind: 'day', day })}`}
		aria-haspopup="dialog"
		onClick={onOpen}
	>
		<span className="caption">{legend}</span>
		<strong className="num">{windowLabel({ kind: 'day', day })}</strong>
	</button>
)

const RangeCard = ({ legend, window, onOpen }: {
	legend: string
	window: Extract<SearchWindow, { kind: 'range' }>
	onOpen: () => void
}) => (
	<button
		type="button"
		className="when-card"
		aria-label={`${legend} ausw\u00e4hlen: ${windowLabel(window)}`}
		aria-haspopup="dialog"
		onClick={onOpen}
	>
		<span className="caption">{legend}</span>
		<strong className="num">{windowLabel(window)}</strong>
	</button>
)

/** One direction's card: a fixed day or a range, depending on the window. */
const LegCard = ({ legend, dayInputLabel, window, onOpen }: {
	legend: string
	dayInputLabel: string
	window: SearchWindow
	onOpen: () => void
}) => {
	if (window.kind === 'day') {
		return <FixedDayCard legend={legend} inputLabel={dayInputLabel} day={window.day} onOpen={onOpen} />
	}
	return <RangeCard legend={legend} window={window} onOpen={onOpen} />
}

type CalendarLeg = {
	title: string
	window: SearchWindow
	min: string
	onChange: (next: SearchWindow) => void
}

const outboundLeg = (props: SearchWhenProps): CalendarLeg => ({
	title: 'Hinfahrt ausw\u00e4hlen',
	window: props.outbound,
	min: props.earliestDay,
	onChange: props.onOutbound,
})

const inboundLeg = (props: SearchWhenProps, floor: string): CalendarLeg => ({
	title: 'R\u00fcckfahrt ausw\u00e4hlen',
	window: props.inbound,
	min: floor,
	onChange: props.onInbound,
})

/** The open calendar's props for one leg: a range picker or a single day. */
const calendarProps = ({ title, window, min, onChange }: CalendarLeg) => {
	if (window.kind === 'range') {
		return {
			selection: 'range' as const,
			title,
			from: window.from,
			to: window.to,
			min,
			onChange: (from: string, to: string) => onChange({ kind: 'range', from, to }),
		}
	}
	return {
		selection: 'day' as const,
		title,
		day: window.day,
		min,
		onChange: (day: string) => onChange({ kind: 'day', day }),
	}
}

export const SearchWhen = (props: SearchWhenProps) => {
	const fixed = props.outbound.kind === 'day'
	const floor = windowFloor(props.outbound)
	/*
	 * A ceiling below the floor would disable every day of both controls at
	 * once (user report, 2026-09-08). The scan guards its horizon; this is
	 * the last line of defence for whatever reaches the form.
	 */
	const latestDay = props.latestDay !== null && props.latestDay > props.earliestDay ? props.latestDay : null
	const [calendarLeg, setCalendarLeg] = useState<'outbound' | 'inbound' | null>(null)
	const openLeg = calendarLeg === 'outbound' ? outboundLeg(props) : inboundLeg(props, floor)
	const activeCalendar = calendarLeg === null ? null : calendarProps(openLeg)

	return (
		<div className={`when ${fixed ? 'is-fixed' : 'is-range'}`}>
			{/*
			  * This is the audience split: some travellers know their exact day,
			  * others can compare a range. The wippe needs no visible caption -
			  * its two answers name the question (2026-09 design, 8b).
			  */}
			<fieldset className="segmented when-mode" aria-label="Reisedatum">
				<button type="button" aria-pressed={fixed} onClick={() => props.onMode('day')}>
					Fester Tag
				</button>
				<button type="button" aria-pressed={!fixed} onClick={() => props.onMode('range')}>
					Zeitraum
				</button>
			</fieldset>

			{/* Orte, Art, Daten: the return is added beside the Hinfahrt card and
			    removed on its own card, never through a separate checkbox. */}
			<div className="when-legs">
				<LegCard
					legend="Hinfahrt"
					dayInputLabel={props.returnTrip ? 'Reisetag Hinfahrt' : 'Reisetag'}
					window={props.outbound}
					onOpen={() => setCalendarLeg('outbound')}
				/>

				{props.returnTrip
					? (
						<div className="when-leg">
							<LegCard
								legend={'R\u00fcckfahrt'}
								dayInputLabel={'Reisetag R\u00fcckfahrt'}
								window={props.inbound}
								onOpen={() => setCalendarLeg('inbound')}
							/>
							<button
								type="button"
								className="icon-button when-remove"
								aria-label={'R\u00fcckfahrt entfernen'}
								onClick={() => props.onReturnTrip(false)}
							>
								<CloseIcon />
							</button>
						</div>
					)
					: (
						<button
							type="button"
							className="chip-button when-add"
							aria-label={'R\u00fcckfahrt hinzuf\u00fcgen'}
							onClick={() => props.onReturnTrip(true)}
						>
							<PlusIcon /> R&uuml;ckfahrt
						</button>
					)}
			</div>

			{activeCalendar && (
				<DateRangeCalendar
					open
					{...activeCalendar}
					max={latestDay}
					today={props.earliestDay}
					onClose={() => setCalendarLeg(null)}
				/>
			)}
		</div>
	)
}
