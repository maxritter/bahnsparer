import type { ReactElement } from 'react'
import { formatEuro } from '../lib/filters.js'
import type { ReservationBooking, ReservationComparison, ReservationTrainQuote } from '../lib/reservation-providers.js'
import type { ReservationProviderRegistry } from '../lib/reservation-provider-registry.js'
import type { Connection } from '../lib/types.js'
import type { Async } from './TripPanels.js'
import { CheckRow, RUNNING, retryAction, textAnswer } from './TripSummaryCheckRow.js'
import {
	providerMoney, reservationProviderNames, seatComparisonFailed, selectedReservationOffer,
	type AvailableReservation, type SeatRequests,
} from './TripSummarySeat.js'
import { SeatReservationPanel } from './TripSummarySeatPanel.js'
import { FAILED_RESULT, RETRY_LABEL, trainCount } from './TripSummaryShared.js'

type Reservation = Async<ReservationComparison>

/** Sitzplatz: the cheapest seat as one line; the live prices behind it. */
export const seatFacts = (reservation: Reservation) => {
	const selected = reservation.kind === 'ready' ? selectedReservationOffer(reservation.value) : null
	const hit = reservation.kind === 'ready' && selected !== null &&
		reservation.value.best === selected && reservation.value.savingEur !== null
	return { selected, hit }
}

/** The answer the progress counts: a comparison whose sources all failed is a failure. */
export const seatProgressKind = (reservation: Reservation): Reservation['kind'] =>
	reservation.kind === 'ready' && seatComparisonFailed(reservation.value) ? 'error' : reservation.kind

const seatEuro = (selected: AvailableReservation): ReactElement => {
	if (selected.priceEur === null) {
		return textAnswer(providerMoney(selected))
	}
	const approximate = selected.price.currency !== 'EUR' || selected.approximate
	return <>{approximate && 'ca. '}{formatEuro(selected.priceEur)} {'\u20ac'}</>
}

const dbComparisonSuffix = (value: ReservationComparison): string =>
	value.providers.some(result => result.kind === 'error')
		? ', Vergleich nicht pr\u00fcfbar'
		: ', kein g\u00fcnstigerer Preis'

const selectedSeatResult = (value: ReservationComparison, selected: AvailableReservation, hit: boolean): ReactElement => {
	if (hit) {
		return <>{selected.approximate && 'ca. '}{'\u2212'}{formatEuro(value.savingEur ?? 0)} {'\u20ac'}</>
	}
	return <>ab <strong className="num">{seatEuro(selected)}</strong> &uuml;ber {reservationProviderNames(selected)}</>
}

/*
 * The row IS the verdict, its caption the price evidence; the open panel
 * repeats neither (store feedback, 2026-08-31). The verdict is the euro
 * saving against DB's fee, like the other rows; the caption carries the
 * euro price. A foreign fee shows in its own currency only in the open
 * panel (Pixel review, 2026-09-08), and a failed provider check must not
 * read as "kein Preis".
 */
const seatResult = (reservation: Reservation, facts: ReturnType<typeof seatFacts>): ReactElement => {
	if (reservation.kind === 'error') {
		return textAnswer(FAILED_RESULT)
	}
	if (reservation.kind !== 'ready') {
		return RUNNING
	}
	const { value } = reservation
	if (facts.selected) {
		return selectedSeatResult(value, facts.selected, facts.hit)
	}
	if (value.reference.kind === 'available') {
		return (
			<>DB <strong className="num">{formatEuro(value.reference.priceEur)} {'\u20ac'}</strong>{value.providers.length > 0 && dbComparisonSuffix(value)}</>
		)
	}
	return textAnswer(seatComparisonFailed(value) ? FAILED_RESULT : 'kein Preis')
}

/*
 * Which trains the seat is for: named when the connection has trains that
 * need none (the RE before the ICE) or when two are summed; counted from
 * three, where names stop fitting the line.
 */
const seatTrains = (selected: AvailableReservation, requests: SeatRequests | null, connection: Connection | null): ReactElement | null => {
	const seatTrainNames = (requests ?? []).map(request => request.train.line)
	const connectionTrains = connection ? trainCount(connection) : 0
	if (selected.trains.length > 2) {
		return <>{selected.trains.length} Z&uuml;ge {'\u00b7'} </>
	}
	if (selected.trains.length > 1 || connectionTrains > seatTrainNames.length) {
		return <>{seatTrainNames.join(' + ')} {'\u00b7'} </>
	}
	return null
}

const seatNote = (
	reservation: Reservation,
	selected: AvailableReservation | null,
	requests: SeatRequests | null,
	connection: Connection | null,
): ReactElement | null => {
	if (reservation.kind !== 'ready' || !selected) {
		return null
	}
	const trains = seatTrains(selected, requests, connection)
	const { reference } = reservation.value
	if (reference.kind === 'available') {
		return <>{trains}{reservationProviderNames(selected)} {'\u00b7'} {seatEuro(selected)} statt {formatEuro(reference.priceEur)} {'\u20ac'}</>
	}
	return <>{trains}DB {reference.kind === 'unavailable' ? 'nicht verf\u00fcgbar' : 'nicht pr\u00fcfbar'}</>
}

export const SeatCheckRow = ({
	reservation, requests, connection, checkout, dbBookingHref, prepareBooking, onRetry,
}: {
	reservation: Reservation
	requests: SeatRequests | null
	connection: Connection | null
	checkout: ReservationProviderRegistry['checkout']
	dbBookingHref: string | null
	prepareBooking: (providerId: string, train: ReservationTrainQuote) => Promise<ReservationBooking | null>
	onRetry: () => void
}) => {
	const facts = seatFacts(reservation)
	const note = seatNote(reservation, facts.selected, requests, connection)
	return (
		<CheckRow
			label={<>Sitzplatz</>}
			{...(note ? { note } : {})}
			result={seatResult(reservation, facts)}
			hit={facts.hit}
			applied={false}
			{...(reservation.kind === 'error' ? { action: retryAction(RETRY_LABEL, onRetry) } : {})}
		>
			{reservation.kind === 'ready' && (
				<SeatReservationPanel
					state={reservation}
					checkout={checkout}
					dbBookingHref={dbBookingHref}
					prepareBooking={prepareBooking}
					onRetry={onRetry}
				/>
			)}
		</CheckRow>
	)
}
