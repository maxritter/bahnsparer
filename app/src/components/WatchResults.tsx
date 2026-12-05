import { useState } from 'react'
import { formatClock, formatDurationShort, formatEuro, OCCUPANCY_ATTRIBUTIVE } from '../lib/filters.js'
import { shortDate } from '../lib/labels.js'
import { connectionShopLink, dayShopLink } from '../lib/shop-link.js'
import { openShareSheet, shareButtonLabel, shareDay, type ShareOutcome } from '../lib/share.js'
import { rateLabel, type WatchDayRow } from '../lib/watch-view.js'
import type { FareOptions, Station } from '../lib/types.js'
import { AlertIcon, ExternalIcon, ShareIcon } from './Icons.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'

/**
 * The fares the background run actually found, one row per travel day.
 *
 * Same columns as the day view's connection list - times, price, duration,
 * changes, the trains, how full they are - because a watch that only ever shows
 * one number is asking to be trusted about a train it never names. The row
 * books through the same `connectionShopLink` the trip summary uses, so the
 * hand-off cannot drift from the one the rest of the app makes.
 *
 * A watch is one direction. A round trip is saved as two watches, so there is
 * no second leg to lose here - which is why booking straight from a row is
 * right in this list and wrong in the trip flow's leg picker.
 */

type Order = 'price' | 'day'

const nativeMoney = (price: { amount: number, currency: string }): string => {
	const amount = Number.isInteger(price.amount)
		? String(price.amount)
		: price.amount.toFixed(2).replace('.', ',')
	return `${amount} ${price.currency}`
}

const OccupancyBars = ({ level }: { level: number }) => (
	<span className="gauge">
		<span className={`load load-${level}`} aria-hidden="true">
			<span /><span /><span />
		</span>
		{OCCUPANCY_ATTRIBUTIVE[level]} Auslastung
	</span>
)

const BookingHint = ({ guidance }: { guidance: WatchDayRow['guidance'] }) => {
	if (!guidance) return null
	if (guidance.kind === 'returned-low') {
		return (
			<div className="wr-guidance">
				<strong>Wieder am Tiefstpreis</strong>
				<span className="caption">
					Diesen Preis gab es schon einmal; keine Preisprognose.
				</span>
			</div>
		)
	}
	if (guidance.kind === 'above-prior-low') {
		return (
			<div className="wr-guidance">
				<strong>Schon g&uuml;nstiger gesehen</strong>
				<span className="caption">
					Tiefstpreis {formatEuro(guidance.low)}&nbsp;&euro; &middot; aktuell
					{' '}{formatEuro(guidance.difference)}&nbsp;&euro; dar&uuml;ber; keine Preisprognose.
				</span>
			</div>
		)
	}
}

