import { useMemo } from 'react'
import { canCheckBeyondBorder } from '../lib/beyond-border.js'
import { canRetainDeutschlandTicketCoverage, mixesDeutschlandTicketLegs } from '../lib/dticket.js'
import { transferMinutes } from '../lib/filters.js'
import { transferAtRisk, transferTier } from '../lib/journey-track.js'
import { longDistancePart } from '../lib/journey-part.js'
import {
	activeOperators, blockedOperators, blockedReason, type OperatorQuery,
} from '../lib/operator-registry.js'
import type { OperatorProvider } from '../lib/operators.js'
import { legTransferProbabilities } from '../lib/score.js'
import { seatReservationRequests } from '../lib/seat-reservation.js'
import type { SellerQuoteRegistry } from '../lib/seller-registry.js'
import { seatReservationShopLink } from '../lib/shop-link.js'
import { splitCandidates } from '../lib/split-ticket.js'
import { hasDeutschlandTicket, type Connection, type FareOptions } from '../lib/types.js'
import { operatorOmissionMessage, useScoreSource } from './TripPanels.js'
import type { useLegContext } from './TripSummaryLegContext.js'
import { useSellerInputs } from './TripSummarySellerInputs.js'
import type { SummaryLeg } from './TripSummaryShared.js'

type ScoreSource = ReturnType<typeof useScoreSource>
type Traveller = FareOptions['travellers'][number]

/** A traveller who would need a ticket of their own: not a dog, not a small child. */
const needsOwnTicket = (traveller: Traveller): boolean =>
	traveller.type !== 'HUND' && traveller.type !== 'KLEINKIND'

/*
 * The first at-risk change of the chosen train, read the same way the tier
 * chips read it: the planned window against the fitted probability, worse
 * reading wins. The FIRST one, deliberately - miss it and every later
 * change of the journey is moot. Free to compute; the check below is what
 * costs requests, and only on its own tap.
 */
const findRiskyTransfer = (connection: Connection | null, { table: delays, model }: ScoreSource) => {
	if (!connection || !delays || !model) {
		return null
	}
	const trains = connection.legs.filter(one => one.product !== 'WALK')
	if (trains.length < 2) {
		return null
	}
	const probabilities = legTransferProbabilities(connection.legs, delays, model)
	for (let index = 1; index < trains.length; index++) {
		const gap = transferMinutes(trains[index - 1].arrival, trains[index].departure)
		if (gap !== null && transferAtRisk(transferTier(gap, probabilities[index - 1] ?? null))) {
			return { onward: trains[index], gap }
		}
	}
	return null
}

export type RiskyTransfer = NonNullable<ReturnType<typeof findRiskyTransfer>>

/** A complete DB fare: priced, and for the whole route. */
const hasCompleteFare = (connection: Connection | null): connection is Connection =>
	typeof connection?.price === 'number' && !connection.hasPartialPrice

const splittable = (connection: Connection | null): connection is Connection =>
	hasCompleteFare(connection) && splitCandidates(connection).length > 0

/** The ticket can cover the connection at least in part. */
const ticketCoversSome = (connection: Connection): boolean =>
	canRetainDeutschlandTicketCoverage(connection) || mixesDeutschlandTicketLegs(connection)

/*
 * A party without a D-Ticket automatically sees whether buying one pays off
 * (Max, 2026-09-30), only for a
 * complete fare on a connection the ticket can cover at least in part.
 */
const purchaseCheckable = (connection: Connection | null, options: FareOptions, canDticket: boolean): boolean =>
	!canDticket && hasCompleteFare(connection) &&
	options.travellers.some(needsOwnTicket) && ticketCoversSome(connection)

/** Free facts about the operators on this leg, before any request. */
const useOperatorInputs = (
	leg: SummaryLeg,
	context: ReturnType<typeof useLegContext>,
	operators: OperatorProvider[],
	hiddenOperators: string[],
) => {
	const { connection, effectiveOptions, active } = context
	/** Somebody runs the route but cannot price this party - worth saying. */
	const legQuery = useMemo(
		(): OperatorQuery => ({
			providers: operators,
			origin: leg.origin,
			destination: leg.destination,
			options: effectiveOptions,
			hidden: hiddenOperators,
			surface: 'dayList',
		}),
		[operators, leg.origin, leg.destination, effectiveOptions, hiddenOperators],
	)
	const blocked = useMemo(() => blockedReason(legQuery), [legQuery])
	const omittedOperators = useMemo(
		() => blockedOperators(legQuery)
			.map(entry => operatorOmissionMessage(entry.name, entry.blocker, entry.reason)),
		[legQuery],
	)
	/*
	 * The long-distance part behind a regional feeder (2026-09-06): Mindelheim
	 * -> Berlin is outside every operator's network, Muenchen -> Berlin is not.
	 * Asked only when the whole leg has nobody to ask - an operator serving the
	 * whole route already answers for its corridor - and still free of requests
	 * until the day is priced.
	 */
	const part = useMemo(() => connection ? longDistancePart(connection) : null, [connection])
	const partActive = useMemo(
		() => part && active.length === 0 && blocked === null
			? activeOperators({
				providers: operators,
				origin: part.origin,
				destination: part.destination,
				options: effectiveOptions,
				hidden: hiddenOperators,
				surface: 'dayList',
			})
			: [],
		[part, active.length, blocked, operators, effectiveOptions, hiddenOperators],
	)
	const partOnly = partActive.length > 0
	const operatorPool = partOnly ? partActive : active
	const canOperators = connection !== null && (active.length > 0 || blocked !== null || partOnly)
	return { blocked, omittedOperators, part, partOnly, operatorPool, canOperators }
}

