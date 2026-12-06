import type { ComponentProps, Dispatch, ReactNode, SetStateAction } from 'react'
import { samePhysicalConnection } from '../lib/dticket.js'
import { windowLabel, type SearchSort } from '../lib/filters.js'
import { longDate } from '../lib/labels.js'
import type { OperatorProvider } from '../lib/operators.js'
import { noFilters } from '../lib/types.js'
import type { CalendarCell, Connection, FareFilters, FareInterval, Station } from '../lib/types.js'
import {
	comparisonReferenceKind, comparisonTarget, completePrice, connectionKey, isChosenFirstClass,
} from './ConnectionPickerChoice.js'
import type { FilterDraft } from './ConnectionPickerFilterDraft.js'
import { FirstClassComparisonRow } from './ConnectionPickerFirstClass.js'
import type { FirstClassComparison } from './ConnectionPickerFirstClassComparison.js'
import type { DbRow, Row } from './ConnectionPickerList.js'
import {
	ComparisonError, IntervalStrip,
} from './ConnectionPickerRows.js'
import type { Ladders } from './ConnectionPickerLadders.js'
import type { Recommendation } from './ConnectionPickerSearchPrice.js'
import {
	ActiveFilterChips, DayFooter, DayHead, FilterSheets, ListLoading, OperatorOrderNote, PendingComparisons,
	SortControls,
} from './ConnectionPickerSections.js'
import type { StationAlternative } from './ConnectionPickerAlternatives.js'
import { AlertIcon } from './Icons.js'

const MIDDLE_DOT = '\u00b7'

/** The optional comparisons still on their way, named in the loading line. */
export const pendingComparisonLabels = (state: {
	laterPending: boolean | undefined
	dticketLoading: boolean
	firstClassLoading: boolean
	firstClassBaseLoading: boolean
	paidLoading: boolean
	alternativeLoading: boolean
	alternativeStop: Station | null
	operatorsLoading: boolean
}): string[] => {
	const labels: Array<[boolean | undefined, string]> = [
		// Today's later departures arrive page by page after the first hour
		// (Entwurf "Zug heute" 1a, 2026-09-29).
		[state.laterPending, 'Sp\u00e4tere Abfahrten bis Tagesende'],
		[state.dticketLoading, 'D-Ticket'],
		[state.firstClassLoading, '1. Klasse'],
		[state.firstClassBaseLoading, '1. Klasse gesamt'],
		[state.paidLoading, 'Alternative ohne D-Ticket'],
		[state.alternativeLoading && state.alternativeStop !== null, state.alternativeStop?.name ?? ''],
		[state.operatorsLoading, 'zus\u00e4tzliche Verbindungen'],
	]
	return labels.filter(([pending]) => pending).map(([, label]) => label)
}

const dbRowWhere = (merged: Row[], matches: (connection: Connection) => boolean): DbRow | null =>
	merged.find((item): item is DbRow => item.kind === 'db' && matches(item.connection)) ?? null

/**
 * The first-class comparison sits directly under the train it is compared
 * against (2026-08 design): the same physical train in second class when
 * the list has it, otherwise the chosen train. With neither it opens the
 * list, compared against the day's cheapest.
 */
export const comparisonPlacement = (
	merged: Row[],
	displayed: Connection | null,
	selectedListKey: string | null,
	recommended: Recommendation,
): { afterKey: string | null, kind: ReturnType<typeof comparisonReferenceKind>, reference: number | null } => {
	const sameTrainRow = displayed
		? dbRowWhere(merged, connection => connection.firstClass !== true && samePhysicalConnection(connection, displayed))
		: null
	const selectedRow = selectedListKey === null
		? null
		: dbRowWhere(merged, connection => connectionKey(connection) === selectedListKey)
	const sameTrain = sameTrainRow?.connection ?? null
	const against = comparisonTarget(sameTrain, selectedRow?.connection ?? null)
	return {
		afterKey: sameTrain ? connectionKey(sameTrain) : selectedRow && selectedListKey,
		kind: comparisonReferenceKind(against, sameTrain),
		reference: against ? against.price : completePrice(recommended?.cheapest ?? null),
	}
}

/** The upgrade facts the row states, or none once a cheaper complete fare replaced the upgrade. */
const upgradeFacts = (comparison: FirstClassComparison): Pick<
	ComponentProps<typeof FirstClassComparisonRow>,
	'upgradeOnly' | 'upgradePrice' | 'basePrice' | 'baseLoading' | 'usesDeutschlandTicket'
> => (comparison.usesCheaperComplete
	? { upgradeOnly: false, upgradePrice: null, basePrice: null, baseLoading: false, usesDeutschlandTicket: false }
	: {
		upgradeOnly: comparison.upgradeOnly,
		upgradePrice: comparison.upgradeOffer?.price ?? null,
		basePrice: comparison.basePrice,
		baseLoading: comparison.baseLoading,
		usesDeutschlandTicket: comparison.usesDeutschlandTicket,
	})

