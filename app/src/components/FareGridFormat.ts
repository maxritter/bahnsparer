import { OCCUPANCY_ATTRIBUTIVE } from '../lib/filters.js'
import type { OperatorTrip } from '../lib/operators.js'
import type { CalendarCell } from '../lib/types.js'

/** Pure labels and decisions behind the fare grid's cells. */

export const DASH = '\u2013'
export const ELLIPSIS = '\u2026'
export const SELECTED_SUFFIX = ', ausgew\u00e4hlt'
export const MARKED_SUFFIX = ', dein Reisetag'

/** The calendar facts a cell's label names. */
export type DayFacts = {
	dayOfMonth: number
	month: string
	weekday: string
}

export const shortOperator = (name: string): string => {
	const words = name.trim().split(/\s+/).filter(Boolean)
	const first = words[0] ?? 'Bahn'
	if (/^[A-Z0-9\u00c0-\u00de]{2,5}$/.test(first)) {
		return first
	}
	if (words.length > 1) {
		return words.map(word => word[0]).join('').slice(0, 4)
	}
	return first.slice(0, 4)
}

/** `text` when `condition` holds, otherwise nothing - one optional label clause. */
export const when = (condition: boolean | undefined, text: string): string => condition ? text : ''

export const cellClasses = ({ cell, hasPrice, hidePrice, cheapest, marked, selected, blocked }: {
	cell: CalendarCell
	hasPrice: boolean
	hidePrice: boolean
	cheapest: boolean
	marked: boolean
	selected: boolean
	blocked: boolean
}): string | undefined => {
	const showsFare = !hidePrice && hasPrice
	const classes = [
		when(!hasPrice, 'is-empty'),
		when(!hidePrice && cheapest, 'is-cheapest'),
		when(cell.resolved, 'is-resolved'),
		when(cell.past, 'is-past'),
		when(cell.skipped, 'is-skipped'),
		// An outline rather than a fill, so it can sit on top of the cheapest
		// day's green wash and the dear band alike without fighting either. The
		// named day and the cheapest day are frequently NOT the same cell, and
		// the whole point of the neighbours is showing when they differ.
		when(marked, 'is-marked'),
		// A stronger ring than the named-day mark: selection stays obvious without
		// erasing the fare tier or the cheapest day's green treatment underneath.
		when(selected, 'is-selected'),
		when(blocked, 'is-blocked'),
		showsFare && cell.priceTier ? `is-${cell.priceTier}` : '',
	].filter(Boolean).join(' ')
	return classes || undefined
}

const unknownStatus = (cell: CalendarCell): string => {
	if (cell.failed) {
		return 'Laden fehlgeschlagen'
	}
	if (cell.pending) {
		return 'Wird geladen'
	}
	return cell.resolved ? 'Kein Preis' : 'Nicht geladen'
}

export const unpricedLabel = (cell: CalendarCell, day: DayFacts, detailedStatus: boolean): string | undefined => {
	if (detailedStatus && !cell.past) {
		return `${day.dayOfMonth}. ${day.month}, ${unknownStatus(cell)}`
	}
	if (cell.fromNow) {
		return `Heute, ${day.dayOfMonth}. ${day.month}, ab jetzt, keine buchbare Verbindung mehr`
	}
	return undefined
}

/** Not answered yet: neither resolved, nor in the past, nor ruled out. */
const isUnansweredDay = (cell: CalendarCell): boolean =>
	!cell.resolved && !cell.past && !cell.skipped

export const isStillLoading = (cell: CalendarCell, readOnly: boolean): boolean =>
	cell.pending === true || (readOnly && isUnansweredDay(cell))

export const showsOpenMeta = (cell: CalendarCell, detailedStatus: boolean): boolean =>
	detailedStatus && !cell.past && !cell.pending && !cell.resolved

export const priceClassFor = (euros: string): string => {
	// "133 99" is wider than a phone's seventh of the screen at the fare size and
	// was clipped on both sides (Pixel 7a, 2026-09-29); longer figures step down.
	if (euros.length >= 4) {
		return 'fare-price is-longer'
	}
	return euros.length === 3 ? 'fare-price is-long' : 'fare-price'
}

// "bei FlixTrain, faehrt als DB Regio + FlixTrain" - the same two facts the
// day list states, in the same order, so the two screens name one fare alike.
export const soldByText = (seller: string, operator: string): string =>
	operator === seller ? `bei ${seller}` : `bei ${seller}, f\u00e4hrt als ${operator}`

const nativePriceText = (winner: OperatorTrip | undefined): string =>
	winner?.originalPrice ? `, ${winner.originalPrice.amount} ${winner.originalPrice.currency}` : ''

// Only the two exceptions are marked, and that is a signal-to-noise decision
// rather than a shortcut. A mark on every cell of a seven-column grid is
// texture, not information: the traveller looking for an EMPTY train already
// has the occupancy filter, which reprices the whole grid for free, while
// nothing at all warns the one about to book a full train or a Baustellentag.
//
// `undefined` (a day restored from a summary written before these existed)
// deliberately marks nothing - a missing mark must never read as an all-clear,
// which is why neither comparison treats it as a value.
const busyText = (cell: CalendarCell, winner: OperatorTrip | undefined): string => {
	if (winner || typeof cell.occupancy !== 'number' || cell.occupancy < 3) {
		return ''
	}
	return `, ${OCCUPANCY_ATTRIBUTIVE[cell.occupancy]} Auslastung erwartet`
}

// HOCH only. A NIEDRIG notice rides on every connection of a Bauarbeiten
// weekend and would flag the entire month.
const isDisrupted = (cell: CalendarCell, winner: OperatorTrip | undefined): boolean =>
	!winner && cell.disruption === 'HOCH'

/** The spoken name of a tappable priced day, in the day list's order of facts. */
export const pricedCellLabel = ({
	cell, day, euros, cents, winner, soldBy, approximate, marked, selected, cheapest, direct, action,
}: {
	cell: CalendarCell
	day: DayFacts
	euros: string
	cents: string
	winner: OperatorTrip | undefined
	soldBy: string
	approximate: boolean
	marked: boolean
	selected: boolean
	cheapest: boolean
	direct: boolean
	action: string
}): string => [
	when(cell.fromNow, 'Heute, '),
	`${day.dayOfMonth}. ${day.month}, `,
	when(approximate, 'etwa '),
	`${euros},${cents} Euro`,
	nativePriceText(winner),
	when(winner !== undefined, ` ${soldBy}`),
	when(cell.fromNow, ', ab jetzt'),
	when(marked, MARKED_SUFFIX),
	when(selected, SELECTED_SUFFIX),
	when(cheapest, ', g\u00fcnstigster Tag'),
	when(direct, ', direkt'),
	busyText(cell, winner),
	when(isDisrupted(cell, winner), ', St\u00f6rung gemeldet'),
	when(!winner && cell.partial, ', Preis nur f\u00fcr einen Teil der Strecke'),
	action,
].join('')