/**
 * One request per reservable train, or null when the connection has none
 * (2026-09-05): a transfer no longer hides the check, the ICE behind two
 * regional legs is still compared, and two ICEs are summed against DB's one
 * fee for the whole journey.
 */
const useReservationInputs = (leg: SummaryLeg, context: ReturnType<typeof useLegContext>) => {
	const { connection, effectiveOptions } = context
	const reservationRequest = useMemo(() => {
		const requests = seatReservationRequests(connection, effectiveOptions.firstClass)
		return requests.length > 0 ? requests : null
	}, [connection, effectiveOptions.firstClass])
	const dbReservationBookingHref = useMemo(
		() => connection && reservationRequest
			? seatReservationShopLink(
				leg.origin, leg.destination, connection.departure, effectiveOptions,
				{ direct: connection.changes === 0 },
			)
			: null,
		[connection, reservationRequest, leg.origin, leg.destination, effectiveOptions],
	)
	return { reservationRequest, dbReservationBookingHref }
}

/**
 * Everything a leg's checks decide before they spend a request: which checks
 * apply, what they would ask, and why a check does not apply.
 */
export const useLegCheckInputs = ({ leg, roundTrip, context, operators, hiddenOperators, sellerRegistry }: {
	leg: SummaryLeg
	roundTrip: boolean
	context: ReturnType<typeof useLegContext>
	operators: OperatorProvider[]
	hiddenOperators: string[]
	sellerRegistry: SellerQuoteRegistry
}) => {
	const scoreSource = useScoreSource()
	const { connection, effectiveOptions } = context
	const riskyTransfer = useMemo(
		() => findRiskyTransfer(connection, scoreSource),
		[connection, scoreSource.table, scoreSource.model],
	)
	const canSplit = splittable(connection)
	const canBeyondBorder = useMemo(
		() => !leg.operatorTrip && canCheckBeyondBorder(connection, leg.destination, effectiveOptions, {
			roundTrip,
			origin: leg.origin,
		}),
		[leg.operatorTrip, connection, leg.origin, leg.destination, effectiveOptions, roundTrip],
	)
	// The whole Deutschlandticket check hangs on the boxes in Reisende: a party
	// without a single ticked D-Ticket gets no panel, no purchase arithmetic and
	// no request for either. Only a mixed party is also told what the missing
	// tickets would cost.
	const canDticket = connection !== null && hasDeutschlandTicket(effectiveOptions.travellers)
	const canDticketPurchase = canDticket && effectiveOptions.travellers.some(traveller =>
		needsOwnTicket(traveller) && traveller.deutschlandTicket !== true)
	const canPurchaseCheck = purchaseCheckable(connection, effectiveOptions, canDticket)
	const purchaseKey = connection ? `${connection.departure}|${connection.refreshToken}` : ''
	const purchaseTickets = effectiveOptions.travellers.filter(needsOwnTicket).length
	const reservation = useReservationInputs(leg, context)
	const sellers = useSellerInputs(leg, context, sellerRegistry)
	const operatorInputs = useOperatorInputs(leg, context, operators, hiddenOperators)
	const hasSavingsChecks = [
		reservation.reservationRequest !== null, canSplit, canBeyondBorder, canDticket, canPurchaseCheck,
		operatorInputs.canOperators, sellers.canSellers,
	].some(Boolean)
	return {
		riskyTransfer, canSplit, canBeyondBorder, canDticket, canDticketPurchase, canPurchaseCheck, purchaseKey, purchaseTickets,
		...reservation, ...sellers, ...operatorInputs, hasSavingsChecks,
	}
}

export type LegCheckInputs = ReturnType<typeof useLegCheckInputs>