/** Flips one expandable row: open it, or close it when it is the open one. */
export const toggledKey = (current: string | null, key: string): string | null => (current === key ? null : key)

/** The first-class comparison row, when the day has one to show. */
export const FirstClassComparisonSlot = ({
	comparison, selected, openKey, ladders, outsideDeutschlandTicketFilter, verbundHint, delays, scoreOf,
	placement, setOpenKey, onSelect,
}: {
	comparison: FirstClassComparison
	selected: Connection | null
	openKey: string | null
	ladders: Ladders
	outsideDeutschlandTicketFilter: boolean
	verbundHint: boolean
	delays: ComponentProps<typeof FirstClassComparisonRow>['delays']
	scoreOf: (connection: Connection) => ComponentProps<typeof FirstClassComparisonRow>['score']
	placement: ReturnType<typeof comparisonPlacement>
	setOpenKey: Dispatch<SetStateAction<string | null>>
	onSelect: (connection: Connection) => void
}) => {
	const { displayed, key } = comparison
	if (!displayed) {
		return null
	}
	return (
		<FirstClassComparisonRow
			connection={displayed}
			expanded={openKey === key}
			selected={isChosenFirstClass(selected, displayed)}
			{...upgradeFacts(comparison)}
			replacesUpgrade={comparison.completeIsProvenCheaper}
			replacesUnknownUpgrade={comparison.usesCheaperComplete && !comparison.completeIsProvenCheaper}
			outsideDeutschlandTicketFilter={outsideDeutschlandTicketFilter}
			verbundHint={verbundHint}
			checking={ladders[connectionKey(displayed)]?.kind === 'loading'}
			delays={delays}
			score={scoreOf(displayed)}
			secondClassPrice={placement.reference}
			reference={placement.kind}
			onToggle={() => setOpenKey(current => toggledKey(current, key))}
			onSelect={() => onSelect(displayed)}
			onRetry={comparison.retry}
		/>
	)
}

/** An empty first-class comparison is a few words in the caption, not a paragraph above the trains. */
export const FirstClassNone = ({ show }: { show: boolean }) => (show
	? <> {MIDDLE_DOT} <span className="caption-segment">1. Klasse: keine passende</span></>
	: null)

/** The picker's title, or the day head that names day, count and class instead. */
export const PickerHeading = ({
	hideTitle, hasDayHead, cell, direction, origin, destination, count, classLabel, firstClassCompared,
	firstClassNone, alternative, onEditDay, editDayLabel,
}: {
	hideTitle: boolean | undefined
	hasDayHead: boolean
	cell: CalendarCell
	direction?: 'outbound' | 'inbound'
	origin: Station
	destination: Station
	count: ReactNode
	classLabel: string
	firstClassCompared: boolean
	firstClassNone: boolean
	alternative: StationAlternative
	onEditDay?: () => void
	editDayLabel: string
}) => (
	<>
		{!hideTitle && <h3 className="picker-title">Verbindungen am {longDate(cell.isoDay)}</h3>}

		{hasDayHead && (
			<DayHead
				direction={direction}
				origin={origin}
				destination={destination}
				isoDay={cell.isoDay}
				count={count}
				summary={(
					<>
						{' \u00b7 '}{classLabel}
						{firstClassCompared && <> {MIDDLE_DOT} 1. Klasse im Vergleich</>}
						<FirstClassNone show={firstClassNone} />
						{alternative.best && alternative.stop && <> {MIDDLE_DOT} {alternative.stop.name} im Vergleich</>}
					</>
				)}
				onEditDay={onEditDay}
				editDayLabel={editDayLabel}
			/>
		)}
	</>
)

/** Sort, active filters and the time-of-day strip above the list. */
export const PickerControls = ({
	existingTicket, sortControls, filterEntries, hiddenCount, cheapestNow, onFilters, strip, fromTime, pickedWindow,
	onPickWindow,
}: {
	existingTicket: boolean
	sortControls: ComponentProps<typeof SortControls<SearchSort>>
	filterEntries: ComponentProps<typeof ActiveFilterChips>['entries']
	/** Connections the filters removed; the cheapest left is named only when some were. */
	hiddenCount: number
	cheapestNow: number | null
	onFilters?: (next: FareFilters) => void
	/** The strip's props, and whether the day shows one. */
	strip: Omit<ComponentProps<typeof IntervalStrip>, 'active' | 'onPick'> & { show: boolean }
	fromTime: string | null
	pickedWindow: FareInterval | null
	onPickWindow: Dispatch<SetStateAction<string | null>>
}) => (
	<>
		{!existingTicket && <SortControls {...sortControls} />}

		{onFilters && filterEntries.length > 0 && (
			<ActiveFilterChips
				entries={filterEntries}
				cheapestNow={hiddenCount > 0 ? cheapestNow : null}
				onFilters={onFilters}
				onReset={() => onFilters(noFilters())}
			/>
		)}

		{/*
		  * It is the only place the app answers "at which time of day is it
		  * cheap", and the scan already paid for these six windows, so hiding
		  * them while optional comparisons load would turn known data into an
		  * empty screen. D-Ticket and first-class results join progressively.
		  */}
		{strip.show && (
			<IntervalStrip
				intervals={strip.intervals}
				matching={strip.matching}
				filtered={strip.filtered}
				active={fromTime}
				onPick={from => onPickWindow(current => (current === from ? null : from))}
			/>
		)}
		{fromTime && (
			<button
				type="button"
				className="text-action picker-window-reset"
				onClick={() => onPickWindow(null)}
			>
				{pickedWindow
					? <>Nur {windowLabel(pickedWindow.from, pickedWindow.to)} Uhr {MIDDLE_DOT} zur&uuml;cksetzen</>
					: 'Zeitfenster aufheben'}
			</button>
		)}
	</>
)

