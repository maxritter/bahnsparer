import type { CompletedOperatorJourney } from '../lib/completed-operator-journey.js'
import { formatClock, formatDuration, formatEuro } from '../lib/filters.js'
import type { OperatorTrip } from '../lib/operators.js'
import { connectionShopLink } from '../lib/shop-link.js'
import type { FareOptions, Station } from '../lib/types.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'
import { AlertIcon } from './Icons.js'
import type { Async } from './TripPanels.js'
import { plainAmount } from './TripSummaryShared.js'

type Connector = NonNullable<CompletedOperatorJourney['access']>

const connectorFareText = (connector: Connector): string => {
	const fare = connector.fare
	if (fare.kind === 'deutschland-ticket') {
		return 'mit Deutschlandticket'
	}
	if (fare.kind === 'paid') {
		return `${formatEuro(fare.amount)} \u20ac`
	}
	return fare.knownAmount === null
		? 'Preis unbekannt'
		: `mindestens ${formatEuro(fare.knownAmount)} \u20ac`
}

export const operatorMoney = (trip: OperatorTrip): string => {
	const original = trip.originalPrice
		? `${plainAmount(trip.originalPrice.amount)} ${trip.originalPrice.currency} \u00b7 `
		: ''
	return `${original}${trip.priceApproximation ? 'ca. ' : ''}${formatEuro(trip.price)} \u20ac`
}

/** "direkt", "1 Umstieg" or "n Umstiege". */
export const changesText = (changes: number): string => {
	if (changes === 0) {
		return 'direkt'
	}
	return `${changes} ${changes === 1 ? 'Umstieg' : 'Umstiege'}`
}

const journeyTitle = (complete: boolean, only: boolean, index: number): string => {
	if (!complete) {
		return 'Unvollst\u00e4ndige Gesamtreise'
	}
	if (only) {
		return 'G\u00fcnstigste und schnellste Gesamtreise'
	}
	return index === 0 ? 'G\u00fcnstigste Gesamtreise' : 'Schnellste Gesamtreise'
}

/** The DB connector's shop link, restricted to regional trains when the D-Ticket carries it. */
const connectorHref = ({ connector, from, to, options, ownsDeutschlandTicket }: {
	connector: Connector
	from: Station
	to: Station
	options: FareOptions
	ownsDeutschlandTicket: boolean
}): string => connectionShopLink(
	from,
	to,
	connector.connection.departure,
	connector.fare.kind === 'deutschland-ticket'
		? { ...options, deutschlandTicketOnly: true }
		: options,
	{ direct: connector.connection.changes === 0, ownsDeutschlandTicket },
)

const JourneyTimes = ({ journey }: { journey: CompletedOperatorJourney }) => {
	if (!journey.departure || !journey.arrival || journey.durationMs === null) {
		return null
	}
	return (
		<p className="caption">
			{formatClock(journey.departure)}{'\u2013'}{formatClock(journey.arrival)}
			{', '}{formatDuration(journey.durationMs)}
			{journey.changes !== null && <>{', '}{changesText(journey.changes)}</>}
		</p>
	)
}

const JourneyChain = ({ journey }: { journey: CompletedOperatorJourney }) => (
	<ul className="operator-chain">
		{journey.access && (
			<li>
				<span>Anreise mit der Bahn</span>
				<span className="caption">{connectorFareText(journey.access)}</span>
			</li>
		)}
		<li>
			<span>{journey.operatorTrip.operator}</span>
			<span className="caption">{operatorMoney(journey.operatorTrip)}</span>
		</li>
		{journey.egress && (
			<li>
				<span>Weiterfahrt mit der Bahn</span>
				<span className="caption">{connectorFareText(journey.egress)}</span>
			</li>
		)}
	</ul>
)

interface JourneyChoice {
	selectedId: string | null
	selectable: boolean
	operatorBookHref: string | null
	options: FareOptions
	ownsDeutschlandTicket: boolean
	onSelect: (id: string) => void
}

