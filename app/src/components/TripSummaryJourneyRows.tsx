import type { ReactNode } from 'react'
import type { CompletedOperatorJourney } from '../lib/completed-operator-journey.js'
import type { RescueResult } from '../lib/rescue.js'
import type { FareOptions } from '../lib/types.js'
import type { Async } from './TripPanels.js'
import { CheckRow, MissedNext, RUNNING, retryAction } from './TripSummaryCheckRow.js'
import type { RiskyTransfer } from './TripSummaryLegCheckInputs.js'
import { OperatorJourneyPanel } from './TripSummaryOperatorJourney.js'
import { FAILED_RESULT, LABELS, RETRY_LABEL, isPending, type SummaryLeg } from './TripSummaryShared.js'

type Completion = Async<CompletedOperatorJourney[]>
type Missed = Async<RescueResult>

const completionAnswer = (completion: Completion): string => {
	if (completion.kind === 'error') {
		return FAILED_RESULT
	}
	if (completion.kind !== 'ready') {
		return 'keine passende Bahnverbindung'
	}
	const count = completion.value.length
	return `${count} ${count === 1 ? 'Gesamtreise' : 'Gesamtreisen'}`
}

const completionResult = (completion: Completion): ReactNode =>
	isPending(completion) ? RUNNING : completionAnswer(completion)

/** The DB feeders around a chosen operator trip that does not run between the leg's stations. */
export const CompletionCheckRow = ({
	completion, selectedId, operatorBookHref, options, ownsDeutschlandTicket, onSelect, onRetry,
}: {
	completion: Completion
	selectedId: string | null
	operatorBookHref: string | null
	options: FareOptions
	ownsDeutschlandTicket: boolean
	onSelect: (id: string) => void
	onRetry: () => void
}) => (
	<CheckRow
		label={<>Gesamtreise</>}
		result={completionResult(completion)}
		hit={completion.kind === 'ready'}
	>
		{completion.kind !== 'idle' && (
			<OperatorJourneyPanel
				state={completion}
				selectedId={selectedId}
				operatorBookHref={operatorBookHref}
				options={options}
				ownsDeutschlandTicket={ownsDeutschlandTicket}
				onSelect={onSelect}
				onRetry={onRetry}
			/>
		)}
	</CheckRow>
)

/** A rescue search that DB answered only in part is a failed one. */
const missedFailed = (missed: Missed): boolean =>
	missed.kind === 'error' || (missed.kind === 'ready' && !missed.value.complete)

const nextOption = (missed: Missed) =>
	missed.kind === 'ready' && missed.value.complete ? missed.value.options[0] ?? null : null

const missedAnswer = (missed: Missed): string => {
	if (missedFailed(missed)) {
		return 'Anfrage fehlgeschlagen'
	}
	return nextOption(missed) ? 'n\u00e4chste Verbindung' : 'DB nennt keine sp\u00e4tere Verbindung ans Ziel'
}

const missedResult = (missed: Missed): ReactNode => isPending(missed) ? RUNNING : missedAnswer(missed)

/*
 * The tier says "risky"; this says what missing it costs. One tap,
 * up to two pooled requests (the transfer-station lookup and the
 * onward search - the destination is already resolved), never run
 * while browsing. docs/ideas/2026-08-20-falls-verpasst-ankunft.md.
 */
export const MissedCheckRow = ({ leg, roundTrip, missed, risky, onRetry }: {
	leg: SummaryLeg
	roundTrip: boolean
	missed: Missed
	risky: RiskyTransfer
	onRetry: () => void
}) => {
	const option = nextOption(missed)
	return (
		<CheckRow
			label={<>Falls der Anschluss verpasst wird{roundTrip && <> {'\u00b7'} {LABELS[leg.key]}</>}</>}
			result={missedResult(missed)}
			hit={option !== null}
			{...(missed.kind === 'idle' ? {
				note: `Der Umstieg in ${risky.onward.from} hat ${risky.gap} Minuten. Die App zeigt die n\u00e4chste Verbindung ab dort ans Ziel.`,
			} : {})}
			{...(missedFailed(missed) ? { action: retryAction(RETRY_LABEL, onRetry) } : {})}
		>
			{option && <MissedNext option={option} transfer={risky.onward.from} />}
		</CheckRow>
	)
}
