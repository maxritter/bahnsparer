import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronIcon, CloseIcon } from './Icons.js'
import { MAX_RANGE_DAYS, addDays, daysBetween, todayInBerlin, weekdayIndex } from '../lib/calendar.js'

const MONTH_FORMATTER = new Intl.DateTimeFormat('de-DE', {
	month: 'long',
	year: 'numeric',
	timeZone: 'UTC',
})
const DAY_FORMATTER = new Intl.DateTimeFormat('de-DE', {
	weekday: 'long',
	day: 'numeric',
	month: 'long',
	year: 'numeric',
	timeZone: 'UTC',
})
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'] as const

const monthStart = (isoDay: string): string => `${isoDay.slice(0, 7)}-01`

const addMonths = (month: string, count: number): string => {
	const date = new Date(`${month}T12:00:00Z`)
	date.setUTCMonth(date.getUTCMonth() + count)
	return monthStart(date.toISOString().slice(0, 10))
}

const monthDays = (month: string): Array<string | null> => {
	const last = addDays(addMonths(month, 1), -1)
	const count = Number(last.slice(8, 10))
	const leading = weekdayIndex(month)
	return Array.from({ length: 42 }, (_, index) => {
		const day = index - leading
		return day >= 0 && day < count ? addDays(month, day) : null
	})
}

const rangeCeiling = (from: string, latestDay: string | null): string => {
	const capped = addDays(from, MAX_RANGE_DAYS - 1)
	return latestDay !== null && latestDay < capped ? latestDay : capped
}

const dateLabel = (isoDay: string): string => DAY_FORMATTER.format(new Date(`${isoDay}T12:00:00Z`))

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

/** One shared calendar: one tap for a named day, two taps for a range. */
export const DateRangeCalendar = (props: DateRangeCalendarProps) => {
	const { open, title, min, max, today = todayInBerlin(), onClose } = props
	const anchor = props.selection === 'day' ? props.day : props.from
	const dialogRef = useRef<HTMLDialogElement>(null)
	const titleId = useId()
	const hintId = useId()
	const todayHintId = useId()
	const todayUnavailable = today < min
		? 'Heute liegt vor dem fr\u00fchesten Reisetag.'
		: max !== null && today > max ? 'Heute liegt nach dem letzten buchbaren Reisetag.' : null
	const [month, setMonth] = useState(monthStart(anchor))
	const [draftFrom, setDraftFrom] = useState<string | null>(null)
	const days = useMemo(() => monthDays(month), [month])
	const selectableEnd = props.selection === 'range' && draftFrom ? rangeCeiling(draftFrom, max) : null
	const visibleFrom = props.selection === 'day' ? props.day : draftFrom ?? props.from
	const visibleTo = props.selection === 'day' ? props.day : draftFrom ?? props.to
	const navigationMax = selectableEnd ?? max
	const canGoBack = month > monthStart(min)
	const canGoForward = navigationMax === null || month < monthStart(navigationMax)
	const span = props.selection === 'range' ? daysBetween(props.from, props.to) + 1 : 1

	useEffect(() => {
		const dialog = dialogRef.current
		if (!dialog) return
		if (open) {
			setMonth(monthStart(anchor))
			setDraftFrom(null)
			if (!dialog.open) {
				if (typeof dialog.showModal === 'function') dialog.showModal()
				else dialog.setAttribute('open', '')
			}
		} else if (dialog.open) {
			if (typeof dialog.close === 'function') dialog.close()
			else dialog.removeAttribute('open')
		}
	}, [anchor, open])

	const close = (): void => {
		setDraftFrom(null)
		onClose()
	}

	const choose = (day: string): void => {
		if (props.selection === 'day') {
			props.onChange(day)
			close()
			return
		}
		if (draftFrom === null) {
			setDraftFrom(day)
			return
		}
		if (day < draftFrom || (selectableEnd !== null && day > selectableEnd)) return
		props.onChange(draftFrom, day)
		close()
	}

	const monthLabel = MONTH_FORMATTER.format(new Date(`${month}T12:00:00Z`))
	const hint = props.selection === 'day'
		? 'Reisetag w\u00e4hlen'
		: draftFrom === null
			? 'Starttag w\u00e4hlen'
			: `Endtag w\u00e4hlen \u2013 bis ${dateLabel(selectableEnd ?? draftFrom)}`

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
			onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); close() } }}
			onClick={event => {
				if (event.target === event.currentTarget) close()
			}}
		>
			{open && (
				<div className="range-calendar-shell" data-layout-boundary="">
					<header className="range-calendar-head">
						<div>
							<h2 id={titleId}>{title}</h2>
							<p id={hintId} aria-live="polite">{hint}</p>
						</div>
						<button type="button" className="icon-button" aria-label="Schlie&szlig;en" onClick={close}>
							<CloseIcon />
						</button>
					</header>

					<div className="range-calendar-month">
						<button
							type="button"
							className="icon-button range-calendar-nav is-previous"
							aria-label="Vorheriger Monat"
							disabled={!canGoBack}
							onClick={() => setMonth(addMonths(month, -1))}
						>
							<ChevronIcon />
						</button>
						<strong>{monthLabel}</strong>
						<button
							type="button"
							className="icon-button range-calendar-nav is-next"
							aria-label="N&auml;chster Monat"
							disabled={!canGoForward}
							onClick={() => setMonth(addMonths(month, 1))}
						>
							<ChevronIcon />
						</button>
					</div>

					<div className="range-calendar-grid" role="grid" aria-label={monthLabel}>
						{WEEKDAYS.map(weekday => (
							<span key={weekday} className="range-calendar-weekday" role="columnheader">{weekday}</span>
						))}
						{days.map((day, index) => {
							if (day === null) return <span key={`empty-${index}`} role="gridcell" aria-hidden="true" />
							const outsideBounds = day < min || (max !== null && day > max)
							const outsideDraft = draftFrom !== null && (day < draftFrom || (selectableEnd !== null && day > selectableEnd))
							const disabled = outsideBounds || outsideDraft
							const isStart = day === visibleFrom
							const isEnd = day === visibleTo
							const isInRange = day >= visibleFrom && day <= visibleTo
							const className = [
								'range-calendar-day',
								isInRange ? 'is-in-range' : '',
								isStart ? 'is-start' : '',
								isEnd ? 'is-end' : '',
							].filter(Boolean).join(' ')
							return (
								<span key={day} role="gridcell" aria-selected={isInRange}>
									<button
										type="button"
										className={className}
										data-day={day}
										aria-label={dateLabel(day)}
										aria-current={day === today ? 'date' : undefined}
										disabled={disabled}
										autoFocus={day === anchor}
										onClick={() => choose(day)}
									>
										{Number(day.slice(8, 10))}
									</button>
								</span>
							)
						})}
					</div>

					<div className="range-calendar-foot">
						<button
							type="button"
							disabled={todayUnavailable !== null}
							aria-describedby={todayUnavailable ? todayHintId : undefined}
							onClick={() => setMonth(monthStart(today))}
						>
							Heute
						</button>
						{props.selection === 'range' && draftFrom === null && (
							<p className="caption range-calendar-meta">
								{span} {span === 1 ? 'Tag' : 'Tage'} im Vergleich
								{span >= MAX_RANGE_DAYS && <> &ndash; das Maximum pro Suche</>}
							</p>
						)}
					</div>
					{todayUnavailable && <p id={todayHintId} className="caption">{todayUnavailable}</p>}
				</div>
			)}
		</dialog>
	)
}
