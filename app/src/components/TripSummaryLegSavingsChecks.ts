import { useRef, useState } from 'react'
import type { DbApi } from '../lib/db-api.js'
import type { VendoApi } from '../lib/db-vendo.js'
import type { DTicketOffer } from '../lib/dticket.js'
import { compareOperatorDay, emptyOperatorDay, type OperatorComparison } from '../lib/operator-compare.js'
import { cheapestPerProvider } from '../lib/operator-registry.js'
import { cheapestTrip, operatorTripEndpointMatch, type OperatorTrip } from '../lib/operators.js'
import type { ReservationBooking, ReservationComparison, ReservationTrainQuote } from '../lib/reservation-providers.js'
import type { ReservationProviderRegistry } from '../lib/reservation-provider-registry.js'
import type { SellerAuditOutcome } from '../lib/seller-audit.js'
import type { SellerQuoteRegistry } from '../lib/seller-registry.js'
import type { RequestPool } from '../lib/throttle.js'
import type { Connection, FareOptions } from '../lib/types.js'
import type { Async } from './TripPanels.js'
import type { LegCheckInputs } from './TripSummaryLegCheckInputs.js'
import type { useLegContext } from './TripSummaryLegContext.js'
import { loadReservationComparison, requoteReservationTrain } from './TripSummarySeat.js'
import { settle, withinCheckDeadline, type SummaryLeg } from './TripSummaryShared.js'

/**
 * Runs one keyed check at a time. Two fast taps read the same state snapshot,
 * so a state check cannot stop the second request; a ref is mutated
 * synchronously and can.
 */
export type RunOnce = <T>(key: string, busy: T, work: () => Promise<T>) => Promise<T>

export const useRunOnce = (): RunOnce => {
	const inFlight = useRef<Record<string, true>>({})
	return async (key, busy, work) => {
		if (inFlight.current[key]) {
			return busy
		}
		inFlight.current[key] = true
		try {
			return await work()
		} finally {
			delete inFlight.current[key]
		}
	}
}

/** The cheapest operator trip as the day summary the comparison reads. */
const operatorDaySummary = (best: OperatorTrip | null) => best === null ? emptyOperatorDay() : {
	price: best.price,
	...(best.originalPrice ? { originalPrice: best.originalPrice } : {}),
	...(best.priceApproximation ? { priceApproximation: best.priceApproximation } : {}),
	departure: best.departure,
	arrival: best.arrival,
	durationMs: best.durationMs,
	changes: best.changes,
	operators: [best.operator],
	departureStation: best.departureStation,
	arrivalStation: best.arrivalStation,
	...(best.seatIncluded ? { seatIncluded: true } : {}),
}

/** A corridor price is never end to end: the feeder is not in it. */
const endToEnd = (best: OperatorTrip | null, partOnly: boolean, leg: SummaryLeg): boolean =>
	best === null || (!partOnly && operatorTripEndpointMatch(best, leg.origin, leg.destination).comparable)

/** DB's own fares for the connection, through the shared pool; none without a token. */
export const dbFareLoader = (api: DbApi, pool: RequestPool, connection: Connection, options: FareOptions) => () => {
	const token = connection.refreshToken
	if (!token) {
		return Promise.resolve([])
	}
	return pool.run(() => api.fareLadder(token, connection.departure, options))
}

/** Start a check that applies; a check that does not apply is already done. */
export const startIf = (applies: boolean, start: () => Promise<void>): Promise<void> =>
	applies ? start() : Promise.resolve()

export interface SavingsProps {
	leg: SummaryLeg
	roundTrip: boolean
	api: DbApi
	vendoApi: VendoApi
	pool: RequestPool
	once: RunOnce
	context: ReturnType<typeof useLegContext>
	inputs: LegCheckInputs
	ownsDeutschlandTicket: boolean
	reservationRegistry: ReservationProviderRegistry
	sellerRegistry: SellerQuoteRegistry
	/** The parent's copy, which a booking refresh can replace after this row answered. */
	sellerAudit?: Async<SellerAuditOutcome>
	dticket: Async<DTicketOffer>
	onDticket: (state: Async<DTicketOffer>) => void
	onSellerAudit: (state: Async<SellerAuditOutcome>) => void
}

/** The reservation comparison and the tap-time refresh of its one-use handoff. */
export const useReservationCheck = ({ api, pool, once, context, inputs, reservationRegistry }: SavingsProps) => {
	const { connection, effectiveOptions } = context
	const { reservationRequest } = inputs
	const [reservation, setReservation] = useState<Async<ReservationComparison>>({ kind: 'idle' })

	const checkReservation = async (): Promise<void> => {
		if (!connection || !reservationRequest) {
			return
		}
		await once('reservation', undefined, async () => {
			setReservation({ kind: 'loading' })
			await settle(() => loadReservationComparison({
				api, pool, connection, options: effectiveOptions, registry: reservationRegistry, requests: reservationRequest,
			}), setReservation)
		})
	}

	/**
	 * Refresh the selected train's one-use provider handoff on the actual tap.
	 * The comparison can sit open while the traveller reviews the summary; its
	 * five-minute checkout token must not be the thing that decides whether the
	 * later reservation action works. A changed price fails closed and leaves
	 * the existing "Preis erneut pr\u00fcfen" recovery in place.
	 */
	const prepareReservationBooking = async (
		providerId: string,
		selectedTrain: ReservationTrainQuote,
	): Promise<ReservationBooking | null> => {
		if (!reservationRequest) {
			return null
		}
		return once('reservationCheckout', null, () => requoteReservationTrain(
			reservationRegistry, reservationRequest, providerId, selectedTrain,
		))
	}
	return { reservation, checkReservation, prepareReservationBooking }
}

/** The day's other operators, priced against DB's (or the D-Ticket's) fare. */
export const useOperatorCheck = ({ leg, once, context, inputs }: SavingsProps) => {
	const { connection, effectiveOptions } = context
	const { blocked, operatorPool, partOnly } = inputs
	const [operatorComparison, setOperatorComparison] = useState<Async<OperatorComparison>>({ kind: 'idle' })
	/** The trip behind the comparison, so its link can narrow to that departure. */
	const [operatorBest, setOperatorBest] = useState<OperatorTrip | null>(null)

	const checkOperators = (dbPrice: number | null = connection?.price ?? null): Promise<void> =>
		once('operatorComparison', undefined, async () => {
			setOperatorComparison({ kind: 'loading' })
			// A party no provider can express is settled before any request, because
			// pricing it would price somebody else.
			if (blocked !== null) {
				setOperatorComparison({ kind: 'ready', value: { kind: 'blocked', blocker: blocked } })
				return
			}
			await settle(async () => {
				const best = cheapestTrip(await withinCheckDeadline(cheapestPerProvider(operatorPool, leg.isoDay, effectiveOptions)))
				setOperatorBest(best)
				return compareOperatorDay(
					dbPrice ?? leg.dayPrice,
					connection?.hasPartialPrice === true,
					operatorDaySummary(best),
					effectiveOptions,
					endToEnd(best, partOnly, leg),
				)
			}, setOperatorComparison)
		})
	return { operatorComparison, operatorBest, checkOperators }
}
