import type { ReactElement } from 'react'
import type { BeyondBorderOption, BeyondBorderResult } from '../lib/beyond-border.js'
import { formatEuro } from '../lib/filters.js'
import type { FareOptions, Station } from '../lib/types.js'
import { BeyondBorderPanel, type Async } from './TripPanels.js'
import { CheckRow, RUNNING, retryAction, textAnswer } from './TripSummaryCheckRow.js'
import { FAILED_RESULT, RETRY_LABEL, isPending } from './TripSummaryShared.js'

type BeyondBorder = Async<BeyondBorderResult>

/** The verified cheaper beyond-border option, when one beat the domestic fare. */
export const beyondBorderBestOf = (state: BeyondBorder): BeyondBorderOption | null =>
	state.kind === 'ready' ? state.value.option : null

const beyondBorderResult = (state: BeyondBorder): ReactElement => {
	if (state.kind === 'error') {
		return textAnswer(FAILED_RESULT)
	}
	if (isPending(state)) {
		return RUNNING
	}
	const hit = beyondBorderBestOf(state)
	if (hit) {
		return <>{'\u2212'}{formatEuro(hit.saving)} {'\u20ac'}</>
	}
	return textAnswer('kein Vorteil')
}

const beyondBorderNote = (state: BeyondBorder): ReactElement | null => {
	if (state.kind !== 'ready') {
		return null
	}
	const { option, checkedStop } = state.value
	if (option) {
		return (
			<>
				Ticket bis {option.foreignStop.name} {'\u00b7'} {formatEuro(option.price)} {'\u20ac'} (statt {formatEuro(option.originalPrice)} {'\u20ac'})
			</>
		)
	}
	if (!checkedStop) {
		return null
	}
	return <>Gepr&uuml;ft bis {checkedStop.name}</>
}

export const BeyondBorderCheckRow = ({ beyondBorder, origin, options, onRetry }: {
	beyondBorder: BeyondBorder
	origin: Station
	options: FareOptions
	onRetry: () => void
}) => {
	const note = beyondBorderNote(beyondBorder)
	const hit = beyondBorderBestOf(beyondBorder) !== null
	return (
		<CheckRow
			label={<>Ticket &uuml;ber Grenze</>}
			result={beyondBorderResult(beyondBorder)}
			hit={hit}
			applied={false}
			autoOpen={true}
			{...(note ? { note } : {})}
			{...(beyondBorder.kind === 'error' ? { action: retryAction(RETRY_LABEL, onRetry) } : {})}
		>
			{(beyondBorder.kind === 'ready' || beyondBorder.kind === 'error') && (
				<BeyondBorderPanel
					state={beyondBorder}
					origin={origin}
					options={options}
					onRetry={onRetry}
				/>
			)}
		</CheckRow>
	)
}
