import { type SubmitEvent, useEffect, useRef, useState } from 'react'
import type { FareFilters, Watch, WatchConfig } from '../lib/types.js'

/** `card` opens the card and nothing inside it: a watch just made from a journey. */
export type WatchPanel = 'results' | 'filters' | 'card'

type Patch = (id: string, part: Partial<WatchConfig>) => void

const LIMIT_PATTERN = /^\d+(?:[.,]\d{1,2})?$/

/** The limit as typed: null to clear it, a number, or the error to show. */
const parseLimit = (draft: string): { threshold: number | null } | { error: string } => {
	const value = draft.trim()
	if (value === '') {
		return { threshold: null }
	}
	if (!LIMIT_PATTERN.test(value)) {
		return { error: 'Gib einen Preis mit h\u00f6chstens zwei Nachkommastellen ein.' }
	}
	const threshold = Number(value.replace(',', '.'))
	if (!Number.isFinite(threshold) || threshold <= 0) {
		return { error: 'Das Preislimit muss gr\u00f6\u00dfer als 0 \u20ac sein.' }
	}
	return { threshold }
}

/** The inline editor for a watch's price limit. */
export const useLimitEditor = (watch: Watch, onPatch: Patch) => {
	const [editing, setEditing] = useState(false)
	const [draft, setDraft] = useState('')
	const [error, setError] = useState<string | null>(null)

	const start = (): void => {
		setDraft(watch.threshold === null ? '' : String(watch.threshold))
		setError(null)
		setEditing(true)
	}
	const cancel = (): void => {
		setEditing(false)
		setError(null)
	}
	const change = (value: string): void => {
		setDraft(value)
		setError(null)
	}
	const save = (event: SubmitEvent<HTMLFormElement>): void => {
		event.preventDefault()
		const parsed = parseLimit(draft)
		if ('error' in parsed) {
			setError(parsed.error)
			return
		}
		onPatch(watch.id, { threshold: parsed.threshold })
		cancel()
	}
	return { editing, draft, error, start, cancel, change, save }
}

export type LimitEditor = ReturnType<typeof useLimitEditor>

/**
 * Which parts of a card are open, and the scroll that brings an arriving
 * target into view.
 */
export const useWatchCardPanels = ({ watch, markedDay, openPanel, openNonce }: {
	watch: Watch
	markedDay: string | null | undefined
	openPanel: WatchPanel | null | undefined
	openNonce: number | undefined
}) => {
	const [open, setOpen] = useState(false)
	const [resultsOpen, setResultsOpen] = useState(false)
	const [pickedDay, setPickedDay] = useState<string | null>(null)
	const [filterSheet, setFilterSheet] = useState<'edit' | 'clone' | null>(null)
	const [filterDraft, setFilterDraft] = useState<FareFilters>(watch.filters)
	const card = useRef<HTMLElement | null>(null)
	const panel = useRef<HTMLDivElement | null>(null)
	const arriving = useRef<'card' | 'results' | null>(null)

	// A card told to open opens itself and brings the right thing into view:
	// the found line after an alert, the filter sheet after a clone. That is the
	// whole of the notification hand-off - the alert names a watch and a day.
	useEffect(() => {
		if (!openPanel) {
			return
		}
		setOpen(true)
		arriving.current = 'card'
		if (openPanel === 'filters') {
			setFilterDraft(watch.filters)
			setFilterSheet('clone')
		} else if (openPanel === 'results') {
			setPickedDay(markedDay ?? null)
			setResultsOpen(true)
		}
		// The filters are the watch's own; the effect answers an instruction, not
		// a filter change.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [openPanel, openNonce])

	// Runs after the target has actually rendered, which is the only moment it
	// can be scrolled to. Guarded rather than assumed: jsdom has no scrollIntoView.
	useEffect(() => {
		if (!arriving.current) {
			return
		}
		const target = arriving.current === 'results' ? panel.current ?? card.current : card.current
		arriving.current = null
		if (typeof target?.scrollIntoView === 'function') {
			target.scrollIntoView({ block: 'start', behavior: 'smooth' })
		}
	}, [open, resultsOpen, pickedDay])

	const pickDay = (isoDay: string): void => {
		setPickedDay(isoDay)
		setResultsOpen(true)
		arriving.current = 'results'
	}
	const openFilters = (): void => {
		setFilterDraft(watch.filters)
		setFilterSheet('edit')
	}

	return {
		open, setOpen, resultsOpen, setResultsOpen, pickedDay, pickDay,
		filterSheet, setFilterSheet, filterDraft, setFilterDraft, openFilters,
		card, panel,
	}
}

export type WatchCardPanels = ReturnType<typeof useWatchCardPanels>
