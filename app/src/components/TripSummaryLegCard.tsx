import { useState } from 'react'
import { formatClock, formatDuration } from '../lib/filters.js'
import { hasFlixLeg } from '../lib/flix-db-fares.js'
import { longDate, shortDate } from '../lib/labels.js'
import type { OperatorProvider, OperatorTrip } from '../lib/operators.js'
import { scoreConnection } from '../lib/score.js'
import type { SellerQuoteRegistry } from '../lib/seller-registry.js'
import { openShareSheet, shareButtonLabel, shareConnection, type ShareOutcome } from '../lib/share.js'
import { connectionShopLink } from '../lib/shop-link.js'
import type { Connection, FareOptions } from '../lib/types.js'
import { ConnectionRow, weakestLeg } from './ConnectionRow.js'
import { ShareIcon } from './Icons.js'
import { ProviderCheckoutAction } from './ProviderCheckoutAction.js'
import { useScoreSource, type ScoreSource } from './TripPanels.js'
import { useLegContext } from './TripSummaryLegContext.js'
import { operatorMoney } from './TripSummaryOperatorJourney.js'
import { LABELS, type SummaryLeg } from './TripSummaryShared.js'

type LegContext = ReturnType<typeof useLegContext>
type OperatorLink = LegContext['bookOperatorLink']

/*
 * The shop opens on the DAY, not on this departure - its
 * public URL takes a route and a date and nothing finer
 * (checked 2026-08-09: no ride parameter, and no booking
 * URL in its own API response). So the departure to pick
 * is named here rather than left to be hunted for.
 */
const OperatorShopHint = ({ leg, trip, link }: { leg: SummaryLeg, trip: OperatorTrip, link: OperatorLink }) => {
	if ((link?.precision ?? trip.booking?.precision) === 'fare') {
		return null
	}
	const narrowsToDestination = link?.precision === 'destination'
	return (
		<p className="caption">
			{narrowsToDestination && <>
				W&auml;hle dort {leg.origin.name}, {longDate(leg.isoDay)} und{' '}
			</>}
			{!narrowsToDestination && <>W&auml;hle dort </>}
			die Abfahrt {formatClock(trip.departure)}
			{trip.departureStation.length > 0 && <> ab {trip.departureStation}</>}.
		</p>
	)
}

/**
 * A leg bought from another operator.
 *
 * Rendered instead of the DB row, not beside it - the traveller chose
 * one train, and showing two would leave the price at the bottom
 * ambiguous. The hand-off below goes to that operator's own checkout.
 */
const OperatorLeg = ({ leg, trip, context, needsOperatorCompletion, sellerRegistry }: {
	leg: SummaryLeg
	trip: OperatorTrip
	context: LegContext
	needsOperatorCompletion: boolean
	sellerRegistry: SellerQuoteRegistry
}) => (
	<div className="summary-alt">
		<p className="hint">
			<span className="operator-tag">{trip.operator}</span>
			{' '}
			{needsOperatorCompletion && <span className="caption">Anbieterfahrt </span>}
			<strong className="num">{operatorMoney(trip)}</strong>
		</p>
		<p className="caption">
			{formatClock(trip.departure)}{'\u2013'}{formatClock(trip.arrival)}
			{', '}{formatDuration(trip.durationMs)}
			{', '}{trip.changes === 0 ? 'direkt' : `${trip.changes} Umstiege`}
			{trip.departureStation.length > 0 && <>{' \u00b7 ab '}{trip.departureStation}</>}
			{trip.className && <>{' \u00b7 '}{trip.className}</>}
			{trip.seatIncluded && !trip.className?.includes('Sitzplatz') && <>{' \u00b7 '}Sitzplatz inkl.</>}
		</p>
		{trip.priceApproximation && (
			<p className="caption">
				EZB-Kurs vom {longDate(trip.priceApproximation.observedOn)}.
				{' '}Karten- oder Fremdw&auml;hrungsgeb&uuml;hren sind nicht enthalten.
			</p>
		)}
		{/*
		  * Said plainly, because it is the one thing that differs from
		  * every other trip this app assembles: this leg is not bought at
		  * bahn.de, and a traveller who misses that buys the wrong ticket.
		  */}
		<p className="caption">
			{needsOperatorCompletion
				? 'Nur Anbieterfahrt; An- und Weiterfahrt fehlen.'
				: 'Buchung beim Anbieter, nicht bei bahn.de.'}
		</p>
		{context.bookOperatorHref && (
			<>
				<ProviderCheckoutAction
					href={context.bookOperatorHref}
					label={`Bei ${trip.operator} buchen`}
					checkout={sellerRegistry.checkout}
					prepareHref={() => context.refreshOperatorBooking(trip)}
					className="book"
				/>
				<OperatorShopHint leg={leg} trip={trip} link={context.bookOperatorLink} />
			</>
		)}
	</div>
)

/*
 * `expanded`, `shareOutcome` and the score source belong to the LegCard, not
 * to this row: the row unmounts while the leg shows an operator trip, and the
 * details, share answer and loaded score must survive switching to that trip
 * and back.
 */
