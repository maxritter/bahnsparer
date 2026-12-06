import type { ReactElement, ReactNode } from 'react'
import {
	DEUTSCHLANDTICKET_MONTHLY_PRICE, leavesGermany, mixesDeutschlandTicketLegs,
	type DTicketOffer, type DTicketPurchase,
} from '../lib/dticket.js'
import { formatEuro } from '../lib/filters.js'
import { connectionShopLink } from '../lib/shop-link.js'
import type { Connection, FareOptions } from '../lib/types.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'
import { ExternalIcon } from './Icons.js'
import { SparcheckOffer } from './SparcheckOffer.js'
import { DTicketPanel, type Async } from './TripPanels.js'
import { CheckRow, RUNNING, retryAction, textAnswer } from './TripSummaryCheckRow.js'
import { useDticketTradeoff } from './TripSummaryDticketTradeoff.js'
import {
	DEUTSCHLANDTICKET_URL, FAILED_RESULT, RETRY_LABEL, isPending, type SummaryLeg,
} from './TripSummaryShared.js'

const INCOMPLETE_PRICE = 'kein vollst\u00e4ndiger Preis'
const DTICKET_LABEL: ReactNode = <>Deutschlandticket</>

export interface DticketRest {
	saving: number
	price: number
	reference: number
}

/** The ticket helps on part of the trip: its regional legs, or the stretch up to the border. */
const coversPart = (connection: Connection, border: boolean): boolean =>
	mixesDeutschlandTicketLegs(connection) || border

const restOf = (offer: DTicketOffer): DticketRest | null => {
	if (offer.saving === null || offer.saving <= 0.01 || offer.reference === null) {
		return null
	}
	return { saving: offer.saving, price: offer.price, reference: offer.reference }
}

/*
 * Deutschlandticket: covered or not, in five words - and on the RE-to-ICE
 * connection most travellers actually choose, the third answer: the
 * regional part is covered and DB priced only the rest (2026-09-06).
 */
// The fourth answer (2026-09-08): a journey that leaves Germany. The ticket
// ends at the border and DB priced the foreign rest, so the row says that
// rather than "deckt diese Zuege nicht" - which reads as "no help at all".
export const dticketFacts = (dticket: Async<DTicketOffer>, connection: Connection | null) => {
	const border = connection !== null && leavesGermany(connection)
	const partly = dticket.kind === 'ready' && !dticket.value.covered && connection !== null &&
		coversPart(connection, border)
	const rest = partly ? restOf(dticket.value) : null
	return { border, rest }
}

const readyDticketResult = (offer: DTicketOffer, rest: DticketRest | null): ReactElement => {
	if (offer.covered) {
		return <>deckt diese Z&uuml;ge {'\u00b7'} <strong className="num">{formatEuro(offer.price)} {'\u20ac'}</strong></>
	}
	if (!rest) {
		return textAnswer('deckt diese Z\u00fcge nicht')
	}
	return <>{'\u2212'}{formatEuro(rest.saving)} {'\u20ac'}</>
}

const dticketResult = (dticket: Async<DTicketOffer>, rest: DticketRest | null): ReactElement => {
	if (dticket.kind === 'ready') {
		return readyDticketResult(dticket.value, rest)
	}
	if (dticket.kind === 'error') {
		return textAnswer(FAILED_RESULT)
	}
	return dticket.kind === 'none' ? textAnswer(INCOMPLETE_PRICE) : RUNNING
}

const dticketNote = (rest: DticketRest, border: boolean): ReactElement => (
	<>{border ? 'Bis zur Grenze mit D-Ticket' : 'Nahverkehr mit D-Ticket'} {'\u00b7'} Restpreis {formatEuro(rest.price)} {'\u20ac'} statt {formatEuro(rest.reference)} {'\u20ac'}</>
)