const ResultRow = ({ row, origin, destination, options, ownsDeutschlandTicket, marked, today, alone }: {
	row: WatchDayRow
	origin: Station
	destination: Station
	options: FareOptions
	ownsDeutschlandTicket: boolean
	/** The day a tapped notification was about. */
	marked: boolean
	today: string
	/** The only priced day: "cheapest of one" is not a fact worth a badge. */
	alone: boolean
}) => {
	const [shareOutcome, setShareOutcome] = useState<ShareOutcome | null>(null)
	const observation = row.observation
	if (!observation) return null
	const connection = observation.connection
	const providerOnly = observation.provider
	const moved = row.previousPrice !== null && row.previousPrice !== observation.price
		? observation.price - row.previousPrice
		: null
	const share = async (): Promise<void> => {
		const outcome = await openShareSheet(shareDay(
			{ from: origin, to: destination },
			row.isoDay,
			observation.price,
			dayShopLink(origin, destination, row.isoDay, options, { ownsDeutschlandTicket }),
		))
		setShareOutcome(outcome)
	}

	return (
		<li
			className={`wr-row${row.cheapest ? ' is-cheapest' : ''}${marked ? ' is-marked' : ''}`}
			// The row a tapped alert was about. Announced, not merely tinted - the
			// traveller who arrived here from a notification has to find the fare it
			// quoted, and a colour is not an answer for a screen reader.
			aria-current={marked ? 'true' : undefined}
		>
			<div className="wr-when">
				<span className="wr-day">{shortDate(row.isoDay)}</span>
				{connection && (
					<span className="wr-times num">
						{formatClock(connection.departure)}&ndash;{formatClock(connection.arrival)}
					</span>
				)}
			</div>

			<div className="wr-price">
				<span className="num wr-fare">
					{providerOnly?.originalPrice
						? <>{nativeMoney(providerOnly.originalPrice)} <small>ca. {formatEuro(observation.price)}&nbsp;&euro;</small></>
						: <>{formatEuro(observation.price)}&nbsp;&euro;</>}
				</span>
				{providerOnly && <span className="operator-tag">{providerOnly.name}</span>}
				{/* Where the euro figure of a foreign fare comes from (P2): the
				    approximation is stored with the observation and was never said. */}
				{providerOnly?.approximation && (
					<span className="caption wr-rate">{rateLabel(providerOnly.approximation.observedOn, today)}</span>
				)}
			</div>

			{/*
			  * The move, under the price the way idealo folds shipping in: a fare
			  * is only news against the one it replaced, and a second column for
			  * it would be empty on every day that has been priced once. Its own
			  * grid cell, so at large text it takes a line rather than squeezing
			  * the day beside it.
			  */}
			{moved !== null && (
				<span className={`caption wr-move${moved < 0 ? ' is-down' : ''}`}>
					{moved < 0 ? '\u2193' : '\u2191'} {formatEuro(Math.abs(moved))}&nbsp;&euro;
					{' seit '}{formatEuro(row.previousPrice as number)}&nbsp;&euro;
				</span>
			)}

			<div className="wr-meta caption">
				{connection
					? (
						<>
							<span>
								{formatDurationShort(connection.durationMs)}
								{' \u00b7 '}
								{connection.changes === 0 ? 'direkt' : `${connection.changes} Umstieg${connection.changes === 1 ? '' : 'e'}`}
								{connection.lines.length > 0 && ` \u00b7 ${connection.lines.join(', ')}`}
							</span>
							{typeof connection.occupancy === 'number' && connection.occupancy > 0 && (
								<OccupancyBars level={connection.occupancy} />
							)}
						</>
					)
					// A price DB gave as an interval headline with no journey attached.
					// Naming that beats printing a departure the traveller cannot board.
					: <span>DB nennt zu diesem Preis keine einzelne Verbindung.</span>}
			</div>

			{/*
			  * The competing fare, on the row it belongs to.
			  *
			  * Shown whether or not it wins: a traveller comparing two operators
			  * wants both numbers, and hiding the dearer one would make the
			  * Preise answer a question it was not asked. The saving is only
			  * stated when there is one.
			  */}
			{row.altFare && (!providerOnly || row.altFare.operator !== providerOnly.name ||
				Math.abs(row.altFare.price - observation.price) > 0.005) && (
				<div className="wr-alt caption">
					<span className="operator-tag">{row.altFare.operator}</span>
					{' '}
					<span className="num">
						{row.altFare.originalPrice
							? <>{nativeMoney(row.altFare.originalPrice)} (ca. {formatEuro(row.altFare.price)}&nbsp;&euro;)</>
							: <>{formatEuro(row.altFare.price)}&nbsp;&euro;</>}
					</span>
					{' \u00b7 '}{formatClock(row.altFare.departure)}
					{' \u00b7 '}{formatDurationShort(row.altFare.durationMs)}
					{row.altFare.departureStation.length > 0 && <>{' \u00b7 ab '}{row.altFare.departureStation}</>}
					{row.altFare.approximation && <>{' \u00b7 '}{rateLabel(row.altFare.approximation.observedOn, today)}</>}
					{row.altFare.price < observation.price - 0.01 && (
						<> {'\u00b7'} <strong>{formatEuro(observation.price - row.altFare.price)}&nbsp;&euro; g&uuml;nstiger</strong></>
					)}
				</div>
			)}

			{row.cheapest && !alone && <span className="wr-badge">G&uuml;nstigster Tag</span>}

			<BookingHint guidance={row.guidance} />

			{connection?.disruption === 'HOCH' && (
				// Only HOCH. A NIEDRIG notice rides on every connection of a
				// Bauarbeiten weekend and names lines the journey never touches.
				<p className="notice is-warn wr-notice">
					<AlertIcon /> DB meldet eine St&ouml;rung f&uuml;r diese Verbindung.
				</p>
			)}

			<div className="wr-actions">
				{connection && (
					<ExternalBookingAction
						className="wr-book"
						href={connectionShopLink(origin, destination, connection.departure, options, {
							direct: connection.changes === 0,
							ownsDeutschlandTicket,
						})}
					>
						<ExternalIcon />
						buchen
						<span className="sr-only">
							{' auf bahn.de: '}
							{' '}{shortDate(row.isoDay)}, {formatClock(connection.departure)} Uhr,
							{' '}{formatEuro(observation.price)} Euro
						</span>
					</ExternalBookingAction>
				)}
				<button
					type="button"
					className="wr-share"
					aria-label={shareOutcome === 'unavailable'
						? `Tag teilen nicht m\u00f6glich: ${shortDate(row.isoDay)}`
						: `Tag teilen: ${shortDate(row.isoDay)}`}
					aria-live="polite"
					onClick={() => void share()}
				>
					<ShareIcon /> {shareButtonLabel(shareOutcome, 'teilen', 'kopiert')}
				</button>
			</div>
		</li>
	)
}

