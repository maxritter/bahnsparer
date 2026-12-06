import { useEffect, useId, useMemo, useState } from 'react'
import { useModalDialog } from './ConfirmationDialogModal.js'
import {
	addMonths, dateLabel, dayClassName, isDayDisabled, isOutsideDraft, monthDays, monthStart, rangeCeiling, selectionHint, type MonthSlot,
	todayUnavailableReason,
} from './DateRangeCalendar-days.js'
import { ChevronIcon, CloseIcon } from './Icons.js'
import { MAX_RANGE_DAYS, daysBetween, todayInBerlin } from '../lib/calendar.js'

const MONTH_FORMATTER = new Intl.DateTimeFormat('de-DE', {
	month: 'long',
	year: 'numeric',
	timeZone: 'UTC',
})
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'] as const

interface DateCalendarBaseProps {
	open: boolean
	title: string
	min: string
	max: string | null
	today?: string
	onClose: () => void
}

export type DateRangeCalendarProps = DateCalendarBaseProps & ({
	selection: 'day'
	day: string
	onChange: (day: string) => void
} | {
	selection: 'range'
	from: string
	to: string
	onChange: (from: string, to: string) => void
})

const CalendarDay = ({ day, today, anchor, visibleFrom, visibleTo, disabled, onChoose }: {
	day: string
	today: string
	anchor: string
	visibleFrom: string
	visibleTo: string
	disabled: boolean
	onChoose: (day: string) => void
}) => {
	const isInRange = day >= visibleFrom && day <= visibleTo
	return (
		<span role="gridcell" aria-selected={isInRange}>
			<button
				type="button"
				className={dayClassName(isInRange, day === visibleFrom, day === visibleTo)}
				data-day={day}
				aria-label={dateLabel(day)}
				aria-current={day === today ? 'date' : undefined}
				disabled={disabled}
				autoFocus={day === anchor}
				onClick={() => onChoose(day)}
			>
				{Number(day.slice(8, 10))}
			</button>
		</span>
	)
}

const RangeSpan = ({ span }: { span: number }) => (
	<p className="caption range-calendar-meta">
		{span} {span === 1 ? 'Tag' : 'Tage'} im Vergleich
		{span >= MAX_RANGE_DAYS && <> &ndash; das Maximum pro Suche</>}
	</p>
)

const MonthNavigation = ({ month, monthLabel, min, navigationMax, onMonth }: {
	month: string
	monthLabel: string
	min: string
	navigationMax: string | null
	onMonth: (month: string) => void
}) => {
	const canGoBack = month > monthStart(min)
	const canGoForward = navigationMax === null || month < monthStart(navigationMax)
	return (
		<div className="range-calendar-month">
			<button
				type="button"
				className="icon-button range-calendar-nav is-previous"
				aria-label="Vorheriger Monat"
				disabled={!canGoBack}
				onClick={() => onMonth(addMonths(month, -1))}
			>
				<ChevronIcon />
			</button>
			<strong>{monthLabel}</strong>
			<button
				type="button"
				className="icon-button range-calendar-nav is-next"
				aria-label="N&auml;chster Monat"
				disabled={!canGoForward}
				onClick={() => onMonth(addMonths(month, 1))}
			>
				<ChevronIcon />
			</button>
		</div>
	)
}

const CalendarHeader = ({ titleId, title, hintId, hint, onClose }: {
	titleId: string
	title: string
	hintId: string
	hint: string
	onClose: () => void
}) => (
	<header className="range-calendar-head">
		<div>
			<h2 id={titleId}>{title}</h2>
			<p id={hintId} aria-live="polite">{hint}</p>
		</div>
		<button type="button" className="icon-button" aria-label="Schlie&szlig;en" onClick={onClose}>
			<CloseIcon />
		</button>
	</header>
)

/** The Heute action, the range length while no new range is started, and why Heute is unavailable. */
const CalendarFoot = ({ todayUnavailable, todayHintId, span, onToday }: {
	todayUnavailable: string | null
	todayHintId: string
	span: number | null
	onToday: () => void
}) => (
	<>
		<div className="range-calendar-foot">
			<button
				type="button"
				disabled={todayUnavailable !== null}
				aria-describedby={todayUnavailable ? todayHintId : undefined}
				onClick={onToday}
			>
				Heute
			</button>
			{span !== null && <RangeSpan span={span} />}
		</div>
		{todayUnavailable && <p id={todayHintId} className="caption">{todayUnavailable}</p>}
	</>
)

type DayBounds = { min: string, max: string | null, draftFrom: string | null, selectableEnd: string | null }

