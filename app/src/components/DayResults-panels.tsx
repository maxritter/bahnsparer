import { useEffect, useState, type RefObject } from 'react'
import { FareGrid } from './FareGrid.js'
import { FareDayList } from './FareDayList.js'
import { Sheet } from './Sheet.js'
import { ChevronIcon } from './Icons.js'
import { windowLabel } from './SearchWhen.js'
import { addDays, ALL_WEEKDAYS, daysBetween, daysInRange, weekdayIndex } from '../lib/calendar.js'
import type { ComparisonExtension, ComparisonRange } from '../lib/day-view.js'
import { WEEKDAYS_LONG, WEEKDAYS_SHORT } from '../lib/labels.js'
import type { DayViewPreference } from '../lib/settings.js'
import type { CalendarCell } from '../lib/types.js'
import type { OperatorTrip } from '../lib/operators.js'

type Extension = ComparisonExtension

/** The switch label: view name, plus the chosen weekdays when not all are shown. */
export const viewLabel = (view: DayViewPreference, weekdays: readonly number[]): string => {
	const name = view === 'calendar' ? 'Kalender' : 'Liste'
	if (weekdays.length === 7) {
		return name
	}
	const shortDays = ALL_WEEKDAYS.filter(value => weekdays.includes(value)).map(value => WEEKDAYS_SHORT[value]).join('/')
	return `${name} \u00b7 ${shortDays}`
}

/** Cells with an operator fare that beats a partial, missing or higher DB price. */
export const effectiveCells = (cells: CalendarCell[], operatorFares: Record<string, OperatorTrip>): CalendarCell[] => cells.map(cell => {
	const provider = operatorFares[cell.isoDay]
	if (!provider || cell.past || cell.skipped) {
		return cell
	}
	if (cell.partial || typeof cell.price !== 'number' || provider.price < cell.price) {
		return { ...cell, price: provider.price, partial: false }
	}
	return cell
})

const toggleWeekday = (current: readonly number[], value: number): readonly number[] =>
	current.includes(value) ? current.filter(day => day !== value) : [...current, value]

const isWeekendOnly = (weekdays: readonly number[]): boolean =>
	weekdays.length === 2 && weekdays.includes(5) && weekdays.includes(6)

const extensionChoiceLabel = (choice: Extension, rangeUntil: string): string => {
	if (choice.kind === 'month') {
		return 'Bis Monatsende'
	}
	const days = daysBetween(rangeUntil, choice.until)
	return days === 14 ? 'N\u00e4chste 14 Tage' : `Weitere ${days} Tage`
}

/** Pixels per `--text-base` unit, resolving rem against the root font size. */
const textBasePixels = (card: HTMLElement): number => {
	const size = getComputedStyle(card).getPropertyValue('--text-base').trim()
	const scale = size.endsWith('rem')
		? Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
		: 1
	return Number.parseFloat(size) * scale
}

/** True when the card is narrower than 12 text units, so the calendar becomes a list. */
export const useStackCalendar = (cardRef: RefObject<HTMLDivElement | null>): boolean => {
	const [stackCalendar, setStackCalendar] = useState(false)
	useEffect(() => {
		const card = cardRef.current
		if (!card || typeof ResizeObserver === 'undefined') {
			return
		}
		const measure = (): void => {
			setStackCalendar(card.clientWidth / textBasePixels(card) < 12)
		}
		const observer = new ResizeObserver(measure)
		observer.observe(card)
		measure()
		return () => observer.disconnect()
	}, [cardRef])
	return stackCalendar
}

type DayListProps = {
	cells: CalendarCell[]
	day?: string
	minDay?: string
	hidePrices: boolean
	operatorFares: Record<string, OperatorTrip>
	operatorNames: Record<string, string>
	onPickDay: (day: string) => void
}

export const DayList = ({ cells, day, minDay, hidePrices, operatorFares, operatorNames, onPickDay }: DayListProps) => (
	<FareDayList cells={cells} selectedDay={day} minDay={minDay} hidePrices={hidePrices}
		operatorFares={operatorFares} operatorNames={operatorNames} onOpenDay={cell => onPickDay(cell.isoDay)} />
)

export const DayCalendar = ({ range, page, stackCalendar, onPage, ...list }: DayListProps & {
	range: ComparisonRange
	page: { from: string, until: string }
	stackCalendar: boolean
	onPage: (anchor: string) => void
}) => {
	const { cells, day, minDay, hidePrices, operatorFares, operatorNames, onPickDay } = list
	return (
		<>
			{daysBetween(range.from, range.until) >= 14 && <div className="day-page-controls">
				<button type="button" className="icon-button is-previous" aria-label="Vorherige 14 Tage" disabled={page.from === range.from} onClick={() => onPage(addDays(page.from, -14))}><ChevronIcon /></button>
				<span className="caption">{windowLabel({ kind: 'range', from: page.from, to: page.until })}</span>
				<button type="button" className="icon-button" aria-label="N&auml;chste 14 Tage" disabled={page.until === range.until} onClick={() => onPage(addDays(page.from, 14))}><ChevronIcon /></button>
			</div>}
			{stackCalendar
				? <DayList {...list} />
				: <FareGrid cells={cells} selectedDay={day} minDay={minDay} visibleFrom={page.from} visibleUntil={page.until}
					caption={hidePrices ? <>Tippe einen Tag. Die App pr&uuml;ft die Verbindungen f&uuml;r dein Deutschlandticket.</> : null}
					action={hidePrices ? ', D-Ticket-Verbindungen pr\u00fcfen' : ', ausw\u00e4hlen'}
					hidePrices={hidePrices} operatorFares={operatorFares} operatorNames={operatorNames}
					onOpenDay={cell => onPickDay(cell.isoDay)} />}
		</>
	)
}

