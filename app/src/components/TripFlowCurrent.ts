import { useCallback, useState } from 'react'
import { filterConnections } from '../lib/filters.js'
import type { OperatorTrip } from '../lib/operators.js'
import type { CalendarCell, Connection } from '../lib/types.js'
import type { TripChoices } from './TripFlowChoices.js'
import type { ChoiceRules } from './TripFlowRevalidate.js'
import { cellOn } from './TripFlowDays.js'
import type { FlowLeg, FlowStepRef } from './TripFlowTypes.js'

/** A fixed date whose day has neither a fare nor a reason to wait for one. */
export const isFixedDayUnavailable = (
	kind: FlowStepRef['kind'],
	leg: FlowLeg | undefined,
	cell: CalendarCell | undefined,
	providerFare: OperatorTrip | null,
): boolean => {
	if (kind !== 'zug' || leg?.namedDay === undefined) {
		return false
	}
	if (cell === undefined || cell.past || providerFare !== null) {
		return false
	}
	return typeof cell.price !== 'number' && cell.fareUnavailable !== true && cell.fromCache !== true
}

/** Whether the Zug step has something to list for this day. */
export const isPickerReady = (cell: CalendarCell | undefined, providerFare: OperatorTrip | null): cell is CalendarCell => {
	if (cell === undefined || cell.past) {
		return false
	}
	if (typeof cell.price === 'number' || providerFare !== null) {
		return true
	}
	return cell.fromCache === true || cell.fareUnavailable === true
}

const departsBefore = (departure: string, earliest: number | null): boolean =>
	earliest !== null && new Date(departure).getTime() < earliest

/**
 * The day has a fare but no train this leg may take, judged from the calendar
 * cell alone.
 */
export const isStuckInCalendar = (
	leg: FlowLeg | undefined,
	cell: CalendarCell | undefined,
	providerFare: OperatorTrip | null,
	earliest: number | null,
	rules: ChoiceRules,
): boolean => {
	if (leg === undefined || cell === undefined || providerFare !== null) {
		return false
	}
	// A cached day has prices but no trains until its one request lands;
	// judging it now would call every restored day unbookable. A
	// fareUnavailable day still opens its trains in the picker.
	if (cell.fromCache === true || cell.fareUnavailable === true) {
		return false
	}
	if (typeof cell.price !== 'number') {
		return true
	}
	return filterConnections(
		rules.visibleIntervals(cell.intervals ?? []), rules.filters, rules.firstClass, rules.punctualOf,
	).every(connection => departsBefore(connection.departure, earliest))
}

export interface PickerAvailability {
	key: string
	available: boolean
}

/**
 * The picker's own verdict once it reports one. It also knows refreshed days
 * and separately loaded provider, D-Ticket and class comparisons, which are
 * absent from the calendar cell.
 */
export const isStuck = ({ availability, pickerKey, choice, earliest, stuckInCalendar }: {
	availability: PickerAvailability | null
	pickerKey: string
	choice: Connection | OperatorTrip | undefined
	earliest: number | null
	stuckInCalendar: boolean
}): boolean => {
	if (earliest === null || availability?.key !== pickerKey) {
		return stuckInCalendar
	}
	if (!availability.available || !choice) {
		return true
	}
	return departsBefore(choice.departure, earliest)
}

/** What the picker last said about the day on screen, keyed to that day. */
export const usePickerAvailability = (pickerKey: string) => {
	const [availability, setAvailability] = useState<PickerAvailability | null>(null)
	const onAvailability = useCallback((available: boolean): void => {
		setAvailability(previous => (previous?.key === pickerKey && previous.available === available
			? previous
			: { key: pickerKey, available }))
	}, [pickerKey])
	return { availability, onAvailability }
}

/** The leg, day and fares the step on screen is about. */
export const currentStepOf = (
	current: FlowStepRef,
	legs: FlowLeg[],
	choices: Pick<TripChoices, 'chosen' | 'chosenTrip' | 'dayOf'>,
) => {
	const leg = current.kind === 'summary' ? undefined : legs[current.legIndex]
	const day = leg ? choices.dayOf(leg.key) : undefined
	const providerFare = leg && day ? leg.operatorFares?.[day] ?? null : null
	/**
	 * The day has a fare but no train this leg may take.
	 *
	 * The case that makes it real: an overnight outbound arrives on the NEXT day,
	 * so a return dated that same day passes the day rule while every one of its
	 * departures is still before the traveller lands. Advancing then priced a
	 * trip nobody can take, and the summary fell back to a whole-day booking link
	 * for it. It also covers a day whose every connection a filter excluded.
	 */
	const notBefore = leg?.key === 'inbound'
		? (choices.chosen.outbound?.arrival ?? choices.chosenTrip.outbound?.arrival)
		: undefined
	return {
		leg,
		day,
		cell: leg ? cellOn(leg, day) : undefined,
		providerFare,
		notBefore,
		earliest: notBefore === undefined ? null : new Date(notBefore).getTime(),
		pickerKey: `${leg?.key}-${day}-${notBefore ?? ''}`,
		choice: leg ? choices.chosen[leg.key] ?? choices.chosenTrip[leg.key] : undefined,
	}
}