const JourneySelection = ({ journey, complete, choice }: {
	journey: CompletedOperatorJourney
	complete: boolean
	choice: JourneyChoice
}) => {
	if (!choice.selectable || !complete) {
		return null
	}
	if (journey.id === choice.selectedId) {
		return <p className="caption">F&uuml;r den Gesamtpreis ausgew&auml;hlt.</p>
	}
	return (
		<button type="button" className="link" onClick={() => choice.onSelect(journey.id)}>
			Diese Gesamtreise verwenden
		</button>
	)
}

const JourneyBookings = ({ journey, choice }: { journey: CompletedOperatorJourney, choice: JourneyChoice }) => {
	const { options, ownsDeutschlandTicket } = choice
	const accessStation = journey.departureEndpoint.station
	const egressStation = journey.arrivalEndpoint.station
	return (
		<>
			{journey.access && accessStation && (
				<ExternalBookingAction
					className="book is-quiet"
					href={connectorHref({
						connector: journey.access, from: journey.origin, to: accessStation, options, ownsDeutschlandTicket,
					})}
				>
					Anreise bei bahn.de &ouml;ffnen
				</ExternalBookingAction>
			)}
			{choice.operatorBookHref && (
				<ExternalBookingAction className="book is-quiet" href={choice.operatorBookHref}>
					Anbieterfahrt buchen
				</ExternalBookingAction>
			)}
			{journey.egress && egressStation && (
				<ExternalBookingAction
					className="book is-quiet"
					href={connectorHref({
						connector: journey.egress, from: egressStation, to: journey.destination, options, ownsDeutschlandTicket,
					})}
				>
					Weiterfahrt bei bahn.de &ouml;ffnen
				</ExternalBookingAction>
			)}
		</>
	)
}

const OperatorJourneyCard = ({ journey, index, only, choice }: {
	journey: CompletedOperatorJourney
	index: number
	only: boolean
	choice: JourneyChoice
}) => {
	const fare = journey.fare
	const complete = fare.kind === 'complete'
	return (
		<section className="operator-journey">
			<div className="operator-journey-head">
				<h6>{journeyTitle(complete, only, index)}</h6>
				{fare.kind === 'complete' && (
					<strong className="num">{formatEuro(fare.total)} {'\u20ac'}</strong>
				)}
			</div>
			{complete && <JourneyTimes journey={journey} />}
			{fare.kind !== 'complete' && (
				<p className="notice is-warn">
					<AlertIcon /> Gesamtpreis unbekannt: {formatEuro(fare.operatorPrice)} {'\u20ac'}
					{' '}f&uuml;r die Anbieterfahrt; Bahnverbindung fehlt oder ist nur teilweise bepreist.
				</p>
			)}
			<JourneyChain journey={journey} />
			<JourneySelection journey={journey} complete={complete} choice={choice} />
			<JourneyBookings journey={journey} choice={choice} />
		</section>
	)
}

export const OperatorJourneyPanel = ({
	state, selectable = true, onRetry, ...choice
}: {
	state: Async<CompletedOperatorJourney[]>
	selectedId: string | null
	/** False for a comparison the traveller only reads: no journey becomes the leg's total. */
	selectable?: boolean
	operatorBookHref: string | null
	options: FareOptions
	ownsDeutschlandTicket: boolean
	onSelect: (id: string) => void
	onRetry: () => void
}) => {
	if (state.kind === 'loading') {
		return <p className="caption">Die App sucht passende Bahnverbindungen vor und nach der Anbieterfahrt ...</p>
	}
	if (state.kind === 'error') {
		return (
			<>
				<p className="error">Die Gesamtreise konnte nicht gepr&uuml;ft werden. {state.message}</p>
				<button type="button" className="link" onClick={onRetry}>Gesamtreise erneut pr&uuml;fen</button>
			</>
		)
	}
	if (state.kind === 'none') {
		return <p className="caption">Keine passende Bahnverbindung zur Anbieterfahrt gefunden.</p>
	}
	if (state.kind !== 'ready') {
		return null
	}

	const only = state.value.length === 1
	return (
		<div className="operator-journeys">
			{state.value.map((journey, index) => (
				<OperatorJourneyCard
					key={journey.id}
					journey={journey}
					index={index}
					only={only}
					choice={{ ...choice, selectable }}
				/>
			))}
			<p className="caption">
				Getrennte Tickets: mindestens 30 Minuten Puffer; Fahrgastrechte je Ticket.
			</p>
		</div>
	)
}
