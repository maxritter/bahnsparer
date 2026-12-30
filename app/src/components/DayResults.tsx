import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { DayHead } from './DayHead.js'
import { DayFilters } from './DayFilters.js'
import { activeFilterEntries } from './FilterBar.js'
import { StatsStrip } from './StatsStrip.js'
import { ChevronIcon, GridIcon, ListIcon, PlusIcon } from './Icons.js'
import { windowLabel } from './SearchWhen.js'
import { DayCalendar, DayExtensionSheet, DayList, DayViewSheet, effectiveCells, useStackCalendar, viewLabel } from './DayResults-panels.js'
import { priceStats, todayInBerlin } from '../lib/calendar.js'
import { comparisonExtensions, comparisonPage, completeComparisonCells, missingComparisonDays, type ComparisonExtension, type ComparisonRange } from '../lib/day-view.js'
import type { DayViewPreference } from '../lib/settings.js'
import { cheapestUnderFilters } from '../lib/filters.js'
import { noFilters, type CalendarCell, type FareFilters, type FareOptions } from '../lib/types.js'
import type { OperatorProvider, OperatorTrip } from '../lib/operators.js'
import type { ComparisonLoadStatus } from './useDayComparison.js'

const loadProgressText = (status: ComparisonLoadStatus): string =>
	status.total > 0 ? `${status.done} von ${status.total} Tagespreisen geladen` : 'Preise werden gepr\u00fcft.'

const DayLoadActions = ({ showMore, lastExtension, missing, error, busy, onMore, onRetry }: {
	showMore: boolean
	lastExtension: ComparisonExtension | undefined
	missing: number
	error: string | null | undefined
	busy: boolean
	onMore: (until: string) => void
	onRetry: () => void
}) => (
	<>
		{showMore && lastExtension && <button type="button" className="day-load-more" disabled={busy}
			onClick={() => onMore(lastExtension.until)}>Weitere Tage laden <PlusIcon /></button>}
		{(missing > 0 || error) && <div className="day-load-feedback">
			{error && <p className="caption" role="alert">{error}</p>}
			<button type="button" className="link-button" disabled={busy} onClick={onRetry}>
				{error ? 'Erneut versuchen' : `${missing} fehlende Preise laden`}
			</button>
		</div>}
	</>
)

const DayViewSwitch = ({ view, label, onOpen }: { view: DayViewPreference, label: string, onOpen: () => void }) => (
	<button type="button" className="day-view-switch" onClick={onOpen} aria-haspopup="dialog" aria-label={`Ansicht und Reisetage: ${label}`}>
		{view === 'calendar' ? <GridIcon /> : <ListIcon />}<span>{label}</span><ChevronIcon />
	</button>
)

const DayNotices = ({ firstClassGaps, dticketHint }: { firstClassGaps: boolean, dticketHint: boolean }) => (
	<>
		{firstClassGaps && <p className="caption" role="status">
			Nicht alle Gesamtpreise der 1. Klasse konnten ermittelt werden. Du kannst die Verbindungen trotzdem &ouml;ffnen.
		</p>}
		{dticketHint && <p className="caption">Tippe einen Tag. Die App pr&uuml;ft die Verbindungen f&uuml;r dein Deutschlandticket.</p>}
	</>
)

/**
 * Every day that could be answered has been, none has a fare under the filters,
 * and without them at least one day would have: the filters are the reason.
 */
const filteredEverythingAway = (cells: CalendarCell[], firstClass: boolean, minDay?: string): boolean => {
	const open = cells.filter(cell =>
		!cell.past && !cell.skipped && !cell.blocked && (minDay === undefined || cell.isoDay >= minDay))
	return open.length > 0
		&& open.every(cell => cell.pending !== true && typeof cell.price !== 'number')
		&& open.some(cell => cell.intervals !== undefined && cheapestUnderFilters(cell.intervals, noFilters(), firstClass) !== null)
}

const cheapestDaysOf = (cells: CalendarCell[], cheapest: number): string[] =>
	cells.filter(cell => cell.price === cheapest).map(cell => cell.isoDay)

/** The extension choices after the loaded range; the last one is preselected. */
const useDayExtension = ({ cells, range, weekdays, horizon, minDay }: {
	cells: CalendarCell[]
	range: ComparisonRange
	weekdays: readonly number[]
	horizon: string | null
	minDay?: string
}) => {
	const [extensionUntil, setExtensionUntil] = useState<string | null>(null)
	const extensions = comparisonExtensions(range, horizon)
	const lastExtension = extensions.at(-1)
	const extension = extensions.find(choice => choice.until === extensionUntil) ?? lastExtension
	const extensionDays = extension
		? missingComparisonDays(cells, { ...range, until: extension.until }, weekdays, { today: todayInBerlin(), horizon, minDay })
		: []
	return { extensions, lastExtension, extension, extensionDays, setExtensionUntil }
}

