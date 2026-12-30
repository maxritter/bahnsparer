import { noFilters, type FareFilters } from '../lib/types.js'
import type { OperatorProvider } from '../lib/operators.js'
import { activeFilterEntries } from './FilterBar.js'
import { useFilterDraft } from './ConnectionPickerFilterDraft.js'
import { ActiveFilterChips, FilterSheets } from './ConnectionPickerSections.js'
import { SlidersIcon } from './Icons.js'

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
	const entries = activeFilterEntries(filters, operators)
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
					onReset={() => onFilters(noFilters())}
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
				onReset={() => draft.setDraftFilters(noFilters())}
				onClose={draft.closeFilters}
				onApply={draft.applyFilters}
				onKeepDraft={draft.keepDraft}
				onDiscard={draft.discardFilters}
			/>
		</div>
	)
}
