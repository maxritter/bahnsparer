import { useEffect, useState } from 'react'
import { completeOperatorJourney, type CompletedOperatorJourney } from '../lib/completed-operator-journey.js'
import type { DbApi } from '../lib/db-api.js'
import type { OperatorTrip } from '../lib/operators.js'
import { findRescue, rescueSearchTime, type RescueResult } from '../lib/rescue.js'
import type { RequestPool } from '../lib/throttle.js'
import type { Connection, FareOptions } from '../lib/types.js'
import type { Async } from './TripPanels.js'
import type { RiskyTransfer } from './TripSummaryLegCheckInputs.js'
import type { RunOnce } from './TripSummaryLegSavingsChecks.js'
import { settle, withinCheckDeadline, type SummaryLeg } from './TripSummaryShared.js'

/**
 * The DB client with its two rescue calls through the shared pool. The two
 * calls are wrapped one by one, never nested - a pooled task that re-enters
 * the pool deadlocks (bahnsparer-db-api.md).
 */
const pooledRescueApi = (api: DbApi, pool: RequestPool): DbApi => ({
	...api,
	locations: (query, opt) => pool.run(() => api.locations(query, opt)),
	journeysAt: (from, to, at, opts, extras) =>
		pool.run(() => api.journeysAt(from, to, at, opts, extras)),
})

const rescueFor = (
	{ api, pool, leg, effectiveOptions }: JourneyCheckProps,
	connection: Connection,
	risky: RiskyTransfer,
): Promise<RescueResult> => withinCheckDeadline(findRescue(pooledRescueApi(api, pool), {
	transferName: risky.onward.from,
	destName: leg.destination.name,
	// From one minute after the missed train leaves: the question is
	// "what is the NEXT one", not "which train am I missing".
	afterISO: rescueSearchTime(risky.onward.departure, 1),
	baselineArrivalISO: connection.arrival,
	exclude: { line: risky.onward.line, departure: risky.onward.departure },
	options: effectiveOptions,
	stationIds: {
		transfer: risky.onward.fromExtId,
		destination: leg.destination.extId,
		resolvedDestination: leg.destination,
	},
}))

const nonEmpty = <T,>(list: T[]): T[] | null => list.length > 0 ? list : null

interface JourneyCheckProps {
	leg: SummaryLeg
	api: DbApi
	pool: RequestPool
	once: RunOnce
	connection: Connection | null
	effectiveOptions: FareOptions
	ownsDeutschlandTicket: boolean
	riskyTransfer: RiskyTransfer | null
	needsOperatorCompletion: boolean
	partOnly: boolean
	operatorBest: OperatorTrip | null
	operatorCompletion: Async<CompletedOperatorJourney[]>
	onOperatorCompletion: (state: Async<CompletedOperatorJourney[]>) => void
	onSelectOperatorJourney: (id: string) => void
}

/** Starts a check by itself once it applies and has not been asked yet. */
const useStartWhen = (applies: boolean, start: () => Promise<void>, deps: unknown[]): void => {
	useEffect(() => {
		if (applies) {
			void start()
		}
	}, deps)
}

const completeJourney = (
	{ api, pool, leg, effectiveOptions, ownsDeutschlandTicket }: JourneyCheckProps,
	trip: OperatorTrip,
): Promise<CompletedOperatorJourney[] | null> => completeOperatorJourney({
	api,
	pool,
	trip,
	origin: leg.origin,
	destination: leg.destination,
	options: effectiveOptions,
	ownsDeutschlandTicket,
}).then(nonEmpty)

/** The next train after the first risky change, should it be missed. */
const useMissedCheck = (props: JourneyCheckProps) => {
	const { once, connection, riskyTransfer } = props
	const [missed, setMissed] = useState<Async<RescueResult>>({ kind: 'idle' })
	const checkMissed = async (): Promise<void> => {
		if (!connection || !riskyTransfer) {
			return
		}
		await once('missed', undefined, async () => {
			setMissed({ kind: 'loading' })
			await settle(() => rescueFor(props, connection, riskyTransfer), setMissed)
		})
	}
	useStartWhen(
		connection !== null && riskyTransfer !== null && missed.kind === 'idle',
		checkMissed,
		[connection, riskyTransfer, missed.kind],
	)
	return { missed, checkMissed }
}

/** The DB feeders around the operator trip the traveller chose; the cheapest complete one is selected. */
const useOperatorCompletion = (props: JourneyCheckProps) => {
	const { leg, once, needsOperatorCompletion, operatorCompletion, onOperatorCompletion, onSelectOperatorJourney } = props
	const completeSelectedOperator = async (): Promise<void> => {
		const trip = leg.operatorTrip
		if (!trip) {
			return
		}
		await once('operatorCompletion', undefined, async () => {
			onOperatorCompletion({ kind: 'loading' })
			const journeys = await settle(() => completeJourney(props, trip), onOperatorCompletion)
			const cheapest = journeys?.find(journey => journey.fare.kind === 'complete')
			if (cheapest) {
				onSelectOperatorJourney(cheapest.id)
			}
		})
	}
	useStartWhen(
		needsOperatorCompletion && operatorCompletion.kind === 'idle',
		completeSelectedOperator,
		[needsOperatorCompletion, operatorCompletion.kind],
	)
	return { completeSelectedOperator }
}

/**
 * The corridor price plus the DB feeder, on the traveller's tap: one stop
 * lookup and one or two pooled searches. Only a complete total may be
 * compared with the through fare; a part price never is.
 */
const usePartJourney = (props: JourneyCheckProps) => {
	const { once, partOnly, operatorBest } = props
	/** The operator's corridor completed with the DB feeder, on the traveller's tap. */
	const [partJourney, setPartJourney] = useState<Async<CompletedOperatorJourney[]>>({ kind: 'idle' })
	const completePartJourney = async (): Promise<void> => {
		if (!operatorBest) {
			return
		}
		await once('partJourney', undefined, async () => {
			setPartJourney({ kind: 'loading' })
			await settle(() => completeJourney(props, operatorBest), setPartJourney)
		})
	}
	useStartWhen(
		partOnly && operatorBest !== null && partJourney.kind === 'idle',
		completePartJourney,
		[partOnly, operatorBest, partJourney.kind],
	)
	return { partJourney, completePartJourney }
}

/**
 * The checks that complete a journey rather than price it: the next train
 * after a risky change, the DB feeders around a chosen operator trip, and the
 * feeders around the operator corridor of a regional start. Each starts by
 * itself once it applies.
 */
export const useJourneyChecks = (props: JourneyCheckProps) => ({
	...useMissedCheck(props),
	...useOperatorCompletion(props),
	...usePartJourney(props),
})
