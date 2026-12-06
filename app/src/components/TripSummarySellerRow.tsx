import type { ReactElement, ReactNode } from 'react'
import { formatEuro } from '../lib/filters.js'
import type { SellerAuditOutcome } from '../lib/seller-audit.js'
import type { Async } from './TripPanels.js'
import { CheckRow, RUNNING, retryAction, textAnswer } from './TripSummaryCheckRow.js'
import { SellerPanel, sellerMoney } from './TripSummarySeller.js'
import { FAILED_RESULT, RETRY_LABEL, isPending } from './TripSummaryShared.js'

type Seller = Async<SellerAuditOutcome>
type SellerSaving = NonNullable<SellerAuditOutcome['bestSaving']>

const SELLERS_LABEL: ReactNode = <>Ticket-Shops</>

/** Ticket-Shops: the same journey elsewhere. */
export const sellerFacts = (seller: Seller) => {
	const outcome = seller.kind === 'ready' ? seller.value : null
	return { best: outcome?.bestSaving ?? null, coverage: outcome?.coverage[0] ?? null }
}

const plainAnswer = (outcome: SellerAuditOutcome): ReactElement => {
	const coverage = outcome.coverage[0]
	if (coverage) {
		return <>kompletter Preis bei {coverage.quote.seller.name}</>
	}
	const answer = outcome.providerFailures.length > 0
		? 'nicht alle Anbieter gepr\u00fcft'
		: 'kein g\u00fcnstigeres Angebot'
	return textAnswer(answer)
}

const sellerResult = (seller: Seller): ReactElement => {
	if (seller.kind === 'error') {
		return textAnswer(FAILED_RESULT)
	}
	if (isPending(seller)) {
		return RUNNING
	}
	if (seller.kind !== 'ready') {
		return textAnswer('kein vergleichbares Angebot')
	}
	const best = seller.value.bestSaving
	return best ? <>{'\u2212'}{formatEuro(best.savingEur)} {'\u20ac'}</> : plainAnswer(seller.value)
}

/** Neither a saving nor a complete price: the shop answers came back empty. */
const emptyOutcome = (seller: Seller): SellerAuditOutcome | null => {
	if (seller.kind !== 'ready' || seller.value.bestSaving || seller.value.coverage.length > 0) {
		return null
	}
	return seller.value
}

/*
 * The work behind an empty answer (3a, 2026-09-18): the shops resolved, never
 * an estimate.
 */
const sellerWork = (seller: Seller): string | null => {
	const asked = emptyOutcome(seller)?.providerResults.length ?? 0
	if (asked === 0) {
		return null
	}
	return `${asked} ${asked === 1 ? 'Shop' : 'Shops'} gefragt`
}

const savingNote = (best: SellerSaving): ReactElement => (
	<>{best.quote.seller.name} {'\u00b7'} {sellerMoney(best.quote.total.amount, best.quote.total.currency)} statt {formatEuro(best.reference.total.amount)} {'\u20ac'} bei der DB {'\u00b7'} {best.quote.fareName}</>
)

const sellerNote = (seller: Seller): ReactElement | null => {
	const best = seller.kind === 'ready' ? seller.value.bestSaving : null
	if (best) {
		return savingNote(best)
	}
	const work = sellerWork(seller)
	return work === null ? null : textAnswer(work)
}

const sellerRetryable = (seller: Seller): boolean =>
	seller.kind === 'error' || (emptyOutcome(seller)?.providerFailures.length ?? 0) > 0

export const SellerCheckRow = ({ seller, onRetry }: { seller: Seller, onRetry: () => void }) => {
	const { best, coverage } = sellerFacts(seller)
	const note = sellerNote(seller)
	return (
		<CheckRow
			label={SELLERS_LABEL}
			result={sellerResult(seller)}
			hit={best !== null}
			{...(note ? { note } : {})}
			{...(sellerRetryable(seller) ? { action: retryAction(RETRY_LABEL, onRetry) } : {})}
		>
			{/* The seller's own checkout stands in the booking block below,
			    as the one primary; the card carries the facts. */}
			{seller.kind === 'ready' && (best || coverage) && (
				<SellerPanel state={seller} onRetry={onRetry} />
			)}
		</CheckRow>
	)
}

/** Why no shop was asked, on its own row. */
export const SellersSkippedRow = ({ reason }: { reason: string }) => (
	<CheckRow label={SELLERS_LABEL} result={reason} hit={false} />
)
