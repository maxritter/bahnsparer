import { useEffect, useState } from 'react'
import { formatClock, formatEuro } from '../lib/filters.js'
import { invalidateFareLadder } from '../lib/first-class-fares.js'
import { loadFlixBooking, type FlixBooking, type FlixBookingInput, type IndependentFare } from '../lib/flix-journey-booking.js'
import type { FlixTicketQuote } from '../lib/flix-ticket-quote.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'
import { AlertIcon } from './Icons.js'
import { withinCheckDeadline } from './TripSummaryShared.js'

const money = (price: number): string => `${formatEuro(price)}\u00a0\u20ac`
const QUOTE_LIFETIME = 5 * 60_000

const TicketConditions = ({ lines }: { lines: string[] }) => lines.length ? (
	<details className="check-more">
		<summary>Ticketbedingungen</summary>
		<ul>{[...new Set(lines)].map(text => <li key={text}>{text}</li>)}</ul>
	</details>
) : null

const DbQuote = ({ quote }: { quote: FlixTicketQuote }) => (
	<div className="flix-quote">
		<strong>{quote.partial ? 'DB-Teilpreis' : quote.mixedClass ? 'DB-Preis f\u00fcr den Klassenmix' : 'DB-Preis'} &middot; {money(quote.price)}</strong>
		{quote.parts.map((part, index) => (
			<div className="flix-ticket" key={index}>
				<span>{part.from} &rarr; {part.to}</span>
				<span>{part.issuer} &middot; {part.name} &middot; {part.firstClass ? '1.' : '2.'} Klasse &middot; {money(part.price)}</span>
				<TicketConditions lines={part.conditions} />
			</div>
		))}
		{quote.mixedClass && <p className="caption">Ein Abschnitt liegt in der 2. Klasse.</p>}
		{!quote.partial && !quote.bookable && <p className="caption">Buchbarkeit bei DB offen.</p>}
	</div>
)

const IndependentTickets = ({ fare }: { fare: IndependentFare }) => {
	const parts = fare.flixFirst ? [fare.flix, fare.db] : [fare.db, fare.flix]
	return (
		<div className="flix-quote">
			<strong>{fare.db?.href ? '2 Fahrkarten gesamt' : 'Flix inkl. Geb\u00fchr'} &middot; {money(fare.price)}</strong>
			{fare.db && <p className="notice is-warn"><AlertIcon /><span>
				<b>{fare.changeMinutes} Minuten zum Umsteigen in {fare.flixFirst ? fare.flix.to : fare.flix.from}</b><br />
				Bei getrennten Fahrkarten kann ein verpasster Anschluss ein neues Ticket kosten.
			</span></p>}
			{parts.map(ticket => ticket && (
				<div className="flix-ticket" key={ticket.from + ticket.to}>
					<span>{ticket.from} &rarr; {ticket.to}</span>
					<span>{formatClock(ticket.departure)} &middot; {ticket.name} &middot; {money(ticket.price)}</span>
					<TicketConditions lines={ticket.conditions} />
					{!!ticket.coveredHolders && <small className="caption">Mit Deutschlandticket abgedeckt &middot; {ticket.coveredHolders} Pers.</small>}
					{ticket.href && <ExternalBookingAction href={ticket.href} className="book is-quiet">
						{ticket === fare.flix ? 'Bei Flix zur Auswahl' : 'Zug bei DB ausw\u00e4hlen'}
					</ExternalBookingAction>}
					{ticket.href && <small className="caption">W&auml;hle die Abfahrt um {formatClock(ticket.departure)} Uhr.</small>}
				</div>
			))}
		</div>
	)
}

export const FlixJourneyBooking = ({ input, dbHref, title }: { input: FlixBookingInput, dbHref: string | null, title: string }) => {
	const [quote, setQuote] = useState<FlixBooking | null>(null)
	const [attempt, setAttempt] = useState(0)
	const [expired, setExpired] = useState(false)
	useEffect(() => {
		let active = true
		let expiry: ReturnType<typeof setTimeout> | undefined
		setQuote(null)
		setExpired(false)
		if (attempt && input.connection.refreshToken) invalidateFareLadder(input.api, input.connection.refreshToken, input.connection.departure, input.options)
		void withinCheckDeadline(loadFlixBooking({ ...input, refresh: attempt > 0 })).catch(() => ({ quoted: null, independent: null })).then(result => {
			if (!active) return
			setQuote(result)
			expiry = setTimeout(() => setExpired(true), QUOTE_LIFETIME)
		})
		const refreshOnReturn = () => {
			if (document.visibilityState === 'visible') setAttempt(value => value + 1)
		}
		document.addEventListener('visibilitychange', refreshOnReturn)
		return () => {
			active = false
			clearTimeout(expiry)
			document.removeEventListener('visibilitychange', refreshOnReturn)
		}
	}, [input, attempt])

	const current = expired ? null : quote
	const pending = !quote && !expired
	return (
		<section className="card flix-booking" aria-label={title}>
			<h3>{title}</h3>
			<p className="caption">{input.origin.name} &rarr; {input.destination.name}</p>
			{pending && <p role="status">Preise werden gepr&uuml;ft &hellip;</p>}
			{current?.quoted && <DbQuote quote={current.quoted} />}
			{current?.independent && <IndependentTickets fare={current.independent} />}
			{!pending && !current?.independent && <p className="caption">
				{expired ? 'Die Preisabfrage ist abgelaufen.' : 'Kein best\u00e4tigter Preis f\u00fcr die separate Buchung.'}
			</p>}
			{!pending && <div className="trip-actions">
				{dbHref && <ExternalBookingAction href={dbHref} className="book is-quiet">Bei DB pr&uuml;fen</ExternalBookingAction>}
				<button type="button" className="chip-button" onClick={() => setAttempt(value => value + 1)}>Preise aktualisieren</button>
			</div>}
		</section>
	)
}