export const DayViewSheet = ({ open, range, view, weekdays, busy, onApply, onClose }: {
	open: boolean
	range: ComparisonRange
	view: DayViewPreference
	weekdays: readonly number[]
	busy: boolean
	onApply: (view: DayViewPreference, weekdays: readonly number[]) => void
	onClose: () => void
}) => {
	const [draftView, setDraftView] = useState(view)
	const [draftWeekdays, setDraftWeekdays] = useState<readonly number[]>(weekdays)
	const [wasOpen, setWasOpen] = useState(open)
	// Every opening starts from the applied view and weekdays.
	if (open !== wasOpen) {
		setWasOpen(open)
		if (open) {
			setDraftView(view)
			setDraftWeekdays(weekdays)
		}
	}
	const selectedDays = daysInRange(range.from, range.until).filter(day => draftWeekdays.includes(weekdayIndex(day))).length
	return (
		<Sheet open={open} title="Ansicht" onClose={onClose} footer={
			<button type="button" className="book is-primary is-block" disabled={draftWeekdays.length === 0 || busy} onClick={() => onApply(draftView, draftWeekdays)}>&Uuml;bernehmen</button>
		}>
			<div className="day-view-options">
				<fieldset className="segmented is-wrap preference-options" aria-label="Darstellung">
					<button type="button" aria-pressed={draftView === 'calendar'} onClick={() => setDraftView('calendar')}>Kalender</button>
					<button type="button" aria-pressed={draftView === 'list'} onClick={() => setDraftView('list')}>Liste</button>
				</fieldset>
				<div className="day-weekday-options"><h3>Reisetage</h3><div className="day-weekday-presets">
					<button type="button" className="chip-button" aria-pressed={draftWeekdays.length === 7} onClick={() => setDraftWeekdays(ALL_WEEKDAYS)}>Alle Tage</button>
					<button type="button" className="chip-button" aria-pressed={isWeekendOnly(draftWeekdays)} onClick={() => setDraftWeekdays([5, 6])}>Sa &amp; So</button>
				</div><fieldset className="day-weekdays" aria-label="Wochentage">
					{ALL_WEEKDAYS.map(value => <button key={value} type="button" className="chip-button" aria-label={WEEKDAYS_LONG[value]}
						aria-pressed={draftWeekdays.includes(value)} onClick={() => setDraftWeekdays(current => toggleWeekday(current, value))}>{WEEKDAYS_SHORT[value]}</button>)}
				</fieldset></div>
				<p className="caption">{selectedDays} von {daysBetween(range.from, range.until) + 1} Reisetagen ausgew&auml;hlt</p>
			</div>
		</Sheet>
	)
}

const ExtensionChoice = ({ choice, rangeUntil, checked, onChoose }: {
	choice: Extension
	rangeUntil: string
	checked: boolean
	onChoose: () => void
}) => (
	<label className="day-extension-choice">
		<input type="radio" name="day-extension" checked={checked} onChange={onChoose} />
		<span><strong>{extensionChoiceLabel(choice, rangeUntil)}</strong>
			<span className="caption">{windowLabel({ kind: 'range', from: addDays(rangeUntil, 1), to: choice.until })}</span></span>
	</label>
)

export const DayExtensionSheet = ({ open, rangeLabel, rangeUntil, extensions, extension, extensionDays, busy, onChoose, onLoad, onClose }: {
	open: boolean
	rangeLabel: string
	rangeUntil: string
	extensions: Extension[]
	extension: Extension | undefined
	extensionDays: number
	busy: boolean
	onChoose: (until: string) => void
	onLoad: (until: string) => void
	onClose: () => void
}) => (
	<Sheet open={open} title="Mehr Tage vergleichen" onClose={onClose} footer={
		<button type="button" className="book is-primary is-block" disabled={!extension || busy} onClick={() => {
			if (extension) {
				onLoad(extension.until)
			}
		}}>{extensionDays} Reisetage laden</button>
	}>
		<div className="day-extension-options"><p className="caption">Bisher geladen: {rangeLabel}</p>
			{extensions.map(choice => (
				<ExtensionChoice key={choice.kind} choice={choice} rangeUntil={rangeUntil}
					checked={extension?.until === choice.until} onChoose={() => onChoose(choice.until)} />
			))}
			<p className="caption">{extensionDays} zus&auml;tzliche Reisetage mit deiner Auswahl.</p>
		</div>
	</Sheet>
)
