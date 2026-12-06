import { useState } from 'react'
import { formatClock, formatDurationShort, formatEuro, OCCUPANCY_ATTRIBUTIVE } from '../lib/filters.js'
import { shortDate } from '../lib/labels.js'
import { connectionShopLink, dayShopLink } from '../lib/shop-link.js'
import { openShareSheet, shareButtonLabel, shareDay, type ShareOutcome } from '../lib/share.js'
import { rateLabel, type WatchDayRow } from '../lib/watch-view.js'
import type { AltFare, DayObservation, FareOptions, Station, WatchConnection } from '../lib/types.js'
import { AlertIcon, ExternalIcon, ShareIcon } from './Icons.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'

/** A day the background run has priced, so its observation is known. */
export type PricedRow = WatchDayRow & { observation: DayObservation }

type ObservedProvider = DayObservation['provider']

const DOT = ' \u00b7 '

const nativeMoney = (price: { amount: number, currency: string }): string => {
	const amount = Number.isInteger(price.amount)
		? String(price.amount)
		: price.amount.toFixed(2).replace('.', ',')
	return `${amount} ${price.currency}`
}

const changesLabel = (changes: number): string => {
	if (changes === 0) {
		return 'direkt'
	}
	return `${changes} Umstieg${changes === 1 ? '' : 'e'}`
}

/** The competing fare repeats the row's own price from the same operator. */
const repeatsObservation = (altFare: AltFare, provider: ObservedProvider, price: number): boolean =>
	altFare.operator === provider?.name && Math.abs(altFare.price - price) <= 0.005

const OccupancyBars = ({ level }: { level: number }) => (
	<span className="gauge">
		<span className={`load load-${level}`} aria-hidden="true">
			<span /><span /><span />
		</span>
		{OCCUPANCY_ATTRIBUTIVE[level]} Auslastung
	</span>
)

const BookingHint = ({ guidance }: { guidance: WatchDayRow['guidance'] }) => {
	if (!guidance) {
		return null
	}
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

const RowPrice = ({ price, provider, today }: { price: number, provider: ObservedProvider, today: string }) => (
	<div className="wr-price">
		<span className="num wr-fare">
			{provider?.originalPrice
				? <>{nativeMoney(provider.originalPrice)} <small>ca. {formatEuro(price)}&nbsp;&euro;</small></>
				: <>{formatEuro(price)}&nbsp;&euro;</>}
		</span>
		{provider && <span className="operator-tag">{provider.name}</span>}
		{/* Where the euro figure of a foreign fare comes from (P2): the
		    approximation is stored with the observation and was never said. */}
		{provider?.approximation && (
			<span className="caption wr-rate">{rateLabel(provider.approximation.observedOn, today)}</span>
		)}
	</div>
)

/**
 * The move, under the price the way idealo folds shipping in: a fare
 * is only news against the one it replaced, and a second column for
 * it would be empty on every day that has been priced once. Its own
 * grid cell, so at large text it takes a line rather than squeezing
 * the day beside it.
 */
const PriceMove = ({ previous, price }: { previous: number | null, price: number }) => {
	if (previous === null || previous === price) {
		return null
	}
	const moved = price - previous
	return (
		<span className={`caption wr-move${moved < 0 ? ' is-down' : ''}`}>
			{moved < 0 ? '\u2193' : '\u2191'} {formatEuro(Math.abs(moved))}&nbsp;&euro;
			{' seit '}{formatEuro(previous)}&nbsp;&euro;
		</span>
	)
}

const RowMeta = ({ connection }: { connection: WatchConnection | null }) => (
	<div className="wr-meta caption">
		{connection
			? (
				<>
					<span>
						{formatDurationShort(connection.durationMs)}
						{DOT}
						{changesLabel(connection.changes)}
						{connection.lines.length > 0 && `${DOT}${connection.lines.join(', ')}`}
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
)

const AltFareLine = ({ altFare, price, today }: { altFare: AltFare, price: number, today: string }) => (
	<div className="wr-alt caption">
		<span className="operator-tag">{altFare.operator}</span>
		{' '}
		<span className="num">
			{altFare.originalPrice
				? <>{nativeMoney(altFare.originalPrice)} (ca. {formatEuro(altFare.price)}&nbsp;&euro;)</>
				: <>{formatEuro(altFare.price)}&nbsp;&euro;</>}
		</span>
		{DOT}{formatClock(altFare.departure)}
		{DOT}{formatDurationShort(altFare.durationMs)}
		{altFare.departureStation.length > 0 && <>{' \u00b7 ab '}{altFare.departureStation}</>}
		{altFare.approximation && <>{DOT}{rateLabel(altFare.approximation.observedOn, today)}</>}
		{altFare.price < price - 0.01 && (
			<> {'\u00b7'} <strong>{formatEuro(price - altFare.price)}&nbsp;&euro; g&uuml;nstiger</strong></>
		)}
	</div>
)

const ShareDayButton = ({ isoDay, outcome, onShare }: {
	isoDay: string
	outcome: ShareOutcome | null
	onShare: () => void
}) => (
	<button
		type="button"
		className="wr-share"
		aria-label={outcome === 'unavailable'
			? `Tag teilen nicht m\u00f6glich: ${shortDate(isoDay)}`
			: `Tag teilen: ${shortDate(isoDay)}`}
		aria-live="polite"
		onClick={onShare}
	>
		<ShareIcon /> {shareButtonLabel(outcome, 'teilen', 'kopiert')}
	</button>
)

export const ResultRow = ({ row, origin, destination, options, ownsDeutschlandTicket, marked, today, alone }: {
	row: PricedRow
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
	const connection = observation.connection
	const providerOnly = observation.provider
	const altFare = row.altFare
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

			<RowPrice price={observation.price} provider={providerOnly} today={today} />

			<PriceMove previous={row.previousPrice} price={observation.price} />

			<RowMeta connection={connection} />

			{/*
			  * The competing fare, on the row it belongs to.
			  *
			  * Shown whether or not it wins: a traveller comparing two operators
			  * wants both numbers, and hiding the dearer one would make the
			  * Preise answer a question it was not asked. The saving is only
			  * stated when there is one.
			  */}
			{altFare && !repeatsObservation(altFare, providerOnly, observation.price) && (
				<AltFareLine altFare={altFare} price={observation.price} today={today} />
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
				<ShareDayButton isoDay={row.isoDay} outcome={shareOutcome} onShare={() => void share()} />
			</div>
		</li>
	)
}
