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
	if (window.kind === 'day') return shortDate(window.day)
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
	const activeCalendar = calendarLeg === 'outbound'
		? props.outbound.kind === 'range' ? {
			selection: 'range' as const,
			title: 'Hinfahrt ausw\u00e4hlen',
			from: props.outbound.from,
			to: props.outbound.to,
			min: props.earliestDay,
			onChange: (from: string, to: string) => props.onOutbound({ kind: 'range', from, to }),
		} : {
			selection: 'day' as const,
			title: 'Hinfahrt ausw\u00e4hlen',
			day: props.outbound.day,
			min: props.earliestDay,
			onChange: (day: string) => props.onOutbound({ kind: 'day', day }),
		}
		: calendarLeg === 'inbound'
			? props.inbound.kind === 'range' ? {
				selection: 'range' as const,
				title: 'R\u00fcckfahrt ausw\u00e4hlen',
				from: props.inbound.from,
				to: props.inbound.to,
				min: floor,
				onChange: (from: string, to: string) => props.onInbound({ kind: 'range', from, to }),
			} : {
				selection: 'day' as const,
				title: 'R\u00fcckfahrt ausw\u00e4hlen',
				day: props.inbound.day,
				min: floor,
				onChange: (day: string) => props.onInbound({ kind: 'day', day }),
			}
			: null

	return (
		<div className={`when ${fixed ? 'is-fixed' : 'is-range'}`}>
			{/*
			  * This is the audience split: some travellers know their exact day,
			  * others can compare a range. The wippe needs no visible caption -
			  * its two answers name the question (2026-09 design, 8b).
			  */}
			<div className="segmented when-mode" role="group" aria-label="Reisedatum">
				<button type="button" aria-pressed={fixed} onClick={() => props.onMode('day')}>
					Fester Tag
				</button>
				<button type="button" aria-pressed={!fixed} onClick={() => props.onMode('range')}>
					Zeitraum
				</button>
			</div>

			{/* Orte, Art, Daten: the return is added beside the Hinfahrt card and
			    removed on its own card, never through a separate checkbox. */}
			<div className="when-legs">
				{props.outbound.kind === 'day'
					? (
						<FixedDayCard
							legend="Hinfahrt"
							inputLabel={props.returnTrip ? 'Reisetag Hinfahrt' : 'Reisetag'}
							day={props.outbound.day}
							onOpen={() => setCalendarLeg('outbound')}
						/>
					)
					: (
						<RangeCard
							legend="Hinfahrt"
							window={props.outbound}
							onOpen={() => setCalendarLeg('outbound')}
						/>
					)}

				{props.returnTrip
					? (
						<div className="when-leg">
							{props.inbound.kind === 'day'
								? (
									<FixedDayCard
										legend={'R\u00fcckfahrt'}
										inputLabel={'Reisetag R\u00fcckfahrt'}
										day={props.inbound.day}
										onOpen={() => setCalendarLeg('inbound')}
									/>
								)
								: (
									<RangeCard
										legend={'R\u00fcckfahrt'}
										window={props.inbound}
										onOpen={() => setCalendarLeg('inbound')}
									/>
								)}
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