export const DayResults = ({ origin, destination, direction, range, cells, day, minDay, options, alternative,
	operators, operatorFares = {}, view, onView, weekdays, onWeekdays, onPickDay, onLoad,
	horizon = null, busy = false, loadStatus, watchOffer, filters, onFilters,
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
	/** The Zug step's filters, set here too; both absent where nothing can be filtered. */
	filters?: FareFilters
	onFilters?: (next: FareFilters) => void
}) => {
	const [panel, setPanel] = useState<'view' | 'extend' | null>(null)
	const [anchor, setAnchor] = useState(day ?? range.from)
	const cardRef = useRef<HTMLDivElement>(null)
	const stackCalendar = useStackCalendar(cardRef)
	useEffect(() => {
		if (day) {
			setAnchor(day)
		}
	}, [day])
	const page = useMemo(() => comparisonPage(cells, range, anchor), [cells, range, anchor])
	const shownCells = view === 'calendar' ? page.cells : cells
	const allEffective = useMemo(() => effectiveCells(cells, operatorFares), [cells, operatorFares])
	const effective = useMemo(() => effectiveCells(shownCells, operatorFares), [shownCells, operatorFares])
	const complete = completeComparisonCells(effective, minDay)
	const stats = priceStats(complete)
	const operatorNames = useMemo(() => Object.fromEntries(operators.map(provider => [provider.id, provider.name])), [operators])
	const missing = missingComparisonDays(cells, range, weekdays, { today: todayInBerlin(), horizon, minDay })
	const { extensions, lastExtension, extension, extensionDays, setExtensionUntil } = useDayExtension({ cells, range, weekdays, horizon, minDay })
	const label = viewLabel(view, weekdays)
	const hidePrices = options.deutschlandTicketOnly
	const load = (until: string): void => {
		// Retain the day already in focus when new, cheaper days arrive.
		if (day) {
			onPickDay(day)
		}
		setPanel(null)
		void onLoad?.(until, minDay)
	}
	const goPage = (next: string): void => {
		setAnchor(next)
		const nextPage = comparisonPage(cells, range, next)
		const candidate = completeComparisonCells(nextPage.cells, minDay)[0]
		if (candidate) {
			onPickDay(candidate.isoDay)
		}
	}
	const applyView = (nextView: DayViewPreference, nextWeekdays: readonly number[]): void => {
		onView(nextView)
		onWeekdays(nextWeekdays)
		setPanel(null)
	}
	const openExtension = (until: string): void => {
		setExtensionUntil(until)
		setPanel('extend')
	}
	const rangeLabel = windowLabel({ kind: 'range', from: range.from, to: range.until })
	const list = { cells: shownCells, day, minDay, hidePrices, operatorFares, operatorNames, onPickDay }
	return (
		<>
			<DayHead origin={origin} destination={destination} direction={direction} span={rangeLabel}
				options={options} alternative={alternative}
				actions={<DayViewSwitch view={view} label={label} onOpen={() => setPanel('view')} />}
			/>
			{filters && onFilters && <DayFilters filters={filters} operators={operators} onFilters={onFilters} />}
			{filters && !loadStatus?.busy && activeFilterEntries(filters, operators, { calendarOnly: true }).length > 0 && filteredEverythingAway(allEffective, options.firstClass, minDay) && (
				<p className="caption day-filter-empty" role="status">Keine Verbindung im Zeitraum passt zu den gew&auml;hlten Filtern.</p>
			)}
			{loadStatus?.busy && <p className="caption day-load-status" role="status">
				{loadProgressText(loadStatus)}
			</p>}
			<div className="card day-card" ref={cardRef}>
				<DayNotices firstClassGaps={options.firstClass && shownCells.some(cell => cell.fareUnavailable)}
					dticketHint={hidePrices && (view === 'list' || stackCalendar)} />
				{view === 'calendar'
					? <DayCalendar {...list} range={range} page={page} stackCalendar={stackCalendar} onPage={goPage} />
					: <DayList {...list} />}
				{onLoad && <DayLoadActions showMore={view === 'list'} lastExtension={lastExtension} missing={missing.length}
					error={loadStatus?.error} busy={busy} onMore={openExtension} onRetry={() => load(range.until)} />}
				{!hidePrices && stats && <StatsStrip stats={stats} cheapestDays={cheapestDaysOf(complete, stats.cheapest)} />}
				{watchOffer && <div className="day-watch">{watchOffer}</div>}
			</div>
			<DayViewSheet open={panel === 'view'} range={range} view={view} weekdays={weekdays} busy={busy}
				onApply={applyView} onClose={() => setPanel(null)} />
			<DayExtensionSheet open={panel === 'extend'} rangeLabel={rangeLabel} rangeUntil={range.until}
				extensions={extensions} extension={extension} extensionDays={extensionDays.length} busy={busy}
				onChoose={setExtensionUntil} onLoad={load} onClose={() => setPanel(null)} />
		</>
	)
}
