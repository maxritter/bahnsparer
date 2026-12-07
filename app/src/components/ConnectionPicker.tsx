import { useCallback, useEffect, useMemo, useState } from 'react'
import { longDate } from '../lib/labels.js'
import { dayShopLink } from '../lib/shop-link.js'
import type { DbApi } from '../lib/db-api.js'
import type { ExistingTicket } from '../lib/journeys.js'
import { filterHiddenOperatorIntervals } from '../lib/operator-registry.js'
import type { OperatorProvider, OperatorTrip } from '../lib/operators.js'
import { hasActiveFilters } from '../lib/types.js'
import type { SearchSort } from '../lib/filters.js'
import type { CalendarCell, Connection, FareFilters, FareOptions, Station } from '../lib/types.js'
import { usePaidAlternative, useStationAlternative } from './ConnectionPickerAlternatives.js'
import { completePrice, connectionKey } from './ConnectionPickerChoice.js'
import {
	anyOf, classLabelOf, comparableIn, flexFromLadder, hasPrice, operatorOrderNames, paidRowShownAbove, pickerCounts,
	windowFrom,
} from './ConnectionPickerCounts.js'
import { usePickerDay } from './ConnectionPickerDay.js'
import { earliestOnward, inWindow } from './ConnectionPickerDays.js'
import type { DbRowContext } from './ConnectionPickerDbRow.js'
import { useFilterDraft } from './ConnectionPickerFilterDraft.js'
import { flixSelectionChanged, joinedFlixRows, pickerConnectionPass } from './ConnectionPickerFlix.js'
import { useFirstClassComparison, type ComparisonFilter } from './ConnectionPickerFirstClassComparison.js'
import type { FareContext } from './ConnectionPickerLadderFare.js'
import {
	rowPriceRetry, useCachedLadderAdoption, useDeferredFareRequests, useFlexpreisLadders,
} from './ConnectionPickerLadderRequests.js'
import { useBaseFares, useFareLadders } from './ConnectionPickerLadders.js'
import { sharedWithTrips } from './ConnectionPickerFilterCounts.js'
import { buildPickerList, uniqueConnections } from './ConnectionPickerList.js'
import { tripKey } from './ConnectionPickerMatching.js'
import { useListedOperatorTrips, useOperatorSources, useOperatorTrips } from './ConnectionPickerOperators.js'
import { useUpgradeAwareSearchPrice } from './ConnectionPickerSearchPrice.js'
import { useConnectionScores } from './ConnectionPickerScores.js'
import { useSelectionSync } from './ConnectionPickerSelection.js'
import { useUpgradeBaseRequests } from './ConnectionPickerUpgradeBase.js'
import { RANKABLE, useSortState } from './ConnectionPickerSort.js'
import { PickerConnections, stationTrainNote } from './ConnectionPickerListView.js'
import {
	FirstClassComparisonSlot, PickerControls, PickerFooter, PickerHeading, PickerNotices,
	comparisonPlacement, pendingComparisonLabels, toggledKey,
} from './ConnectionPickerView.js'
import { activeFilterEntries } from './FilterBar.js'

export type PickerSort = SearchSort

export type SortChoice = { value: PickerSort, label: string, hint: string }

/**
 * Every order the list can take, each with the half sentence the sort sheet
 * shows under it. One menu button names the current one; the sheet lists the
 * eight in three groups under the recommendation (2026-09-05 audit, 7b): one
 * criterion, reliability, comfort. "Sp\u00e4t" exists for the commuter who
 * wants the latest train that still works; before, only the time filter
 * could answer that.
 */
