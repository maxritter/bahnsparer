import type { ReactNode } from 'react'
import { DayResults } from './DayResults.js'
import { ALL_WEEKDAYS, todayInBerlin, weekdayIndex } from '../lib/calendar.js'
import type { ComparisonRange } from '../lib/day-view.js'
import type { DayViewPreference } from '../lib/settings.js'
import type { OperatorProvider } from '../lib/operators.js'
import type { FareFilters, FareOptions } from '../lib/types.js'
import type { ComparisonLoadStatus } from './useDayComparison.js'
import type { TripChoices } from './TripFlowChoices.js'
import type { FlowLeg, LegKey } from './TripFlowTypes.js'

/** The days the Tag step compares: the leg's own range, or its open cells. */
export const rangeOf = (leg: FlowLeg | undefined): ComparisonRange => {
	if (leg?.range) {
		return leg.range
	}
	const open = leg?.cells.filter(cell => !cell.past) ?? []
	return {
		from: open[0]?.isoDay ?? todayInBerlin(),
		until: open.at(-1)?.isoDay ?? todayInBerlin(),
	}
}

const directionOf = (roundTrip: boolean, key: LegKey): string | null => {
	if (!roundTrip) {
		return null
	}
	return key === 'outbound' ? 'Hinfahrt' : 'R\u00fcckfahrt'
}

/** The second station's name on this leg's far end, if the traveller named one. */
const alternativeNameOf = (leg: FlowLeg): string | null => {
	if (!leg.alternative) {
		return null
	}
	return leg.key === 'inbound' ? leg.alternative.origin.name : leg.alternative.destination.name
}

export interface DayStepProps {
	leg: FlowLeg
	currentDay: string | undefined
	roundTrip: boolean
	choices: TripChoices
	view: DayViewPreference
	onView: (view: DayViewPreference) => void
	options: FareOptions
	operators: OperatorProvider[]
	watchOffer: ReactNode | undefined
	onDayWeekdays: ((leg: LegKey, weekdays: readonly number[]) => void) | undefined
	onLoadDays: ((leg: LegKey, until: string, minDay?: string) => Promise<void>) | undefined
	dayLoadStatus: Partial<Record<LegKey, ComparisonLoadStatus>> | undefined
	dayLoadBusy: boolean
	dayHorizon: string | null
	filters?: FareFilters
	onFilters?: ((next: FareFilters) => void) | undefined
}

/** The Tag question for one leg: its calendar or list of days. */
export const DayStep = ({
	leg, currentDay, roundTrip, choices, view, onView, options, operators, watchOffer,
	onDayWeekdays, onLoadDays, dayLoadStatus, dayLoadBusy, dayHorizon, filters, onFilters,
}: DayStepProps) => {
	const loadStatus = dayLoadStatus?.[leg.key]
	const onWeekdays = (weekdays: readonly number[]): void => {
		if (currentDay && !weekdays.includes(weekdayIndex(currentDay))) {
			choices.dropDay(leg.key)
		}
		onDayWeekdays?.(leg.key, weekdays)
	}
	return (
		<DayResults
			origin={leg.origin.name}
			destination={leg.destination.name}
			direction={directionOf(roundTrip, leg.key)}
			range={rangeOf(leg)}
			cells={leg.cells}
			alternative={alternativeNameOf(leg)}
			view={view}
			onView={onView}
			weekdays={leg.weekdays ?? ALL_WEEKDAYS}
			onWeekdays={onWeekdays}
			{...(onLoadDays ? { onLoad: (until: string, minDay?: string) => onLoadDays(leg.key, until, minDay) } : {})}
			horizon={dayHorizon}
			busy={dayLoadBusy}
			{...(loadStatus ? { loadStatus } : {})}
			{...(leg.operatorFares ? { operatorFares: leg.operatorFares } : {})}
			day={currentDay}
			{...(leg.key === 'inbound' && choices.outboundDay ? { minDay: choices.outboundDay } : {})}
			options={options}
			operators={operators}
			{...(filters && onFilters ? { filters, onFilters } : {})}
			onPickDay={isoDay => choices.chooseDay(leg.key, isoDay)}
			// Side by side the offer stays in the calendar column; on a
			// phone it follows the primary action below (2026-09, 9b).
			{...(watchOffer ? { watchOffer } : {})}
		/>
	)
}
