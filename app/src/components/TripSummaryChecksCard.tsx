import { useCallback, useState } from 'react'
import type { CompletedOperatorJourney } from '../lib/completed-operator-journey.js'
import type { DbApi } from '../lib/db-api.js'
import type { VendoApi } from '../lib/db-vendo.js'
import type { DTicketOffer } from '../lib/dticket.js'
import type { OperatorProvider } from '../lib/operators.js'
import type { ReservationProviderRegistry } from '../lib/reservation-provider-registry.js'
import type { SellerAuditOutcome } from '../lib/seller-audit.js'
import type { SellerQuoteRegistry } from '../lib/seller-registry.js'
import type { RequestPool } from '../lib/throttle.js'
import type { FareOptions } from '../lib/types.js'
import { ProgressValue } from './ProgressValue.js'
import type { Async } from './TripPanels.js'
import { LegChecks } from './TripSummaryLegChecks.js'
import type { SummaryLeg } from './TripSummaryShared.js'
import { dticketStateKey, operatorStateKey, sellerStateKey, type TripAnswers } from './TripSummaryTotals.js'

type LegKey = SummaryLeg['key']
interface Progress {
	done: number
	total: number
}

const sumOf = (entries: Array<Progress | undefined>, field: keyof Progress): number =>
	entries.reduce((sum, entry) => sum + (entry?.[field] ?? 0), 0)

/**
 * Which legs have a savings row and how far their automatic checks are, plus
 * the regional directory's own count, for the card's one counter (1a).
 */
export const useCheckProgress = (regionalKey: string, hasRegionalDirectory: boolean) => {
	const [regionalProgress, setRegionalProgress] = useState({ key: '', done: 0, total: 0 })
	const reportRegionalProgress = useCallback((done: number, total: number): void => {
		setRegionalProgress(current => current.key === regionalKey && current.done === done && current.total === total
			? current : { key: regionalKey, done, total })
	}, [regionalKey])
	/** Which legs currently have a savings row, so the one card can hide when none has. */
	const [checkRows, setCheckRows] = useState<Partial<Record<LegKey, boolean>>>({})
	const reportRows = useCallback((key: LegKey, has: boolean): void => {
		setCheckRows(current => (current[key] === has ? current : { ...current, [key]: has }))
	}, [])
	/** Answered and total automatic checks per leg. */
	const [checkProgress, setCheckProgress] = useState<Partial<Record<LegKey, Progress>>>({})
	const reportProgress = useCallback((key: LegKey, done: number, total: number): void => {
		setCheckProgress(current => (
			current[key]?.done === done && current[key]?.total === total
				? current
				: { ...current, [key]: { done, total } }
		))
	}, [])
	const regionalCounts = regionalProgress.key === regionalKey ? regionalProgress : { done: 0, total: 0 }
	const legProgress = Object.values(checkProgress)
	return {
		reportRegionalProgress, reportRows, reportProgress,
		hasChecks: Object.values(checkRows).some(Boolean) || hasRegionalDirectory,
		checksTotal: sumOf(legProgress, 'total') + regionalCounts.total,
		checksDone: sumOf(legProgress, 'done') + regionalCounts.done,
	}
}

export type CheckProgress = ReturnType<typeof useCheckProgress>

/** The per-leg answers the summary keeps, so the total and the footer can read them. */
export const useTripAnswers = () => {
	const [operatorCompletions, setOperatorCompletions] = useState<
		Record<string, Async<CompletedOperatorJourney[]>>
	>({})
	const [selectedOperatorJourneys, setSelectedOperatorJourneys] = useState<Record<string, string>>({})
	const [dticketFares, setDticketFares] = useState<Record<string, Async<DTicketOffer>>>({})
	const [sellerAudits, setSellerAudits] = useState<Record<string, Async<SellerAuditOutcome>>>({})
	const answers: TripAnswers = { dticketFares, operatorCompletions, selectedOperatorJourneys }
	const setSellerAudit = (key: string, state: Async<SellerAuditOutcome>): void => {
		setSellerAudits(current => ({ ...current, [key]: state }))
	}
	return {
		answers, sellerAudits, setSellerAudit,
		setDticketFare: (key: string, state: Async<DTicketOffer>): void => {
			setDticketFares(current => ({ ...current, [key]: state }))
		},
		setOperatorCompletion: (key: string, state: Async<CompletedOperatorJourney[]>): void => {
			setOperatorCompletions(current => ({ ...current, [key]: state }))
		},
		selectOperatorJourney: (key: string, id: string): void => {
			setSelectedOperatorJourneys(current => ({ ...current, [key]: id }))
		},
	}
}

export type TripAnswerState = ReturnType<typeof useTripAnswers>

export const ChecksCounter = ({ done, total }: { done: number, total: number }) => {
	if (total === 0) {
		return null
	}
	const running = done < total
	return (
		<span className="caption num trip-checks-count" aria-live="polite">
			{running ? `${done} von ${total} gepr\u00fcft` : `${total} gepr\u00fcft`}
		</span>
	)
}

export const ChecksProgressBar = ({ done, total }: { done: number, total: number }) => {
	if (total === 0 || done >= total) {
		return null
	}
	return (
		<div className="progress trip-checks-progress">
			<ProgressValue label="Sparchecks" done={done} total={total} text={`${done} von ${total} gepr\u00fcft`} />
			<span style={{ transform: `scaleX(${done / total})` }} />
		</div>
	)
}

/** Every leg's check rows, each leg mounted for its requests. */
export const TripLegChecks = ({ legs, shared, answers, progress }: {
	legs: SummaryLeg[]
	shared: {
		roundTrip: boolean
		api: DbApi
		vendoApi: VendoApi
		pool: RequestPool
		operators: OperatorProvider[]
		reservationRegistry: ReservationProviderRegistry
		sellerRegistry: SellerQuoteRegistry
		hiddenOperators: string[]
		options: FareOptions
		ownsDeutschlandTicket: boolean
	}
	answers: TripAnswerState
	progress: CheckProgress
}) => (
	<>
		{legs.map(leg => (
			<LegChecks
				key={leg.key}
				leg={leg}
				{...shared}
				dticket={answers.answers.dticketFares[dticketStateKey(leg)] ?? { kind: 'idle' }}
				onDticket={state => answers.setDticketFare(dticketStateKey(leg), state)}
				sellerAudit={answers.sellerAudits[sellerStateKey(leg)]}
				onSellerAudit={state => answers.setSellerAudit(sellerStateKey(leg), state)}
				operatorCompletion={answers.answers.operatorCompletions[operatorStateKey(leg)] ?? { kind: 'idle' }}
				selectedOperatorJourneyId={answers.answers.selectedOperatorJourneys[operatorStateKey(leg)] ?? null}
				onOperatorCompletion={state => answers.setOperatorCompletion(operatorStateKey(leg), state)}
				onSelectOperatorJourney={id => answers.selectOperatorJourney(operatorStateKey(leg), id)}
				onRows={progress.reportRows}
				onProgress={progress.reportProgress}
			/>
		))}
	</>
)
