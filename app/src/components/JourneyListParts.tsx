import { useEffect, useRef, type InputHTMLAttributes, type ReactNode } from 'react'
import type { JourneyStatus, TrackedJourney, TrackedLeg } from '../lib/journeys.js'
import { formatEuro } from '../lib/filters.js'
import { longDate } from '../lib/labels.js'
import { bookingDetailRows, bookingFacts } from './JourneyListBooking.js'
import { DB_ACCOUNT, FACT_SEPARATOR, NOT_CAPTURED } from './JourneyListFormat.js'

export const BookingFacts = ({ journey }: { journey: TrackedJourney }) => {
	const facts = bookingFacts(journey)
	const rows = bookingDetailRows(journey)
	if (facts.length === 0 && !journey.bookedAt && rows.length === 0) {
		return null
	}
	return (
		<div className="journey-booking-facts">
			{facts.length > 0 && <p>{facts.join(FACT_SEPARATOR)}</p>}
			{journey.bookedAt && (
				<p className="caption">
					Gebucht am {longDate(new Date(journey.bookedAt).toISOString().slice(0, 10))}
				</p>
			)}
			{rows.length > 0 && (
				<div className="booking-rows" role="group" aria-label="Buchungsdetails">
					{rows.map(row => (
						<div className="booking-row" key={`${row.label}-${row.value}`}>
							<span className="caption">{row.label}</span>
							<strong className={row.numeric ? 'num' : undefined}>{row.value}</strong>
						</div>
					))}
				</div>
			)}
		</div>
	)
}

/** The ticket context that changes how a future train can be chosen. */
export const ExistingTicketFacts = ({ journey }: { journey: TrackedJourney }) => {
	const ticket = journey.existingTicket
	if (!ticket) {
		return null
	}
	return (
		<div className="journey-existing-ticket">
			<span className="best-mark is-flexpreis">Flex-Ticket</span>
			<p className="caption">
				{ticket.source === DB_ACCOUNT
					? 'G\u00fcltigkeit aus der DB-Buchung best\u00e4tigt.'
					: 'Manuell eingetragen; G\u00fcltigkeit f\u00fcr den gew\u00e4hlten Zug selbst best\u00e4tigt.'}
			</p>
			<p className="caption">
				{ticket.boughtWithDb
					? 'BahnBonus bei DB-Kauf m\u00f6glich \u00b7 nicht verrechnet'
					: 'Nicht bei DB gekauft \u00b7 kein BahnBonus-Wert verrechnet'}
			</p>
		</div>
	)
}

const platformSuffix = (platform: string | null | undefined): string => (platform ? ` \u00b7 Gl. ${platform}` : '')

const ItineraryLeg = ({ leg }: { leg: TrackedLeg }) => (
	<>
		<div className="journey-leg-head">
			<strong>{leg.line}</strong>
			{leg.direction && <span className="caption">Richtung {leg.direction}</span>}
		</div>
		<p>
			<time dateTime={leg.departure}>{leg.departure.slice(11, 16)}</time>
			{' '}{leg.from}{platformSuffix(leg.fromPlatformActual ?? leg.fromPlatform)}
		</p>
		<p>
			<time dateTime={leg.arrival}>{leg.arrival.slice(11, 16)}</time>
			{' '}{leg.to}{platformSuffix(leg.toPlatformActual ?? leg.toPlatform)}
		</p>
	</>
)

export const Itinerary = ({ journey }: { journey: TrackedJourney }) => (
	<details className="disclosure journey-itinerary">
		<summary>
			<strong>Verbindung und Gleise</strong>
			<span className="caption">{journey.legs.length} {journey.legs.length === 1 ? 'Zug' : 'Z\u00fcge'}</span>
		</summary>
		<ol>
			{journey.legs.map((leg, index) => (
				<li key={`${leg.departure}-${leg.line}-${index}`}>
					<ItineraryLeg leg={leg} />
				</li>
			))}
		</ol>
	</details>
)

const NotCapturedNote = ({ importedFromDb }: { importedFromDb: boolean }) => (
	<p className="caption">
		{importedFromDb
			? 'F\u00fcr diese Fahrt liegt keine tats\u00e4chliche Ankunft vor.'
			: <>
					Keine tats&auml;chliche Ankunft erfasst; Versp&auml;tung nicht nachtr&auml;glich berechenbar.
			</>}
	</p>
)

export const StatusNote = ({ journey, status }: { journey: TrackedJourney, status: JourneyStatus }) => {
	const importedFromDb = journey.source?.kind === DB_ACCOUNT
	return (
		<>
			{importedFromDb && <p className="caption journey-source">Aus DB-Konto &uuml;bernommen</p>}
			{status === NOT_CAPTURED && <NotCapturedNote importedFromDb={importedFromDb} />}
			{status === 'gebucht' && (
				<p className="caption">
					Bahnsparer versucht am Reisetag, die tats&auml;chliche Ankunft aufzuzeichnen.
				</p>
			)}
			{status === 'laeuft' && (
				<p className="caption">
					Die Fahrt l&auml;uft. Bahnsparer wartet auf die tats&auml;chliche Ankunft.
				</p>
			)}
		</>
	)
}

export const LiveJourneyRow = ({ children }: { children: ReactNode }) => {
	const ref = useRef<HTMLLIElement>(null)
	useEffect(() => {
		ref.current?.scrollIntoView?.({ block: 'start' })
	}, [])
	return <li ref={ref} className="journey-card is-live journey-live">{children}</li>
}

/** A euro amount, or the given placeholder text when the amount is unknown. */
export const EuroAmount = ({ amount, missing }: { amount: number | null, missing: string }) => (
	amount === null ? <>{missing}</> : <>{formatEuro(amount)}&nbsp;&euro;</>
)

/** A euro amount input with its visible label, shared by the fare and refund editors. */
export const MoneyField = ({ label, inputProps }: {
	label: string
	inputProps: InputHTMLAttributes<HTMLInputElement>
}) => (
	<label className="claim-fare">
		<span>{label}</span>
		<span className="claim-money">
			<input type="text" inputMode="decimal" {...inputProps} />
			<span className="claim-currency" aria-hidden="true">&euro;</span>
		</span>
	</label>
)