export const SORT_GROUPS: Array<{ label: string | null, sorts: SortChoice[] }> = [
	{
		label: null,
		sorts: [
			{ value: 'recommended', label: 'Empfohlen', hint: 'Preis, Fahrzeit und Zuverl\u00e4ssigkeit zusammen' },
		],
	},
	{
		label: 'Ein Kriterium',
		sorts: [
			{ value: 'price', label: 'G\u00fcnstig', hint: 'niedrigster Preis zuerst' },
			{ value: 'flexpreis', label: 'Flexpreis', hint: 'flexibles Ticket zuerst \u2013 eine Preisabfrage je Zug' },
			{ value: 'duration', label: 'Schnell', hint: 'k\u00fcrzeste Fahrzeit zuerst' },
			{ value: 'departure', label: 'Fr\u00fch', hint: 'fr\u00fcheste Abfahrt zuerst' },
			{ value: 'late', label: 'Sp\u00e4t', hint: 'sp\u00e4teste Abfahrt zuerst' },
		],
	},
	{
		label: 'Zuverl\u00e4ssigkeit',
		sorts: [
			{ value: 'score', label: 'Zuverl\u00e4ssig', hint: 'P\u00fcnktlichkeit, Ausf\u00e4lle und Anschl\u00fcsse zusammen' },
			{ value: 'punctual', label: 'P\u00fcnktlicher Zug', hint: 'beste historische P\u00fcnktlichkeit zuerst' },
			{ value: 'connection', label: 'Sicherer Anschluss', hint: 'h\u00f6chste Anschlusschance, k\u00fcrzeste Wartezeit' },
		],
	},
	{
		label: 'Komfort',
		sorts: [
			{ value: 'occupancy', label: 'Wenig ausgelastet', hint: 'leerste Z\u00fcge zuerst' },
		],
	},
]
const SORTS: SortChoice[] = SORT_GROUPS.flatMap(group => group.sorts)
const PRIMARY_SORT_VALUES: Set<PickerSort> = new Set(['recommended', 'price', 'duration', 'score'])
const PRIMARY_SORTS = SORTS.filter(choice => PRIMARY_SORT_VALUES.has(choice.value))
const MORE_SORTS = SORTS.filter(choice => !PRIMARY_SORT_VALUES.has(choice.value))

export { OperatorRow } from './ConnectionPickerRows.js'

