import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { DayHead } from './DayHead.js'
import { FareGrid } from './FareGrid.js'
import { FareDayList } from './FareDayList.js'
import { StatsStrip } from './StatsStrip.js'
import { Sheet } from './Sheet.js'
import { ChevronIcon, GridIcon, ListIcon, PlusIcon } from './Icons.js'
import { windowLabel } from './SearchWhen.js'
import { addDays, ALL_WEEKDAYS, daysBetween, daysInRange, priceStats, todayInBerlin, weekdayIndex } from '../lib/calendar.js'
import { comparisonExtensions, comparisonPage, completeComparisonCells, missingComparisonDays, type ComparisonRange } from '../lib/day-view.js'
import { WEEKDAYS_LONG, WEEKDAYS_SHORT } from '../lib/labels.js'
import type { DayViewPreference } from '../lib/settings.js'
import type { CalendarCell, FareOptions } from '../lib/types.js'
import type { OperatorProvider, OperatorTrip } from '../lib/operators.js'
import type { ComparisonLoadStatus } from './useDayComparison.js'

export const DayResults = ({ origin, destination, direction, range, cells, day, minDay, options, alternative,
	operators, operatorFares = {}, view, onView, weekdays, onWeekdays, onPickDay, onLoad,
	horizon = null, busy = false, loadStatus, watchOffer,
}: {
	origin: string
	destination: string
	direction: string | null
	range: ComparisonRange
	cells: CalendarCell[]
	day?: string
	minDay?: string
	options: FareOptions
	alternative: string | null
	operators: OperatorProvider[]
	operatorFares?: Record<string, OperatorTrip>
	view: DayViewPreference
	onView: (view: DayViewPreference) => void
	weekdays: readonly number[]
	onWeekdays: (weekdays: readonly number[]) => void
	onPickDay: (day: string) => void
	onLoad?: (until: string, minDay?: string) => Promise<void>
	horizon?: string | null
	busy?: boolean
	loadStatus?: ComparisonLoadStatus
	watchOffer?: ReactNode
}) => {
	const [panel, setPanel] = useState<'view' | 'extend' | null>(null)
	const [draftView, setDraftView] = useState(view)
	const [draftWeekdays, setDraftWeekdays] = useState<readonly number[]>(weekdays)
	const [extensionUntil, setExtensionUntil] = useState<string | null>(null)
	const [anchor, setAnchor] = useState(day ?? range.from)
	const cardRef = useRef<HTMLDivElement>(null)
	const [stackCalendar, setStackCalendar] = useState(false)
	useEffect(() => {
		const card = cardRef.current
		if (!card || typeof ResizeObserver === 'undefined') return
		const measure = (): void => {
			const size = getComputedStyle(card).getPropertyValue('--text-base').trim()
			const fontSize = Number.parseFloat(size) * (size.endsWith('rem')
				? Number.parseFloat(getComputedStyle(document.documentElement).fontSize) : 1)
			setStackCalendar(card.clientWidth / fontSize < 12)
		}
		const observer = new ResizeObserver(measure)
		observer.observe(card)
		measure()
		return () => observer.disconnect()
	}, [])
	useEffect(() => { if (day) setAnchor(day) }, [day])
	const page = useMemo(() => comparisonPage(cells, range, anchor), [cells, range, anchor])
	const shownCells = view === 'calendar' ? page.cells : cells
	const effective = useMemo(() => shownCells.map(cell => {
		const provider = operatorFares[cell.isoDay]
		return provider && !cell.past && !cell.skipped &&
			(cell.partial || typeof cell.price !== 'number' || provider.price < cell.price)
			? { ...cell, price: provider.price, partial: false } : cell
	}), [shownCells, operatorFares])
	const complete = completeComparisonCells(effective, minDay)
	const stats = priceStats(complete)
	const cheapestDays = stats ? complete.filter(cell => cell.price === stats.cheapest).map(cell => cell.isoDay) : []
	const operatorNames = useMemo(() => Object.fromEntries(operators.map(provider => [provider.id, provider.name])), [operators])
	const extensions = comparisonExtensions(range, horizon)
	const missing = missingComparisonDays(cells, range, weekdays, todayInBerlin(), horizon, minDay)
	const extension = extensions.find(choice => choice.until === extensionUntil) ?? extensions.at(-1)
	const extensionDays = extension
		? missingComparisonDays(cells, { ...range, until: extension.until }, weekdays, todayInBerlin(), horizon, minDay) : []
	const shortDays = ALL_WEEKDAYS.filter(value => weekdays.includes(value)).map(value => WEEKDAYS_SHORT[value]).join('/')
	const name = view === 'calendar' ? 'Kalender' : 'Liste'
	const label = `${name}${weekdays.length === 7 ? '' : ` \u00b7 ${shortDays}`}`
	const openView = (): void => {
		setDraftView(view)
		setDraftWeekdays(weekdays)
		setPanel('view')
	}
	const load = (until: string): void => {
		// Retain the day already in focus when new, cheaper days arrive.
		if (day) onPickDay(day)
		setPanel(null)
		void onLoad?.(until, minDay)
	}
	const goPage = (next: string): void => {
		setAnchor(next)
		const nextPage = comparisonPage(cells, range, next)
		const candidate = completeComparisonCells(nextPage.cells, minDay)[0]
		if (candidate) onPickDay(candidate.isoDay)
	}
	const rangeLabel = windowLabel({ kind: 'range', from: range.from, to: range.until })
	return (
		<>
			<DayHead origin={origin} destination={destination} direction={direction} span={rangeLabel}
				options={options} alternative={alternative}
				actions={<button type="button" className="day-view-switch" onClick={openView} aria-haspopup="dialog" aria-label={`Ansicht und Reisetage: ${label}`}>
					{view === 'calendar' ? <GridIcon /> : <ListIcon />}<span>{label}</span><ChevronIcon />
				</button>}
			/>
			{loadStatus?.busy && <p className="caption day-load-status" role="status">
				{loadStatus.total > 0 ? `${loadStatus.done} von ${loadStatus.total} Tagespreisen geladen` : 'Preise werden gepr\u00fcft.'}
			</p>}
			<div className="card day-card" ref={cardRef}>
				{options.firstClass && shownCells.some(cell => cell.fareUnavailable) && <p className="caption" role="status">
					Nicht alle Gesamtpreise der 1. Klasse konnten ermittelt werden. Du kannst die Verbindungen trotzdem &ouml;ffnen.
				</p>}
				{options.deutschlandTicketOnly && (view === 'list' || stackCalendar) && <p className="caption">Tippe einen Tag. Die App pr&uuml;ft die Verbindungen f&uuml;r dein Deutschlandticket.</p>}
				{view === 'calendar'
					? <>
						{daysBetween(range.from, range.until) >= 14 && <div className="day-page-controls">
							<button type="button" className="icon-button is-previous" aria-label="Vorherige 14 Tage" disabled={page.from === range.from} onClick={() => goPage(addDays(page.from, -14))}><ChevronIcon /></button>
							<span className="caption">{windowLabel({ kind: 'range', from: page.from, to: page.until })}</span>
							<button type="button" className="icon-button" aria-label="N&auml;chste 14 Tage" disabled={page.until === range.until} onClick={() => goPage(addDays(page.from, 14))}><ChevronIcon /></button>
						</div>}
						{stackCalendar ? <FareDayList cells={shownCells} selectedDay={day} minDay={minDay} hidePrices={options.deutschlandTicketOnly}
							operatorFares={operatorFares} operatorNames={operatorNames} onOpenDay={cell => onPickDay(cell.isoDay)} /> : <FareGrid cells={shownCells} selectedDay={day} minDay={minDay} visibleFrom={page.from} visibleUntil={page.until}
							caption={options.deutschlandTicketOnly ? <>Tippe einen Tag. Die App pr&uuml;ft die Verbindungen f&uuml;r dein Deutschlandticket.</> : null}
							action={options.deutschlandTicketOnly ? ', D-Ticket-Verbindungen pr\u00fcfen' : ', ausw\u00e4hlen'}
							hidePrices={options.deutschlandTicketOnly} operatorFares={operatorFares} operatorNames={operatorNames}
							onOpenDay={cell => onPickDay(cell.isoDay)} />}
					</>
					: <FareDayList cells={shownCells} selectedDay={day} minDay={minDay} hidePrices={options.deutschlandTicketOnly}
						operatorFares={operatorFares} operatorNames={operatorNames} onOpenDay={cell => onPickDay(cell.isoDay)} />}
				{view === 'list' && onLoad && extensions.length > 0 && <button type="button" className="day-load-more" disabled={busy}
					onClick={() => {
						setExtensionUntil(extensions.at(-1)!.until)
						setPanel('extend')
					}}>Weitere Tage laden <PlusIcon /></button>}
				{onLoad && (missing.length > 0 || loadStatus?.error) && <div className="day-load-feedback">
					{loadStatus?.error && <p className="caption" role="alert">{loadStatus.error}</p>}
					<button type="button" className="link-button" disabled={busy} onClick={() => load(range.until)}>
						{loadStatus?.error ? 'Erneut versuchen' : `${missing.length} fehlende Preise laden`}
					</button>
				</div>}
				{!options.deutschlandTicketOnly && stats && <StatsStrip stats={stats} cheapestDays={cheapestDays} />}
				{watchOffer && <div className="day-watch">{watchOffer}</div>}
			</div>
			<Sheet open={panel === 'view'} title="Ansicht" onClose={() => setPanel(null)} footer={
				<button type="button" className="book is-primary is-block" disabled={draftWeekdays.length === 0 || busy} onClick={() => {
					onView(draftView)
					onWeekdays(draftWeekdays)
					setPanel(null)
				}}>&Uuml;bernehmen</button>
			}>
				<div className="day-view-options">
					<div className="segmented is-wrap preference-options" role="group" aria-label="Darstellung">
						<button type="button" aria-pressed={draftView === 'calendar'} onClick={() => setDraftView('calendar')}>Kalender</button>
						<button type="button" aria-pressed={draftView === 'list'} onClick={() => setDraftView('list')}>Liste</button>
					</div>
					<div className="day-weekday-options"><h3>Reisetage</h3><div className="day-weekday-presets">
						<button type="button" className="chip-button" aria-pressed={draftWeekdays.length === 7} onClick={() => setDraftWeekdays(ALL_WEEKDAYS)}>Alle Tage</button>
						<button type="button" className="chip-button" aria-pressed={draftWeekdays.length === 2 && draftWeekdays.includes(5) && draftWeekdays.includes(6)} onClick={() => setDraftWeekdays([5, 6])}>Sa &amp; So</button>
					</div><div className="day-weekdays" role="group" aria-label="Wochentage">
						{ALL_WEEKDAYS.map(value => <button key={value} type="button" className="chip-button" aria-label={WEEKDAYS_LONG[value]}
							aria-pressed={draftWeekdays.includes(value)} onClick={() => setDraftWeekdays(current => current.includes(value)
								? current.filter(day => day !== value) : [...current, value])}>{WEEKDAYS_SHORT[value]}</button>)}
					</div></div>
					<p className="caption">{daysInRange(range.from, range.until).filter(day => draftWeekdays.includes(weekdayIndex(day))).length} von {daysBetween(range.from, range.until) + 1} Reisetagen ausgew&auml;hlt</p>
				</div>
			</Sheet>
			<Sheet open={panel === 'extend'} title="Mehr Tage vergleichen" onClose={() => setPanel(null)} footer={
				<button type="button" className="book is-primary is-block" disabled={!extension || busy} onClick={() => { if (extension) load(extension.until) }}>{extensionDays.length} Reisetage laden</button>
			}>
				<div className="day-extension-options"><p className="caption">Bisher geladen: {rangeLabel}</p>
					{extensions.map(choice => <label className="day-extension-choice" key={choice.kind}>
						<input type="radio" name="day-extension" checked={extension?.until === choice.until} onChange={() => setExtensionUntil(choice.until)} />
						<span><strong>{choice.kind === 'month' ? 'Bis Monatsende' : daysBetween(range.until, choice.until) === 14 ? 'N\u00e4chste 14 Tage' : `Weitere ${daysBetween(range.until, choice.until)} Tage`}</strong>
							<span className="caption">{windowLabel({ kind: 'range', from: addDays(range.until, 1), to: choice.until })}</span></span>
					</label>)}
					<p className="caption">{extensionDays.length} zus&auml;tzliche Reisetage mit deiner Auswahl.</p>
				</div>
			</Sheet>
		</>
	)
}