const CalendarGrid = ({ monthLabel, days, today, anchor, visible, bounds, onChoose }: {
	monthLabel: string
	days: MonthSlot[]
	today: string
	anchor: string
	visible: { from: string, to: string }
	bounds: DayBounds
	onChoose: (day: string) => void
}) => (
	<div className="range-calendar-grid" role="grid" aria-label={monthLabel}>
		{WEEKDAYS.map(weekday => (
			<span key={weekday} className="range-calendar-weekday" role="columnheader">{weekday}</span>
		))}
		{days.map(slot => (slot.day === null
			? <span key={slot.key} role="gridcell" aria-hidden="true" />
			: <CalendarDay key={slot.key} day={slot.day} today={today} anchor={anchor}
				visibleFrom={visible.from} visibleTo={visible.to}
				disabled={isDayDisabled(slot.day, bounds)} onChoose={onChoose} />
		))}
	</div>
)

type RangeChoice = { kind: 'start' } | { kind: 'ignore' } | { kind: 'complete', from: string }

/** The first tap starts a range; a second tap inside the reachable days completes it. */
const rangeChoice = (day: string, draftFrom: string | null, selectableEnd: string | null): RangeChoice => {
	if (draftFrom === null) {
		return { kind: 'start' }
	}
	if (isOutsideDraft(day, draftFrom, selectableEnd)) {
		return { kind: 'ignore' }
	}
	return { kind: 'complete', from: draftFrom }
}

const anchorDay = (props: DateRangeCalendarProps): string => (props.selection === 'day' ? props.day : props.from)

const rangeSpan = (props: DateRangeCalendarProps): number | null =>
	(props.selection === 'range' ? daysBetween(props.from, props.to) + 1 : null)

/** The confirmed range, or the started one while the end day is still open. */
const visibleSelection = (props: DateRangeCalendarProps, draftFrom: string | null): { from: string, to: string } => {
	if (props.selection === 'day') {
		return { from: props.day, to: props.day }
	}
	return { from: draftFrom ?? props.from, to: draftFrom ?? props.to }
}

/** One shared calendar: one tap for a named day, two taps for a range. */
export const DateRangeCalendar = (props: DateRangeCalendarProps) => {
	const { open, title, min, max, today = todayInBerlin(), onClose } = props
	const anchor = anchorDay(props)
	const titleId = useId()
	const hintId = useId()
	const todayHintId = useId()
	const todayUnavailable = todayUnavailableReason(today, min, max)
	const [month, setMonth] = useState(monthStart(anchor))
	const [draftFrom, setDraftFrom] = useState<string | null>(null)
	const days = useMemo(() => monthDays(month), [month])
	const selectableEnd = props.selection === 'range' && draftFrom ? rangeCeiling(draftFrom, max) : null
	const visible = visibleSelection(props, draftFrom)
	const span = rangeSpan(props)

	const close = (): void => {
		setDraftFrom(null)
		onClose()
	}
	const { dialogRef, dismissProps } = useModalDialog(open, close)

	useEffect(() => {
		if (open) {
			setMonth(monthStart(anchor))
			setDraftFrom(null)
		}
	}, [anchor, open])

	const choose = (day: string): void => {
		if (props.selection === 'day') {
			props.onChange(day)
			close()
			return
		}
		const outcome = rangeChoice(day, draftFrom, selectableEnd)
		if (outcome.kind === 'start') {
			setDraftFrom(day)
		} else if (outcome.kind === 'complete') {
			props.onChange(outcome.from, day)
			close()
		}
	}

	const monthLabel = MONTH_FORMATTER.format(new Date(`${month}T12:00:00Z`))
	const hint = selectionHint(props.selection, draftFrom, selectableEnd)
	const bounds = { min, max, draftFrom, selectableEnd }

	return (
		<dialog
			ref={dialogRef}
			className="range-calendar"
			aria-labelledby={titleId}
			aria-describedby={hintId}
			onCancel={event => {
				event.preventDefault()
				close()
			}}
			{...dismissProps}
		>
			{open && (
				<div className="range-calendar-shell" data-layout-boundary="">
					<CalendarHeader titleId={titleId} title={title} hintId={hintId} hint={hint} onClose={close} />

					<MonthNavigation month={month} monthLabel={monthLabel} min={min} navigationMax={selectableEnd ?? max} onMonth={setMonth} />

					<CalendarGrid monthLabel={monthLabel} days={days} today={today} anchor={anchor}
						visible={visible} bounds={bounds} onChoose={choose} />

					<CalendarFoot todayUnavailable={todayUnavailable} todayHintId={todayHintId}
						span={draftFrom === null ? span : null} onToday={() => setMonth(monthStart(today))} />
				</div>
			)}
		</dialog>
	)
}