export const WatchResults = ({ rows, origin, destination, options, ownsDeutschlandTicket, markedDay, today }: {
	rows: WatchDayRow[]
	origin: Station
	destination: Station
	options: FareOptions
	ownsDeutschlandTicket: boolean
	markedDay?: string | null
	/** For naming the day of a foreign fare's exchange rate in words. */
	today: string
}) => {
	const [order, setOrder] = useState<Order>('price')

	const priced = rows.filter(row => row.observation !== null)
	const waiting = rows.length - priced.length
	const sorted = [...priced].sort((a, b) => (order === 'price'
		// Ties go to the earlier travel day: two days at 39,99 are not equally
		// useful, and the nearer one is the one a traveller can still plan around.
		? (a.observation as { price: number }).price - (b.observation as { price: number }).price ||
			a.isoDay.localeCompare(b.isoDay)
		: a.isoDay.localeCompare(b.isoDay)))

	if (priced.length === 0) {
		return (
			<p className="caption wr-empty">
					Noch kein Tag gepr&uuml;ft; erste Preise erscheinen nach der Pr&uuml;fung.
			</p>
		)
	}

	return (
		<div className="watch-results">
			<div className="wr-head">
				{/* No caption here (store review, 2026-09-08): the card head names
				    the class, the disclosure line counts the priced days, and the
				    Preise tab says that a watched price is not a booked one. */}
				{/* Two adjacent pills rather than a select: there are exactly two
				    answers, and a dropdown hides the one that is not chosen. */}
				<div className="wr-sort" role="group" aria-label="Sortierung">
					<button
						type="button" className="chip-button"
						aria-pressed={order === 'price'}
						onClick={() => setOrder('price')}
					>
						Preis
					</button>
					<button
						type="button" className="chip-button"
						aria-pressed={order === 'day'}
						onClick={() => setOrder('day')}
					>
						Datum
					</button>
				</div>
			</div>

			<ul className="wr-list">
				{sorted.map(row => (
					<ResultRow
						key={row.isoDay}
						row={row}
						origin={origin}
						destination={destination}
						options={options}
						ownsDeutschlandTicket={ownsDeutschlandTicket}
						marked={markedDay === row.isoDay}
						today={today}
						alone={priced.length === 1}
					/>
				))}
			</ul>

			{waiting > 0 && (
				// One line, not twenty empty rows. A day without a price has not been
				// checked yet - there is no stored state for "checked and DB had
				// nothing", so an empty row would claim a result nobody measured.
				<p className="caption wr-waiting">
					Noch {waiting} {waiting === 1 ? 'Tag' : 'Tage'} offen. Pro Durchlauf
					pr&uuml;ft die App sechs Tage.
				</p>
			)}
		</div>
	)
}
