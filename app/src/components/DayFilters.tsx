import { noFilters, type FareFilters } from '../lib/types.js'
import type { OperatorProvider } from '../lib/operators.js'
import { activeFilterEntries } from './FilterBar.js'
import { useFilterDraft } from './ConnectionPickerFilterDraft.js'
import { ActiveFilterChips, FilterSheets } from './ConnectionPickerSections.js'
import { SlidersIcon } from './Icons.js'

/** Resets only the filters the Tag step owns, preserving delay-table limits for Zug. */
const resetCalendarFilters = (current: FareFilters): FareFilters => ({
	...noFilters(),
	minScore: current.minScore,
	minPunctualPercent: current.minPunctualPercent,
})

/**
 * The Tag step's filter row: the Zug step's trigger and removable chips above
 * the calendar. Applying changes the shared filters, so the calendar and the
 * list recompute from the loaded intervals at once - no request is made.
 */
export const DayFilters = ({ filters, operators, onFilters }: {
	filters: FareFilters
	operators: OperatorProvider[]
	onFilters: (next: FareFilters) => void
}) => {
	const draft = useFilterDraft(filters, onFilters)
	const entries = activeFilterEntries(filters, operators, { calendarOnly: true })
	return (
		<div className="day-filters">
			<button
				type="button"
				className="filter-open"
				aria-label={entries.length > 0 ? `Filter (${entries.length})` : 'Filter'}
				aria-haspopup="dialog"
				onClick={draft.openFilters}
			>
				<SlidersIcon />
				<span>Filter</span>
				{entries.length > 0 && <span className="filter-count num" aria-hidden="true">{entries.length}</span>}
			</button>
			{entries.length > 0 && (
				<ActiveFilterChips
					entries={entries}
					cheapestNow={null}
					onFilters={onFilters}
					onReset={() => onFilters(resetCalendarFilters(filters))}
				/>
			)}
			<FilterSheets
				draft={draft.draftFilters}
				operators={operators}
				valid={draft.draftFiltersValid}
				askDiscard={draft.askDiscardFilters}
				calendarOnly
				applyLabel="Anwenden"
				onChange={draft.setDraftFilters}
				onValidityChange={draft.setDraftFiltersValid}
				onReset={() => draft.setDraftFilters(resetCalendarFilters(draft.draftFilters ?? filters))}
				onClose={draft.closeFilters}
				onApply={draft.applyFilters}
				onKeepDraft={draft.keepDraft}
				onDiscard={draft.discardFilters}
			/>
		</div>
	)
}
