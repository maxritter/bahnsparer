import type { ReactElement } from 'react'
import { formatEuro } from '../lib/filters.js'
import type { SellerQuoteRegistry } from '../lib/seller-registry.js'
import { refreshSplitSellerBooking } from '../lib/split-seller.js'
import { DEFAULT_MAX_CANDIDATES, type SplitResult } from '../lib/split-ticket.js'
import type { FareOptions } from '../lib/types.js'
import { SplitPanel, type Async } from './TripPanels.js'
import { CheckRow, RUNNING, retryAction, textAnswer } from './TripSummaryCheckRow.js'
import { FAILED_RESULT, RETRY_LABEL } from './TripSummaryShared.js'

type Split = Async<SplitResult>
type SplitOption = SplitResult['options'][number]

/** Split-Tickets: the one row that becomes the green card in the design. */
export const splitBestOf = (split: Split): SplitOption | null =>
	split.kind === 'ready' ? split.value.options[0] ?? null : null

const approximate = (option: SplitOption): boolean =>
	option.segments.some(segment => segment.seller?.approximate)

const settledSplitResult = (result: SplitResult): ReactElement => {
	const best = result.options[0]
	if (best) {
		return <>{approximate(best) && 'ca. '}{'\u2212'}{formatEuro(best.saving)} {'\u20ac'}</>
	}
	const answer = result.sellerFailures?.length ? 'nicht vollst\u00e4ndig pr\u00fcfbar' : 'kein Vorteil'
	return textAnswer(answer)
}

const splitResult = (split: Split): ReactElement => {
	if (split.kind === 'error') {
		return textAnswer(FAILED_RESULT)
	}
	if (split.kind === 'loading') {
		return <>{RUNNING} {split.checked ?? 0}/{split.total ?? DEFAULT_MAX_CANDIDATES}</>
	}
	if (split.kind === 'ready') {
		return settledSplitResult(split.value)
	}
	return split.kind === 'idle' ? RUNNING : textAnswer('kein Vorteil')
}

/*
 * The work behind an empty answer (3a, 2026-09-18). "kein Vorteil" alone
 * reads as if nothing happened; the counts are the ones the checks already
 * keep - stops priced, shops resolved, operators queried - never an estimate.
 */
const splitNote = (split: Split): ReactElement | null => {
	if (split.kind !== 'ready') {
		return null
	}
	const best = split.value.options[0]
	if (best) {
		return <>{best.segments.length} Tickets {'\u00b7'} {approximate(best) && 'ca. '}{formatEuro(best.total)} {'\u20ac'}</>
	}
	const checked = split.value.candidatesChecked
	if (checked <= 0) {
		return null
	}
	return textAnswer(`${checked} ${checked === 1 ? 'Teilung' : 'Teilungen'} gepr\u00fcft`)
}

export const SplitCheckRow = ({ split, options, ownsDeutschlandTicket, sellerRegistry, onRetry }: {
	split: Split
	options: FareOptions
	ownsDeutschlandTicket: boolean
	sellerRegistry: SellerQuoteRegistry
	onRetry: () => void
}) => {
	const note = splitNote(split)
	return (
		<CheckRow
			label={<>Split-Tickets</>}
			result={splitResult(split)}
			hit={splitBestOf(split) !== null}
			autoOpen={false}
			applied={false}
			{...(note ? { note } : {})}
			{...(split.kind === 'error' ? { action: retryAction(RETRY_LABEL, onRetry) } : {})}
		>
			{(split.kind === 'ready' || split.kind === 'error') && (
				<SplitPanel
					state={split}
					options={options}
					ownsDeutschlandTicket={ownsDeutschlandTicket}
					checkout={sellerRegistry.checkout}
					refreshSeller={offer => refreshSplitSellerBooking(sellerRegistry, offer)}
				/>
			)}
		</CheckRow>
	)
}
