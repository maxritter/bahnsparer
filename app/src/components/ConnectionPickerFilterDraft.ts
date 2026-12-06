import { useState } from 'react'
import type { FareFilters } from '../lib/types.js'

export interface FilterDraft {
	draftFilters: FareFilters | null
	setDraftFilters: (next: FareFilters | null) => void
	draftFiltersValid: boolean
	setDraftFiltersValid: (valid: boolean) => void
	askDiscardFilters: boolean
	keepDraft: () => void
	openFilters: () => void
	closeFilters: () => void
	discardFilters: () => void
	applyFilters: () => void
}

/**
 * The filter sheet's own copy of the filters (2026-08 design). The list
 * changes when "n Verbindungen zeigen" is tapped, not on every keystroke,
 * and the count in that button is what the draft would show - so closing
 * the sheet any other way throws the draft away.
 */
export const useFilterDraft = (
	filters: FareFilters,
	onFilters: ((next: FareFilters) => void) | undefined,
): FilterDraft => {
	const [draftFilters, setDraftFilters] = useState<FareFilters | null>(null)
	const [draftFiltersValid, setDraftFiltersValid] = useState(true)
	// The X on a changed draft asks first (Max, 2026-09-08, same as the
	// Reisende sheet): the footer's "N Verbindungen zeigen" is easy to miss.
	const [askDiscardFilters, setAskDiscardFilters] = useState(false)
	const filtersChanged = draftFilters !== null && JSON.stringify(draftFilters) !== JSON.stringify(filters)

	const openFilters = (): void => {
		setDraftFiltersValid(true)
		setDraftFilters(filters)
	}
	const closeFilters = (): void => {
		if (filtersChanged) {
			setAskDiscardFilters(true)
		} else {
			setDraftFilters(null)
		}
	}
	const discardFilters = (): void => {
		setAskDiscardFilters(false)
		setDraftFilters(null)
	}
	const applyFilters = (): void => {
		if (!draftFiltersValid) {
			return
		}
		if (draftFilters && onFilters) {
			onFilters(draftFilters)
		}
		setDraftFilters(null)
		setAskDiscardFilters(false)
	}

	return {
		draftFilters,
		setDraftFilters,
		draftFiltersValid,
		setDraftFiltersValid,
		askDiscardFilters,
		keepDraft: () => setAskDiscardFilters(false),
		openFilters,
		closeFilters,
		discardFilters,
		applyFilters,
	}
}
