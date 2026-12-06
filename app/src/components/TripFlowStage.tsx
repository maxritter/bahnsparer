import { shortDate } from '../lib/labels.js'
import { InfoIcon } from './Icons.js'
import { DayStep, type DayStepProps } from './TripFlowDayStep.js'
import { TrainStep, type TrainStepProps } from './TripFlowTrainStep.js'
import type { FlowStepRef } from './TripFlowTypes.js'

/** One leg's Tag and Zug questions, side by side or one at a time. */
export const LegScreen = ({ showsDay, showsTrains, combined, day, trains }: {
	showsDay: boolean
	showsTrains: boolean
	combined: boolean
	day: DayStepProps
	trains: TrainStepProps
}) => (
	<div className={combined ? 'flow-wide' : undefined}>
		{showsDay && (
			<div className="flow-wide-day">
				<DayStep {...day} />
			</div>
		)}

		{showsTrains && (
			<div className="flow-wide-trains">
				<TrainStep {...trains} />
			</div>
		)}
	</div>
)

export const StuckNotice = ({ inbound }: { inbound: boolean }) => (
	<p className="notice is-warn">
		<InfoIcon />
		Keine passende Verbindung
		{inbound ? ' nach der Ankunft der Hinfahrt' : ' mit diesen Filtern'}.
		Anderen Tag w&auml;hlen.
	</p>
)

/*
 * Outside the card on purpose: a sticky element cannot leave its containing
 * block, and when the card began near the fold the button was pinned to the
 * card's top edge and hidden behind the tab bar (320 px, 200 % text). As a
 * sibling, the scrolling column bounds it.
 *
 * Forward only (2026-09-05 audit, 1b/2b): the step rail over the tab is
 * the way back, so the bar carries one action and the summary none.
 */
export const TripNav = ({ label, disabled, onForward }: {
	label: string
	disabled: boolean
	onForward: () => void
}) => (
	<div className="trip-nav">
		<button
			type="button"
			className="book"
			// Without a day there is nothing to carry forward. A stuck day
			// still opens its Zug step to explain the empty result, but
			// cannot carry an impossible trip into the summary.
			disabled={disabled}
			onClick={onForward}
		>
			{label}
		</button>
	</div>
)

/** The forward action's words for the step on screen. */
export const forwardLabelOf = ({ current, next, combined, currentDay }: {
	current: FlowStepRef
	next: FlowStepRef
	combined: boolean
	currentDay: string | undefined
}): string => {
	if (current.kind === 'day' && !combined) {
		return currentDay === undefined
			? 'W\u00e4hle einen Reisetag'
			: `Verbindungen am ${shortDate(currentDay)} zeigen`
	}
	if (next.kind === 'summary' || next.legIndex === current.legIndex) {
		return 'Weiter zur \u00dcbersicht'
	}
	return 'Weiter zur R\u00fcckfahrt'
}
