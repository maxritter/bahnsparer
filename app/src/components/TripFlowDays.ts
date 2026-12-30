import type { OperatorTrip } from '../lib/operators.js'
import type { CalendarCell } from '../lib/types.js'
import type { FlowLeg, LegKey } from './TripFlowTypes.js'

/** A day the traveller may still travel on: neither gone nor left out. */
const isOpenDay = (cell: CalendarCell): boolean => !cell.past && !cell.skipped

/** A complete provider fare replaces a partial, missing or dearer DB price. */
const providerWins = (cell: CalendarCell, provider: OperatorTrip | undefined): provider is OperatorTrip => {
	if (provider === undefined) {
		return false
	}
	return cell.partial === true || typeof cell.price !== 'number' || provider.price < cell.price
}

/** Whether a day may be the leg's default: open, complete, not too early. */
const isCandidateDay = (cell: CalendarCell, hasProvider: boolean, minDay: string | undefined): boolean => {
	if (!isOpenDay(cell) || (!hasProvider && cell.partial)) {
		return false
	}
	return minDay === undefined || cell.isoDay >= minDay
}

/** The cheapest priced day of a leg, ignoring days it may not use. */
export const cheapestDay = (
	cells: CalendarCell[],
	providerFares: Partial<Record<string, OperatorTrip>> = {},
	minDay?: string,
): string | undefined => {
	let best: { isoDay: string, price: number } | null = null
	for (const cell of cells) {
		const provider = providerFares[cell.isoDay]
		const price = providerWins(cell, provider) ? provider.price : cell.price
		if (!isCandidateDay(cell, provider !== undefined, minDay) || typeof price !== 'number') {
			continue
		}
		if (best === null || price < best.price) {
			best = { isoDay: cell.isoDay, price }
		}
	}
	return best?.isoDay
}

export const cellsWithProviderFares = (leg: FlowLeg): CalendarCell[] => leg.cells.map(cell => {
	const provider = leg.operatorFares?.[cell.isoDay]
	if (!isOpenDay(cell) || !providerWins(cell, provider)) {
		return cell
	}
	return {
		...cell,
		price: provider.price,
		partial: false,
		durationMs: provider.durationMs,
		changes: provider.changes,
	}
})

export const cellOn = (leg: FlowLeg, isoDay: string | undefined): CalendarCell | undefined =>
	leg.cells.find(candidate => candidate.isoDay === isoDay)

type PickedDays = Partial<Record<LegKey, string>>

/** Whether a day can stay picked: open, unblocked, and priced or loadable in the picker. */
export const isAvailableDay = (cell: CalendarCell, provider: OperatorTrip | undefined): boolean =>
	isOpenDay(cell) && !cell.blocked && (
		typeof cell.price === 'number'
		|| provider !== undefined
		|| cell.fromCache === true
		|| cell.fareUnavailable === true
	)

export const validPickedDay = (leg: FlowLeg, pickedDay: PickedDays): string | undefined => {
	const picked = pickedDay[leg.key]
	if (picked === undefined) {
		return undefined
	}
	const cell = leg.cells.find(candidate => candidate.isoDay === picked)
	return cell !== undefined && isAvailableDay(cell, leg.operatorFares?.[picked]) ? picked : undefined
}

const notBefore = (day: string | undefined, earliest: string | undefined): string | undefined =>
	day !== undefined && (earliest === undefined || day >= earliest) ? day : undefined

/** The travel day of each leg: the traveller's pick, a fixed date, or the cheapest. */
export const legDays = (
	legs: FlowLeg[],
	pickedDay: PickedDays,
): { outboundDay: string | undefined, inboundDay: string | undefined } => {
	const outbound = legs[0]
	const outboundDay = validPickedDay(outbound, pickedDay) ?? outbound.namedDay ?? cheapestDay(
		outbound.cells, outbound.operatorFares,
	)
	const inbound = legs[1]
	if (inbound === undefined) {
		return { outboundDay, inboundDay: undefined }
	}
	const inboundDay = notBefore(validPickedDay(inbound, pickedDay), outboundDay)
		?? inbound.namedDay
		// Never before the outbound leaves: the default has to obey the same rule
		// the grid enforces one step later, or the summary opens on an impossible
		// trip.
		?? cheapestDay(inbound.cells, inbound.operatorFares, outboundDay)
	return { outboundDay, inboundDay }
}

/** The record without one leg's entry. */
export const withoutKey = <T>(current: Partial<Record<LegKey, T>>, key: LegKey): Partial<Record<LegKey, T>> => {
	const next = { ...current }
	delete next[key]
	return next
}

/**
 * The record without one leg's entry, and without the return's when the
 * outbound changes: the return's choice was made for a day that may no longer
 * be the return's day, so it goes with it.
 */
export const withoutLeg = <T>(current: Partial<Record<LegKey, T>>, key: LegKey): Partial<Record<LegKey, T>> => {
	const next = withoutKey(current, key)
	if (key === 'outbound') {
		delete next.inbound
	}
	return next
}