export const ConnectionPicker = ({
	cell, api, operators, origin, destination, alternative, filters, options, compareFirstClass,
	selected, selectedTrip, watched, offerWatch, notBefore, hideTitle, onAvailability,
	existingTicket,
	sort: sortProp, onSort,
	onSelect, onSelectTrip, onWatchDay, onFilters, onEditDay, editDayLabel = 'Tag \u00e4ndern', direction,
}: {
	cell: CalendarCell
	api: DbApi
	/** Competing operators to offer alongside DB. Empty disables the feature. */
	operators: OperatorProvider[]
	origin: Station
	destination: Station
	/**
	 * The same day to or from the SECOND station the traveller named, when they
	 * named one.
	 *
	 * One day request, spent when a day is opened rather than once per day of the
	 * grid - the same trade the first-class comparison makes below. Absent for
	 * the overwhelming majority of searches, which name one station.
	 */
	alternative?: { origin: Station, destination: Station }
	filters: FareFilters
	options: FareOptions
	/** Add one day request for the cheapest first-class connection. */
	compareFirstClass: boolean
	ownsDeutschlandTicket: boolean
	/** The connection currently chosen for this leg, if the traveller has one. */
	selected: Connection | null
	/** Existing-ticket mode removes fare decisions from this train choice. */
	existingTicket?: ExistingTicket
	/** The competing departure chosen for this leg, when one was. */
	selectedTrip: OperatorTrip | null
	/** This exact day already has a watch on this route. */
	watched: boolean
	/**
	 * Whether to offer watching this day at all.
	 *
	 * False for a day the traveller NAMED in the search: the card below the flow
	 * already offers exactly that, and for a round trip it offers both named days
	 * in one tap. Two buttons a screen apart doing the same thing is not twice
	 * the affordance, it is a question about whether they differ.
	 */
	offerWatch: boolean
	/**
	 * The instant this leg may not leave before - the outbound's ARRIVAL, when a
	 * return has been put on the same day.
	 *
	 * Applies to the list, recommendations, provider rows and counts. A return
	 * before this instant cannot be chosen and must not appear as an option.
	 */
	notBefore?: string
	/** Whether the loaded, filtered list offers any connection for this leg. */
	onAvailability?: (available: boolean) => void
	/** The Zug step renders its own day heading; the picker then repeats none. */
	hideTitle?: boolean
	/** `null` when the current choice stopped being valid and nothing replaces it. */
	onSelect: (connection: Connection | null) => void
	onSelectTrip: (trip: OperatorTrip | null) => void
	onWatchDay: (isoDay: string) => void
	/**
	 * Lets the picker own the Filter action in its day heading and the filter
	 * sheet behind it. The filters act HERE - they narrow the list on screen
	 * without another request - which is why the control moved in from the flow.
	 * Absent (manual journey add), no filter surface renders at all.
	 */
	onFilters?: (next: FareFilters) => void
	/** "Tag aendern" in the day heading; the flow decides where back leads. */
	onEditDay?: () => void
	/** Fixed dates edit the form; flexible ranges edit the selected day. */
	editDayLabel?: string
	/** Which way a round trip is going, named once in the day head. */
	direction?: 'outbound' | 'inbound'
	/** The order to list in, when the caller keeps one across days and searches. */
	sort?: PickerSort
	onSort?: (next: PickerSort) => void
}) => {
	const { sort, sortOpen, setSortOpen, pickSort } = useSortState(sortProp, onSort, existingTicket !== undefined)
	const filterDraft = useFilterDraft(filters, onFilters)
	// Six rows first; the rest is one tap away rather than silently cut. Six is
	// a screen's worth - twelve made the reveal button unreachable in practice.
	const [openKey, setOpenKey] = useState<string | null>(null)
	const [fromTime, setFromTime] = useState<string | null>(null)
	const fareLadders = useFareLadders(api, options)
	const { ladders, loadLadder } = fareLadders

	const { active, omittedOperators, passesOperatorFilter } = useOperatorSources(
		operators, origin, destination, options, filters.hiddenOperators,
	)
	const { operatorTrips, operatorsLoading } = useOperatorTrips(active, cell.isoDay, options)
	const day = usePickerDay({
		cell, api, origin, destination, alternative, options, compareFirstClass, selected, selectedTrip,
		existingTicket, notBefore, onSelectTrip,
	})
	const { usable, listIntervals, hasBahnCard, allDeutschlandTicket } = day
	const scores = useConnectionScores(day.intervals, options.firstClass)
	const { punctualOf, scoreValueOf } = scores
	const baseFares = useBaseFares(api, options, hasBahnCard, fareLadders.inFlight)
	useDeferredFareRequests({
		api, options, hasBahnCard, existingTicket, usable, ladders: fareLadders,
		baseIntervals: day.baseIntervals, deferredFares: day.deferredFares, setDeferredFares: day.setDeferredFares,
	})
	const fareContext: FareContext = {
		ladders, upgradeBaseFares: baseFares.upgradeBaseFares, hasBahnCard, allDeutschlandTicket, listIntervals,
	}

	const operatorFilteredIntervals = useMemo(
		() => filterHiddenOperatorIntervals(listIntervals, operators, filters.hiddenOperators),
		[filters.hiddenOperators, listIntervals, operators],
	)
	const canJoinFlix = !existingTicket && !options.firstClass && !options.deutschlandTicketOnly && !options.bikeCarriage
	const joined = useMemo(
		() => joinedFlixRows(operatorFilteredIntervals, canJoinFlix ? operatorTrips : []),
		[operatorFilteredIntervals, operatorTrips, canJoinFlix],
	)
	const all = useMemo(() => uniqueConnections(pickerConnectionPass(
		joined.projectedIntervals, filters, options.firstClass, punctualOf, scoreValueOf,
	)), [joined, filters, options.firstClass, punctualOf, scoreValueOf])
	const visibleSelection = joined.selectedDisplay(selected)
	const chooseRow = useCallback((row: Connection | null) => onSelect(joined.selectedOriginal(row)), [joined, onSelect])
	useEffect(() => {
		if (!operatorsLoading && selected) {
			const fresh = all.find(row => row === visibleSelection || connectionKey(row) === connectionKey(selected))
			const ready = joined.selectedOriginal(fresh ?? null)
			if (ready && flixSelectionChanged(selected, ready) && (selected.matchedFlix || ready.matchedFlix)) {
				onSelect(ready)
			}
		}
		if (selectedTrip && !operatorsLoading) {
			const paired = all.find(row => row.matchedFlix && tripKey(row.matchedFlix) === tripKey(selectedTrip))
			if (paired) chooseRow(paired)
		}
	}, [all, chooseRow, joined, onSelect, operatorsLoading, selected, selectedTrip, visibleSelection])
	/*
	 * The list's own answer to a missed change (2026-09-05 audit, 6b): the
	 * earliest train in this day's list leaving the change station after the
	 * booked one, and when that connection arrives. No request - every row here
	 * is already loaded.
	 */
	const onwardAfterMiss = (station: string, afterDeparture: string): { departure: string, arrival: string } | null =>
		earliestOnward(all, station, afterDeparture)
	const pricedAll = useMemo(() => all.filter(hasPrice), [all])
	/*
	 * The window the strip is showing as picked.
	 *
	 * The chip is labelled with a range and now filters like one. It used to keep
	 * every departure from that minute to the end of the day, which made the
	 * earliest chip change nothing at all and left the list looking untouched -
	 * "Wenn ich auf einen klicke, passiert nichts" (Play review, 1.15.0).
	 */
	const pickedWindow = useMemo(() => windowFrom(day.intervals, fromTime), [fromTime, day.intervals])
	const timeFiltered = all.filter(connection => inWindow(connection, pickedWindow))
	const list: ComparisonFilter = {
		filters, punctualOf, scoreValueOf, earliest: day.earliest, pickedWindow, passesOperatorFilter,
		comparable: comparableIn(passesOperatorFilter, usable, pickedWindow),
	}

	const firstClass = useFirstClassComparison({
		intervals: day.firstClass.intervals, list, api, options, hasBahnCard, allDeutschlandTicket, listIntervals,
		fareLadders, baseFares,
	})
	const paid = usePaidAlternative(day.paid.intervals, listIntervals, list)
	const station = useStationAlternative({
		alternative, intervals: day.alternative.intervals, origin, destination, options, allDeutschlandTicket, list,
	})
	useUpgradeBaseRequests({ existingTicket, options, all, fareContext, api, baseFares, inFlight: fareLadders.inFlight })
	const search = useUpgradeAwareSearchPrice({
		existingTicket, options, all, pricedAll, usable, scoreValueOf, pickedWindow, fareContext, loadLadder,
	})
	const listedTrips = useListedOperatorTrips(operatorTrips, operators, usable, all, joined.hiddenTrips)
	const selection = useSelectionSync({
		selected: visibleSelection, selectedTrip, existingTicket, options, all, usable, fareContext, search,
		listedTrips, operators,
		intervals: day.intervals, rawRecommended: search.rawRecommended, loadLadder, onSelect: chooseRow, onSelectTrip,
		sources: {
			options,
			compareFirstClass,
			alternative,
			firstClass: { ...day.firstClass, candidates: firstClass.candidates },
			paid: { ...day.paid, candidates: paid.candidates },
			alternativeDay: { ...day.alternative, candidates: station.candidates },
		},
	})

	/*
	 * Where the competing departures sit in the list.
	 *
	 * Price and departure are questions an operator trip can answer, so it is
	 * ranked among the DB rows on those - which is the whole point of putting it
	 * in this list rather than beside it. Duration likewise.
	 *
	 * Occupancy, waiting time and punctuality are DB data this app does not have
	 * for another operator. Ranking a trip by a figure it does not carry would
	 * be an invented position, so under those sorts the trips keep the list but
	 * follow the DB rows, under a line that says why.
	 */
	const interleaved = RANKABLE.has(sort)
	/** The row's Flexpreis once its ladder answered; the sort and the anchor read it. */
	const flexOf = (connection: Connection): number | null => flexFromLadder(ladders, connection, hasBahnCard, options.firstClass)
	/** Rows the comparison row, the paid row above or an operator row already show. */
	const shownElsewhere = anyOf(
		firstClass.shownAsComparison,
		paidRowShownAbove(selected, paid.best),
		sharedWithTrips(operators, listedTrips),
	)
	const { displayedVisible, bestMarks, merged } = buildPickerList({
		timeFiltered, all, sort, flexOf, selected: visibleSelection, shownElsewhere, usable, listedTrips, interleaved, punctualOf,
		scoreValueOf,
		existingTicket: existingTicket !== undefined,
		firstClass: options.firstClass,
		recommended: search.recommended,
		upgradeAware: search.upgradeAware,
		searchPriceOrLast: search.searchPriceOrLast,
		transferValueOf: scores.transferValueOf,
		stale: selection.stale,
		matchesSelected: selection.matchesSelected,
	})
	const hasConnections = merged.length > 0 || firstClass.best !== null || paid.best !== null || station.best !== null
	useEffect(() => {
		onAvailability?.(hasConnections)
	}, [hasConnections, onAvailability])
	useCachedLadderAdoption(api, listIntervals, options, all, loadLadder)
	useFlexpreisLadders(sort, displayedVisible, loadLadder)

	/** Every active filter as a removable chip above the list, and the Filter count. */
	const filterEntries = activeFilterEntries(filters, operators)
	const counts = pickerCounts({
		filters, filterEntries, timeFiltered, shownElsewhere, listedTrips, all, pricedAll, displayedVisible, usable,
		effectiveSearchPrice: row => search.effectiveSearchPrice(joined.selectedOriginal(row) ?? row),
		draft: filterDraft.draftFilters,
		source: {
			listIntervals, operators, operatorTrips, usable, punctualOf, scoreValueOf, canJoinFlix,
			firstClass: options.firstClass,
			shownAsComparison: firstClass.shownAsComparison,
		},
	})
	const firstClassNone = day.firstClass.intervals !== null && firstClass.best === null
	const pendingComparisons = pendingComparisonLabels({
		operatorsLoading,
		laterPending: cell.laterPending,
		dticketLoading: day.dticketLoading,
		firstClassLoading: day.firstClass.loading,
		firstClassBaseLoading: firstClass.baseFare.kind === 'loading',
		paidLoading: day.paid.loading,
		alternativeLoading: day.alternative.loading,
		alternativeStop: station.stop,
	})
	const placement = comparisonPlacement(merged, firstClass.displayed, selection.selectedListKey, search.recommended)
	const comparisonRow = (
		<FirstClassComparisonSlot
			comparison={firstClass}
			selected={selected}
			openKey={openKey}
			ladders={ladders}
			outsideDeutschlandTicketFilter={options.deutschlandTicketOnly}
			verbundHint={day.dayCoveredByDeutschlandTicket}
			delays={scores.delays}
			scoreOf={scores.scoreOf}
			placement={placement}
			setOpenKey={setOpenKey}
			onSelect={onSelect}
		/>
	)
	/** Fixed-date and filterable pickers name the day and count in their own head. */
	const hasDayHead = onEditDay !== undefined || onFilters !== undefined
	const rowContext: DbRowContext = {
		fareContext, existingTicket, sort, selected, openKey, bestMarks, flexOf, comparisonRow, onSelect: chooseRow,
		onwardAfterMiss,
		firstClass: options.firstClass,
		selectedListKey: selection.selectedListKey,
		recommended: search.recommended,
		trainNote: stationTrainNote(station),
		delays: scores.delays,
		scoreOf: scores.scoreOf,
		fastest: scores.fastest,
		comparisonAfterKey: placement.afterKey,
		onToggle: connection => setOpenKey(toggledKey(openKey, connectionKey(connection))),
		onRetryPrice: rowPriceRetry(fareLadders, baseFares, hasBahnCard),
		onLoadLadder: connection => {
			void loadLadder(connection)
		},
	}
	const classLabel = classLabelOf(options.firstClass)

	return (
		<div
			className="picker"
			aria-label={`Verbindungen am ${longDate(cell.isoDay)}`}
			aria-busy={day.loading || pendingComparisons.length > 0 || undefined}
		>
			<PickerHeading
				hideTitle={hideTitle}
				hasDayHead={hasDayHead}
				cell={cell}
				direction={direction}
				origin={origin}
				destination={destination}
				count={counts.headCount}
				classLabel={classLabel}
				firstClassCompared={firstClass.displayed !== null}
				firstClassNone={firstClassNone}
				alternative={station}
				onEditDay={onEditDay}
				editDayLabel={editDayLabel}
			/>

			<PickerControls
				existingTicket={existingTicket !== undefined}
				sortControls={{
					sort,
					primary: PRIMARY_SORTS,
					more: MORE_SORTS,
					open: sortOpen,
					filterCount: filterEntries.length,
					onOpen: () => setSortOpen(true),
					onClose: () => setSortOpen(false),
					onPick: pickSort,
					onOpenFilters: onFilters && filterDraft.openFilters,
				}}
				filterEntries={filterEntries}
				hiddenCount={counts.hiddenCount}
				cheapestNow={counts.cheapestNow}
				onFilters={onFilters}
				strip={{
					show: !existingTicket && !options.deutschlandTicketOnly,
					intervals: day.intervals,
					matching: all,
					filtered: hasActiveFilters(filters) || day.earliest !== null,
				}}
				fromTime={fromTime}
				pickedWindow={pickedWindow}
				onPickWindow={setFromTime}
			/>

			<PickerNotices
				pendingComparisons={pendingComparisons}
				firstClassFailed={day.firstClass.failed}
				onRetryFirstClass={day.firstClass.retry}
				paidFailed={day.paid.failed}
				onRetryPaid={day.paid.retry}
				alternative={station}
				alternativeFailed={day.alternative.error}
				alternativeEmpty={day.alternative.intervals !== null && station.best === null}
				onRetryAlternative={day.alternative.retry}
				partialDay={!existingTicket && cell.partial === true}
				countCaption={hasDayHead ? null : { countLabel: counts.countLabel, classLabel, firstClassNone }}
				omittedOperators={omittedOperators}
				operatorOrderNames={interleaved ? null : operatorOrderNames(listedTrips)}
				loading={day.loading}
				loadError={day.loadError}
			/>

			<PickerConnections
				hasConnections={hasConnections}
				waiting={day.needsDetail || (notBefore !== undefined && pendingComparisons.length > 0)}
				notBefore={notBefore}
				rows={{
					paid,
					station,
					openKey,
					setOpenKey,
					selected,
					firstClass: options.firstClass,
					anyDeutschlandTicket: day.anyDeutschlandTicket,
					namedPrice: completePrice(search.recommended?.cheapest ?? null),
					selectedKey: selection.selectedKey,
				}}
				comparisonFirst={placement.afterKey === null}
				merged={merged}
				rowContext={rowContext}
				operators={operators}
				dbCheapest={counts.dbCheapest}
				selectedTripKey={selectedTrip ? tripKey(selectedTrip) : null}
				onSelectTrip={onSelectTrip}
			/>

			<PickerFooter
				footer={existingTicket ? null : {
					watched,
					offerWatch,
					onWatch: () => onWatchDay(cell.isoDay),
					shopLink: dayShopLink(origin, destination, cell.isoDay, options, {
						ownsDeutschlandTicket: allDeutschlandTicket,
					}),
				}}
				operators={operators}
				onFilters={onFilters}
				filterDraft={filterDraft}
				draftCount={counts.draftCount}
			/>
		</div>
	)
}