/** Loading lines, failed comparisons and the notes that qualify the list. */
export const PickerNotices = ({
	pendingComparisons, firstClassFailed, onRetryFirstClass, paidFailed, onRetryPaid, alternative,
	alternativeFailed, alternativeEmpty, onRetryAlternative, partialDay, countCaption, omittedOperators,
	operatorOrderNames, loading, loadError,
}: {
	pendingComparisons: string[]
	firstClassFailed: boolean
	onRetryFirstClass: () => void
	paidFailed: boolean
	onRetryPaid: () => void
	alternative: StationAlternative
	alternativeFailed: boolean
	/** The second station answered, but nothing complete passes the filters. */
	alternativeEmpty: boolean
	onRetryAlternative: () => void
	partialDay: boolean
	/** The count line when no day head names it, or null under a day head. */
	countCaption: { countLabel: string, classLabel: string, firstClassNone: boolean } | null
	omittedOperators: string[]
	/** Operator names when their rows follow the DB rows rather than mixing in. */
	operatorOrderNames: string[] | null
	loading: boolean
	loadError: string | null
}) => {
	const { stop } = alternative
	return (
		<>
			{pendingComparisons.length > 0 && <PendingComparisons labels={pendingComparisons} />}
			{firstClassFailed && (
				<ComparisonError onRetry={onRetryFirstClass}>
					Der Vergleich mit der 1. Klasse konnte nicht geladen werden.
				</ComparisonError>
			)}
			{paidFailed && (
				<ComparisonError onRetry={onRetryPaid}>
					Die Alternative ohne D-Ticket konnte nicht geladen werden.
				</ComparisonError>
			)}
			{alternativeFailed && stop && (
				<ComparisonError onRetry={onRetryAlternative}>
					Der Vergleich mit {stop.name} konnte nicht geladen werden.
				</ComparisonError>
			)}
			{alternativeEmpty && stop && (
				<p className="caption">
					Keine vollst&auml;ndige Verbindung {alternative.isArrival ? 'nach' : 'ab'}
					{' '}{stop.name} passt zu den Filtern.
				</p>
			)}

			{partialDay && (
				<p className="notice is-warn">
					<AlertIcon />
					DB verkauft f&uuml;r diesen Tag nur einen Teil der Strecke. Der angezeigte
					Preis ist nicht der Gesamtpreis.
				</p>
			)}

			{/* The head names the count; without a head the list still has to. */}
			{countCaption && (
				<p className="caption">
					{countCaption.countLabel} {MIDDLE_DOT} {countCaption.classLabel}
					<FirstClassNone show={countCaption.firstClassNone} />
				</p>
			)}
			{omittedOperators.map(message => (
				<p className="caption" key={message}>{message}</p>
			))}

			{operatorOrderNames && <OperatorOrderNote names={operatorOrderNames} />}
			{loading && <ListLoading />}
			{loadError && <p className="error" role="alert">{loadError}</p>}
		</>
	)
}

/** The watch and shop actions under the day, and the filter sheet behind the head. */
export const PickerFooter = ({
	footer, operators, onFilters, filterDraft, draftCount,
}: {
	/** The day footer's props, or null in existing-ticket mode. */
	footer: ComponentProps<typeof DayFooter> | null
	operators: OperatorProvider[]
	onFilters?: (next: FareFilters) => void
	filterDraft: FilterDraft
	draftCount: number
}) => (
	<>
		{footer && <DayFooter {...footer} />}

		{onFilters && (
			<FilterSheets
				draft={filterDraft.draftFilters}
				operators={operators}
				valid={filterDraft.draftFiltersValid}
				count={draftCount}
				askDiscard={filterDraft.askDiscardFilters}
				onChange={filterDraft.setDraftFilters}
				onValidityChange={filterDraft.setDraftFiltersValid}
				onReset={() => filterDraft.setDraftFilters(noFilters())}
				onClose={filterDraft.closeFilters}
				onApply={filterDraft.applyFilters}
				onKeepDraft={filterDraft.keepDraft}
				onDiscard={filterDraft.discardFilters}
			/>
		)}
	</>
)