const DbLegRow = ({
	leg, connection, effectiveOptions, searchFirstClass, ownsDeutschlandTicket, onTrack,
	expanded, onToggle, shareOutcome, setShareOutcome, scoreSource,
}: {
	leg: SummaryLeg
	connection: Connection
	effectiveOptions: FareOptions
	searchFirstClass: boolean
	ownsDeutschlandTicket: boolean
	onTrack?: () => void
	expanded: boolean
	onToggle: () => void
	shareOutcome: ShareOutcome | null
	setShareOutcome: (outcome: ShareOutcome) => void
	scoreSource: ScoreSource
}) => {
	const { table: delays, model, arrivalWindowModel } = scoreSource
	const punctual = weakestLeg(connection, delays)

	const share = async (): Promise<void> => {
		const outcome = await openShareSheet(shareConnection(
			connection,
			{ from: leg.origin, to: leg.destination },
			leg.isoDay,
			connectionShopLink(leg.origin, leg.destination, connection.departure, effectiveOptions, {
				direct: connection.changes === 0,
				ownsDeutschlandTicket,
			}),
			punctual,
		))
		setShareOutcome(outcome)
	}
	const inbound = leg.key === 'inbound'
	const trainNote = connection.endpoints
		? { trainNote: <>{inbound ? 'ab' : 'nach'} {inbound ? leg.origin.name : leg.destination.name}</> }
		: {}

	return (
		<ul className="connections">
			<ConnectionRow
				showArrivalSummary={false}
				connection={connection}
				expanded={expanded}
				// A second-class search can end on the first-class comparison row,
				// and `legHref` below already books that choice as `kl=1`. An
				// overview that then reads "2. Klasse" is the app disagreeing with
				// its own booking link. Same rule as the picker's rows: the fare
				// can raise the class, the query alone cannot lower it.
				firstClass={effectiveOptions.firstClass}
				showClass={effectiveOptions.firstClass !== searchFirstClass}
				{...trainNote}
				{...(connection.price === null && hasFlixLeg(connection) && { priceSlot: 'Siehe Buchungsoptionen' })}
				delays={delays}
				score={delays && model
					? scoreConnection(connection, delays, model, arrivalWindowModel ?? undefined)
					: null}
				action={(
					<>
						{onTrack && connection.changes > 0 && (
							<button type="button" className="chip-button" onClick={onTrack}>Live ansehen</button>
						)}
						<button
							type="button"
							className="chip-button summary-share"
							aria-label={shareOutcome === 'unavailable'
								? 'Verbindung teilen nicht m\u00f6glich'
								: 'Verbindung teilen'}
							aria-live="polite"
							onClick={() => void share()}
						>
							<ShareIcon /> {shareButtonLabel(shareOutcome, 'Teilen', 'Kopiert')}
						</button>
					</>
				)}
				onToggle={onToggle}
			/>
		</ul>
	)
}

/**
 * One leg as a card (2026-08 design): which direction and day, the chosen
 * train as the shared row, and Aendern. The itinerary stays one tap away
 * behind the row's own details control.
 */
export const LegCard = ({
	leg, roundTrip, operators, hiddenOperators, options, ownsDeutschlandTicket, sellerRegistry,
	searchFirstClass, onEdit, onTrack,
}: {
	leg: SummaryLeg
	roundTrip: boolean
	operators: OperatorProvider[]
	hiddenOperators: string[]
	options: FareOptions
	ownsDeutschlandTicket: boolean
	sellerRegistry: SellerQuoteRegistry
	/** The class the SEARCH asked for; a row in another class says its own. */
	searchFirstClass: boolean
	onEdit: () => void
	/** Opens the live journey companion, when this leg is a DB connection. */
	onTrack?: () => void
}) => {
	const scoreSource = useScoreSource()
	const [expanded, setExpanded] = useState(false)
	const [shareOutcome, setShareOutcome] = useState<ShareOutcome | null>(null)
	const context = useLegContext(leg, options, operators, hiddenOperators)
	const { connection, effectiveOptions } = context
	const trip = leg.operatorTrip

	return (
		<section className="card summary-leg">
			<div className="summary-leg-head">
				<span className="best-mark is-first-class summary-leg-chip">
					{roundTrip ? LABELS[leg.key] : 'Deine Fahrt'} {'\u00b7'} {shortDate(leg.isoDay)}
				</span>
				<button type="button" className="link-button caption" onClick={onEdit}>&Auml;ndern</button>
			</div>

			{trip && (
				<OperatorLeg
					leg={leg}
					trip={trip}
					context={context}
					needsOperatorCompletion={context.needsOperatorCompletion}
					sellerRegistry={sellerRegistry}
				/>
			)}

			{!trip && connection && (
				<DbLegRow
					leg={leg}
					connection={connection}
					effectiveOptions={effectiveOptions}
					searchFirstClass={searchFirstClass}
					ownsDeutschlandTicket={ownsDeutschlandTicket}
					onTrack={onTrack}
					expanded={expanded}
					onToggle={() => setExpanded(current => !current)}
					shareOutcome={shareOutcome}
					setShareOutcome={setShareOutcome}
					scoreSource={scoreSource}
				/>
			)}
			{!trip && !connection && (
				<p className="muted">
					Keine einzelne Verbindung vorhanden. Den Tagespreis buchst du &uuml;ber die Tages&uuml;bersicht bei bahn.de.
				</p>
			)}
		</section>
	)
}
