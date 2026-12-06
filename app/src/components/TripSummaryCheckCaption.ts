import type { ReactNode } from 'react'
import { RUNNING } from './TripSummaryCheckRow.js'

type CheckKind = 'idle' | 'loading' | 'none' | 'ready' | 'error'

const present = <T,>(value: T | null | false | undefined): value is T =>
	value !== null && value !== false && value !== undefined

/** The answer kinds of the checks that apply; a check that does not apply is null. */
export const applicableKinds = (kinds: Array<CheckKind | null>): CheckKind[] => kinds.filter(present)

export const answeredCount = (kinds: CheckKind[]): number =>
	kinds.filter(kind => kind !== 'idle' && kind !== 'loading').length

export interface CheckGroupSummary {
	line: ReactNode
	open: boolean
}

/*
 * The direction's one line (15a): which checks found money, which found
 * something DB cannot offer, which failed, and how many had nothing. A
 * closed group must never read "kein Vorteil" over a row the traveller
 * needs - a seat only a provider sells, a ticket only a shop prices, or a
 * check with a retry (Pixel 7a, 2026-09-18: "DB nicht verfuegbar, ab ca.
 * 3,04 EUR ueber CD" sat under "2 geprueft - kein Vorteil").
 */
export const checkGroupSummary = ({ kinds, hits, offers }: {
	kinds: CheckKind[]
	hits: Array<string | null | false>
	offers: Array<string | null | false>
}): CheckGroupSummary => {
	const hitNames = hits.filter(present)
	const offerNotes = offers.filter(present)
	const failedChecks = kinds.filter(kind => kind === 'error').length
	const open = hitNames.length > 0 || offerNotes.length > 0 || failedChecks > 0
	if (answeredCount(kinds) < kinds.length) {
		return { line: RUNNING, open }
	}
	const quietChecks = Math.max(0, kinds.length - hitNames.length - offerNotes.length - failedChecks)
	const parts = [
		...(hitNames.length > 0 ? [hitNames.join(', ')] : []),
		...offerNotes,
		...(failedChecks > 0 ? [`${failedChecks} nicht gepr\u00fcft`] : []),
	]
	if (parts.length === 0) {
		return { line: `${kinds.length} gepr\u00fcft \u00b7 kein Vorteil`, open }
	}
	const quiet = quietChecks > 0 ? [`${quietChecks} ohne Vorteil`] : []
	return { line: [...parts, ...quiet].join(' \u00b7 '), open }
}