export const DticketCheckRow = ({ leg, dticket, covered, connection, effectiveOptions, onRetry }: {
	leg: SummaryLeg
	dticket: Async<DTicketOffer>
	covered: Async<Connection>
	connection: Connection | null
	effectiveOptions: FareOptions
	onRetry: () => void
}) => {
	const { border, rest } = dticketFacts(dticket, connection)
	const tradeoff = useDticketTradeoff({
		connection, hasRest: rest !== null, border, travellers: effectiveOptions.travellers,
	})
	return (
		<CheckRow
			label={DTICKET_LABEL}
			result={dticketResult(dticket, rest)}
			hit={dticket.kind === 'ready' && (dticket.value.covered || rest !== null)}
			{...(rest ? { note: dticketNote(rest, border) } : {})}
		>
			{dticket.kind !== 'idle' && (
				<DTicketPanel
					offer={dticket}
					covered={covered}
					onRetry={onRetry}
					tradeoff={tradeoff}
					coveredHref={found => connectionShopLink(
						leg.origin,
						leg.destination,
						found.departure,
						{ ...effectiveOptions, firstClass: false, deutschlandTicketOnly: true },
						{ direct: found.changes === 0, ownsDeutschlandTicket: true },
					)}
				/>
			)}
		</CheckRow>
	)
}

const monthlyTickets = (count: number): ReactElement => count === 1 ? <>Monatsticket</> : <>{count} Monatstickets</>

const PurchaseOffer = ({ value, reference }: { value: DTicketPurchase, reference: number }) => {
	const cheaperNow = value.saving !== null && value.saving > 0.01
	return (
		<CheckRow
			label={DTICKET_LABEL}
			note={cheaperNow
				? <>schon f&uuml;r diese Fahrt g&uuml;nstiger</>
				: <>g&uuml;nstiger ab {value.tripsToPayOff} Fahrten im Monat</>}
			result={value.saving === null
				? ''
				: <>{cheaperNow ? '\u2212' : '+'}{formatEuro(Math.abs(value.saving))} {'\u20ac'}</>}
			hit
			applied={false}
		>
			<SparcheckOffer title={monthlyTickets(value.ticketsNeeded)}
				price={<>{formatEuro(value.purchaseCost)}{'\u00a0\u20ac'}</>}>
				<p className="caption dticket-fare">
					Mit D-Ticket: <strong className="num">{formatEuro(value.fareAfterPurchase)}{'\u00a0\u20ac'}</strong>
					{' '}Restpreis statt {formatEuro(reference)}{'\u00a0\u20ac'}.{' '}
					{value.tripsToPayOff === 1
						? <>Schon diese Fahrt wird g&uuml;nstiger.</>
						: <>Ab der {value.tripsToPayOff}. solchen Fahrt im selben Monat f&auml;hrst du g&uuml;nstiger.</>}
				</p>
			</SparcheckOffer>
			<p className="caption">
				Abo, monatlich k&uuml;ndbar {'\u00b7'} gilt nur im Nahverkehr
			</p>
			<ExternalBookingAction className="book is-quiet" href={DEUTSCHLANDTICKET_URL}>Bei der DB ansehen<ExternalIcon /></ExternalBookingAction>
		</CheckRow>
	)
}

const purchaseFailure = (purchase: Async<DTicketPurchase>): string =>
	purchase.kind === 'error' ? FAILED_RESULT : INCOMPLETE_PRICE

/** Whether buying Deutschlandtickets would pay off for a party that has none. */
export const PurchaseCheckRow = ({ purchase, connection, tickets, onRetry }: {
	purchase: Async<DTicketPurchase>
	connection: Connection
	tickets: number
	onRetry: () => void
}) => {
	if (purchase.kind !== 'ready') {
		return (
			<CheckRow
				label={DTICKET_LABEL}
				note={<>{monthlyTickets(tickets)} {formatEuro(tickets * DEUTSCHLANDTICKET_MONTHLY_PRICE)} {'\u20ac'} statt Einzelfahrt?</>}
				result={isPending(purchase) ? RUNNING : purchaseFailure(purchase)}
				{...(purchase.kind === 'error' ? { action: retryAction(RETRY_LABEL, onRetry) } : {})}
			/>
		)
	}
	const reference = connection.deutschlandTicketReferencePrice ?? connection.price
	if (purchase.value.tripsToPayOff === null || reference === null) {
		return <CheckRow label={DTICKET_LABEL} result="deckt diese Fahrt nicht ab" />
	}
	return <PurchaseOffer value={purchase.value} reference={reference} />
}
