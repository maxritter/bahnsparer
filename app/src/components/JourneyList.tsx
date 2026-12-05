import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { todayInBerlin } from '../lib/calendar.js'
import {
	arrivalDelayMinutes, bookedJourneyLegs, effectiveJourneyPrice, journeyCompensation, journeyStatus, parseFareDraft,
	scheduledArrival, type TrackedJourney,
} from '../lib/journeys.js'
import { DELAY_25_MIN, DELAY_50_MIN, MIN_PAYOUT_EUR } from '../lib/fahrgastrechte.js'
import { delayLabel, formatClock, formatEuro } from '../lib/filters.js'
import { journeySaving } from '../lib/journey-stats.js'
import { BAHNCARD_LABELS, longDate, shortDate, travellerSummary } from '../lib/labels.js'
import { DB_PAST_JOURNEYS_URL, openShareSheet, shareButtonLabel, shareClaimFacts, type ShareOutcome } from '../lib/share.js'
import type { Watch } from '../lib/types.js'
import { ClaimGuideDialog } from './ClaimGuideDialog.js'
import { AlertIcon, InfoIcon } from './Icons.js'
import { JourneyActions } from './JourneyRefresh.js'
import { JourneyTravelFacts } from './JourneyTravelFacts.js'
import { ProductEmptyState } from './ProductEmptyState.js'

export const JOURNEY_ARCHIVE_AFTER_MS = 30 * 24 * 60 * 60 * 1000

const route = (journey: TrackedJourney): string =>
	`${journey.legs[0].from} \u2192 ${journey.legs[journey.legs.length - 1].to}`

/** "ICE 599 -> ICE 1601": the trains as ridden, at most three named. */
const trainChain = (journey: TrackedJourney): string => {
	const lines = journey.legs.map(leg => leg.line)
	return lines.slice(0, 3).join(' \u2192 ') + (lines.length > 3 ? ' \u2026' : '')
}

const changesLabel = (journey: TrackedJourney): string => {
	const changes = journey.legs.length - 1
	return changes === 0 ? 'Direkt' : changes === 1 ? '1 Umstieg' : `${changes} Umstiege`
}

const sourceLabel = (journey: TrackedJourney): string | null => {
	if (journey.farePaidEur === null) return null
	if (journey.fareSource === 'search') return 'aus der Suche \u00fcbernommen'
	if (journey.fareSource === 'db-account') return 'aus der DB-Buchung \u00fcbernommen'
	if (journey.fareSource === 'manual') return 'manuell eingetragen'
	return null
}

const countLabel = (count: number): string => `${count} ${count === 1 ? 'Fahrt' : 'Fahrten'}`

/** "Di, 1. Sep. 00:00", the Berlin reading of a stored instant. */
const stamp = (iso: string): string => `${shortDate(todayInBerlin(new Date(iso)))} ${formatClock(iso)}`

/**
 * How long the ticket is valid. DB sends both ends together, but a half answer
 * is still worth reading once a delay has lifted the Zugbindung.
 */
const validityLabel = (from?: string, until?: string): string | null => {
	if (from && until) return `${stamp(from)} bis ${stamp(until)}`
	if (from) return `ab ${stamp(from)}`
	if (until) return `bis ${stamp(until)}`
	return null
}

/*
 * DB's own seat wording, unchanged. `plaetzeBeschreibung` already reads as a
 * place ("51", "Sitzplatz 51, Fenster"), so prefixing "Platz" risks saying it
 * twice - and the ride view shows the same value, which must not read
 * differently one screen away.
 */
const seatLabel = (reservation: { coach: string | null, seats: string | null }): string | null => {
	const parts = [
		reservation.coach ? `Wagen ${reservation.coach}` : null,
		reservation.seats,
	].filter((one): one is string => one !== null && one !== '')
	return parts.length > 0 ? parts.join(' \u00b7 ') : null
}

/**
 * The rest of what a paid DB order carries (5c, 2026-09 design): validity,
 * direction, the reserved seat, wheelchair spaces and the order number the DB
 * claim form asks for first. A row the DB did not answer is left out entirely -
 * unknown stays unknown rather than reading as "none".
 */
const bookingDetailRows = (journey: TrackedJourney): Array<{ label: string, value: string, numeric?: boolean }> => {
	const booking = journey.booking
	const rows: Array<{ label: string, value: string, numeric?: boolean }> = []
	const validity = validityLabel(booking?.validFrom, booking?.validUntil)
	if (validity) rows.push({ label: 'Ticket g\u00fcltig', value: validity })
	if (booking?.direction) {
		rows.push({ label: 'Richtung', value: booking.direction === 'return' ? 'R\u00fcckfahrt' : 'Hinfahrt' })
	}
	const seats = journey.legs
		.map(leg => ({ line: leg.line, seat: leg.reservation ? seatLabel(leg.reservation) : null }))
		.filter((one): one is { line: string, seat: string } => one.seat !== null)
	for (const one of seats) {
		rows.push({ label: seats.length > 1 ? `Platz ${one.line}` : 'Dein Platz', value: one.seat })
	}
	if (booking?.wheelchairSpaces) {
		rows.push({ label: 'Rollstuhlpl\u00e4tze', value: String(booking.wheelchairSpaces), numeric: true })
	}
	if (booking?.orderNumber) {
		rows.push({ label: 'Auftragsnummer', value: booking.orderNumber, numeric: true })
	}
	return rows
}

const BookingFacts = ({ journey }: { journey: TrackedJourney }) => {
	const facts: string[] = []
	if (journey.booking?.offerName) facts.push(journey.booking.offerName)
	if (journey.booking?.travelClass) {
		facts.push(journey.booking.travelClass === 'first' ? '1. Klasse' : '2. Klasse')
	}
	if (journey.booking?.travellerCount) {
		facts.push(journey.booking.travellerCount === 1
			? '1 reisende Person'
			: `${journey.booking.travellerCount} Reisende`)
	}
	if (facts.length === 0 && journey.options) {
		facts.push(journey.options.firstClass ? '1. Klasse' : '2. Klasse')
		facts.push(travellerSummary(journey.options.travellers.map(one => one.type)))
		const cards = journey.options.travellers
			.map(one => one.bahncard ? BAHNCARD_LABELS[one.bahncard] : null)
			.filter((value): value is string => value !== null)
		facts.push(...Array.from(new Set(cards)))
	}

	const rows = bookingDetailRows(journey)
	if (facts.length === 0 && !journey.bookedAt && rows.length === 0) return null
	return (
		<div className="journey-booking-facts">
			{facts.length > 0 && <p>{facts.join(' \u00b7 ')}</p>}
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
const ExistingTicketFacts = ({ journey }: { journey: TrackedJourney }) => {
	const ticket = journey.existingTicket
	if (!ticket) return null
	return (
		<div className="journey-existing-ticket">
			<span className="best-mark is-flexpreis">Flex-Ticket</span>
			<p className="caption">
				{ticket.source === 'db-account'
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

const Itinerary = ({ journey }: { journey: TrackedJourney }) => (
	<details className="disclosure journey-itinerary">
		<summary>
			<strong>Verbindung und Gleise</strong>
			<span className="caption">{journey.legs.length} {journey.legs.length === 1 ? 'Zug' : 'Z\u00fcge'}</span>
		</summary>
		<ol>
			{journey.legs.map((leg, index) => {
				const fromPlatform = leg.fromPlatformActual ?? leg.fromPlatform
				const toPlatform = leg.toPlatformActual ?? leg.toPlatform
				return (
					<li key={`${leg.departure}-${leg.line}-${index}`}>
						<div className="journey-leg-head">
							<strong>{leg.line}</strong>
							{leg.direction && <span className="caption">Richtung {leg.direction}</span>}
						</div>
						<p>
							<time dateTime={leg.departure}>{leg.departure.slice(11, 16)}</time>
							{' '}{leg.from}{fromPlatform ? ` \u00b7 Gl. ${fromPlatform}` : ''}
						</p>
						<p>
							<time dateTime={leg.arrival}>{leg.arrival.slice(11, 16)}</time>
							{' '}{leg.to}{toPlatform ? ` \u00b7 Gl. ${toPlatform}` : ''}
						</p>
					</li>
				)
			})}
		</ol>
	</details>
)

/**
 * The compensation estimate as one green card (F7, 2026-08 design): amount,
 * the rule it follows, the two actions, and the collected facts one level down.
 * Bahnsparer files nothing - the DB decides, and the card says so.
 */
const Claim = ({ journey }: { journey: TrackedJourney }) => {
	const [shareOutcome, setShareOutcome] = useState<ShareOutcome | null>(null)
	const delay = arrivalDelayMinutes(journey)
	const compensation = journeyCompensation(journey)
	if (delay === null || delay < DELAY_25_MIN) return null

	const booked = bookedJourneyLegs(journey)
	const plannedLast = booked[booked.length - 1]
	const actualLast = journey.legs[journey.legs.length - 1]
	const bookedChain = booked.map(one => one.line).join(' \u2192 ')
	const actualChain = journey.legs.map(one => one.line).join(' \u2192 ')
	const rate = delay >= DELAY_50_MIN ? 50 : 25
	const from = delay >= DELAY_50_MIN ? delayLabel(DELAY_50_MIN) : `${DELAY_25_MIN} min`
	const share = async (): Promise<void> => setShareOutcome(await openShareSheet(shareClaimFacts(journey)))
	const claim = journey.booking?.claim
	const filed = claim?.filedCount ?? 0
	const orderNumber = journey.booking?.orderNumber
	/*
	 * Where the traveller stands in the claim (9a, 2026-09-18), from what the
	 * app knows and nothing else: a recorded reimbursement, a claim the DB
	 * account reports, or facts shared in this session. The step that is "now"
	 * is the first one without evidence; nothing is ticked on a guess.
	 */
	const sharedNow = shareOutcome === 'shared' || shareOutcome === 'copied'
	const claimStep = typeof journey.compensationReceivedEur === 'number'
		? 4
		: filed > 0 ? 3 : sharedNow ? 2 : 1
	return (
		<div className="claim">
			<div className="claim-head">
				<h3>M&ouml;gliche Entsch&auml;digung</h3>
				{compensation && !compensation.belowMinimum && (
					<strong className="num claim-amount">{formatEuro(compensation.gross)}&nbsp;&euro;</strong>
				)}
			</div>
			<p className="caption claim-rule">
				{rate}&nbsp;% {journey.farePaidEur !== null
					? <>von {formatEuro(journey.farePaidEur)}&nbsp;&euro;</>
					: 'des Fahrpreises'} ab {from} Versp&auml;tung
				{' \u00b7 '}unverbindliche Sch&auml;tzung, die DB entscheidet.
			</p>
			<p className="caption claim-note">
				{delay < DELAY_50_MIN && <>Ab {delayLabel(DELAY_50_MIN)} Versp&auml;tung w&auml;ren es 50&nbsp;%. </>}
				{compensation?.belowMinimum
					? <>Betr&auml;ge unter {MIN_PAYOUT_EUR}&nbsp;&euro; werden nicht ausgezahlt.</>
					: <>Gilt f&uuml;r Einzelfahrkarten.</>}
			</p>
			{/*
			  * What DB itself says about this order (5a/5b, 2026-09 design). The
			  * app's own estimate stays the headline figure; DB's verdict is a
			  * quiet row beneath it, and a claim that already exists turns the
			  * primary action into a pointer rather than a second submission.
			  */}
			{claim?.possible === true && filed === 0 && (
				<div className="claim-row">
					<span className="caption">Laut DB-Konto</span>
					<strong>Anspruch m&ouml;glich</strong>
				</div>
			)}
			{orderNumber && (
				<div className="claim-row">
					<span className="caption">Auftragsnummer</span>
					<strong className="num">{orderNumber}</strong>
				</div>
			)}
			{filed > 0 && (
				<p className="notice">
					<InfoIcon />
					<span>
							DB-Antrag liegt vor.
						{claim?.multipleAllowed === true
							? <> Ein weiterer ist m&ouml;glich.</>
							: <> Ein zweiter ist nicht n&ouml;tig.</>}
					</span>
				</p>
			)}
			<ol className="check-steps claim-progress" aria-label={'Schritte zur Entsch\u00e4digung'}>
				{['Fakten', 'DB-Antrag', 'Erstattung'].map((name, index) => {
					const step = index + 1
					return (
						<li
							key={name}
							className={step < claimStep ? 'is-done' : step === claimStep ? 'is-now' : ''}
							aria-current={step === claimStep ? 'step' : undefined}
						>
							{step} {name}
						</li>
					)
				})}
			</ol>
			<div className="claim-actions">
				<button type="button" className="book is-quiet" aria-live="polite" onClick={() => void share()}>
					{shareButtonLabel(shareOutcome, 'Fakten teilen', 'Fakten kopiert')}
				</button>
				{/* One tap to DB's own flow; the dialog stays as the map for anyone
				    unsure what awaits there. */}
				<a
					className={filed > 0 ? 'book is-quiet' : 'book'}
					href={DB_PAST_JOURNEYS_URL}
					target="_blank"
					rel="noreferrer"
				>
					{filed > 0 ? 'Antrag ansehen' : 'Zum DB-Antrag'}
				</a>
			</div>
			<ClaimGuideDialog />
			{/* The same facts shareClaimFacts sends, laid out as rows rather than
			  * prose - what leaves the device is what the traveller just read. */}
			<details className="disclosure claim-details">
				<summary>
					<strong>Erfasste Fakten f&uuml;r den Antrag</strong>
					<span className="caption">Z&uuml;ge, Zeiten, Versp&auml;tung</span>
				</summary>
				<div className="claim-facts">
					<strong>
						{booked[0].from} &rarr; {plannedLast.to} &middot; {longDate(plannedLast.arrival.slice(0, 10))}
					</strong>
					<dl>
						<div>
							<dt>Gebuchte Z&uuml;ge</dt>
							<dd className="num">{bookedChain}</dd>
						</div>
						{actualChain !== bookedChain && (
							<div>
								<dt>Tats&auml;chlich gefahren</dt>
								<dd className="num">{actualChain}</dd>
							</div>
						)}
						<div>
							<dt>Planm&auml;&szlig;ige Ankunft</dt>
							<dd className="num">{formatClock(plannedLast.arrival)} Uhr</dd>
						</div>
						<div>
							<dt>Tats&auml;chliche Ankunft</dt>
							<dd className="num">
								{actualLast.actualArrival ? `${formatClock(actualLast.actualArrival)} Uhr` : 'nicht erfasst'}
							</dd>
						</div>
						<div>
							<dt>Versp&auml;tung</dt>
							<dd className="num">{delayLabel(delay)}</dd>
						</div>
						<div>
							<dt>Fahrpreis</dt>
							<dd className="num">
								{journey.farePaidEur === null
									? 'nicht eingetragen'
									: <>{formatEuro(journey.farePaidEur)}&nbsp;&euro;</>}
							</dd>
						</div>
					</dl>
				</div>
			</details>
		</div>
	)
}

/**
 * Money that actually arrived stays separate from the statutory estimate.
 * Only this traveller-entered amount may reduce the ticket price in the
 * journey balance; a possible or filed claim never does.
 */
const JourneyBalance = ({ journey, onCompensation }: {
	journey: TrackedJourney
	onCompensation?: (amount: number | null) => void
}) => {
	const received = typeof journey.compensationReceivedEur === 'number'
		? journey.compensationReceivedEur
		: null
	const [editing, setEditing] = useState(false)
	const [draft, setDraft] = useState(received === null ? '' : String(received))
	const [error, setError] = useState<string | null>(null)
	const effective = effectiveJourneyPrice(journey)
	const delay = arrivalDelayMinutes(journey)
	const claimRelevant = delay !== null && delay >= DELAY_25_MIN
	const accountClaim = journey.booking?.claim?.possible === true ||
		(journey.booking?.claim?.filedCount ?? 0) > 0
	if (!claimRelevant && !accountClaim && received === null) return null

	const edit = (): void => {
		setDraft(received === null ? '' : String(received))
		setError(null)
		setEditing(true)
	}
	const submit = (event: React.FormEvent): void => {
		event.preventDefault()
		const parsed = parseFareDraft(draft)
		if (parsed === null || !Number.isFinite(parsed) || parsed <= 0) {
			setError('Gib den tats\u00e4chlich erhaltenen Betrag gr\u00f6\u00dfer als 0 Euro ein.')
			return
		}
		setError(null)
		onCompensation?.(parsed)
		setEditing(false)
	}

	return (
		<div className="journey-balance-block">
			{received !== null && (
				<section className="journey-balance" aria-label="Deine Reisebilanz">
					<h3>Deine Reisebilanz</h3>
					<dl>
						<div>
							<dt>Ticket</dt>
							<dd className="num">
								{journey.farePaidEur === null
									? 'nicht eingetragen'
									: <>{formatEuro(journey.farePaidEur)}&nbsp;&euro;</>}
							</dd>
						</div>
						<div>
							<dt>Erhaltene Erstattung</dt>
							<dd className="num journey-balance-minus">
								{'\u2212'}{formatEuro(received)}&nbsp;&euro;
							</dd>
						</div>
						<div className="journey-balance-total">
							<dt>Effektiver Reisepreis</dt>
							<dd className="num">
								{effective === null
									? 'Fahrpreis fehlt'
									: <>{formatEuro(effective)}&nbsp;&euro;</>}
							</dd>
						</div>
					</dl>
					<p className="caption">BahnBonus-Punkte werden nicht als Geldwert verrechnet.</p>
				</section>
			)}

			{onCompensation && !editing && (
				<button type="button" className="book is-quiet" onClick={edit}>
					{received === null ? 'Erstattung eintragen' : 'Erstattung \u00e4ndern'}
				</button>
			)}
			{onCompensation && editing && (
				<form className="journey-compensation-editor" onSubmit={submit}>
					<label className="claim-fare">
						<span>Tats&auml;chlich erhaltene Erstattung</span>
						<span className="claim-money">
							<input
								type="text"
								inputMode="decimal"
								aria-label={'Tats\u00e4chlich erhaltene Erstattung'}
								value={draft}
								placeholder="z. B. 44,95"
								onChange={event => { setDraft(event.target.value); setError(null) }}
							/>
							<span className="claim-currency" aria-hidden="true">&euro;</span>
						</span>
					</label>
					<p className="caption">Trage nur Geld ein, das du bereits erhalten hast.</p>
					{error && <p className="error" role="alert">{error}</p>}
					<div className="journey-fare-actions">
						<button type="submit" className="is-primary">Erstattung speichern</button>
						<button type="button" className="text-action" onClick={() => setEditing(false)}>
							Abbrechen
						</button>
						{received !== null && (
							<button
								type="button"
								className="text-action"
								onClick={() => { onCompensation(null); setEditing(false) }}
							>
								Erstattung entfernen
							</button>
						)}
					</div>
				</form>
			)}
		</div>
	)
}

/**
 * The fare as one caption line with its source and the edit link (F2/F7);
 * the editor, the round-trip hint and the validation open in place.
 */
const JourneyFare = ({ journey, watches, onFare }: {
	journey: TrackedJourney
	watches: Watch[]
	onFare: (fare: number | null) => void
}) => {
	const [editing, setEditing] = useState(false)
	const [draft, setDraft] = useState(
		journey.farePaidEur === null ? '' : String(journey.farePaidEur))
	const [error, setError] = useState<string | null>(null)
	const saving = journeySaving(journey, watches)
	const fareLabel = sourceLabel(journey)

	const submit = (event: React.FormEvent) => {
		event.preventDefault()
		const parsed = parseFareDraft(draft)
		if (parsed !== null && (!Number.isFinite(parsed) || parsed <= 0)) {
			setError('Gib einen Fahrpreis gr\u00f6\u00dfer als 0 Euro ein.')
			return
		}
		setError(null)
		onFare(parsed)
		setEditing(false)
	}
	const edit = (): void => {
		setDraft(journey.farePaidEur === null ? '' : String(journey.farePaidEur))
		setError(null)
		setEditing(true)
	}

	return (
		<div className="journey-fare">
			<p className="caption journey-fare-line">
				{journey.farePaidEur === null
					? <>Fahrpreis nicht bekannt</>
					: (
						<>
							<strong className="num journey-fare-value">{formatEuro(journey.farePaidEur)}&nbsp;&euro;</strong>
							{fareLabel && <> {'\u00b7'} {fareLabel}</>}
						</>
					)}
				{!editing && (
					<>
						{' \u00b7 '}
						<button type="button" className="link-button caption" onClick={edit}>
							{journey.farePaidEur === null ? 'Fahrpreis erg\u00e4nzen' : '\u00e4ndern'}
						</button>
					</>
				)}
			</p>

			{editing && (
				<form className="journey-fare-editor" onSubmit={submit}>
					<label className="claim-fare">
						<span>Fahrpreis f&uuml;r diese Fahrt</span>
						<span className="claim-money">
							<input
								type="text"
								inputMode="decimal"
								value={draft}
								aria-invalid={error !== null}
								placeholder="z. B. 89,90"
								onChange={event => setDraft(event.target.value)}
							/>
							<span className="claim-currency" aria-hidden="true">&euro;</span>
						</span>
					</label>
					<p className="caption claim-hint">
						Hin- und R&uuml;ckfahrt auf einer Fahrkarte? Trage die H&auml;lfte des Gesamtpreises ein.
					</p>
					{error && <p className="error" role="alert">{error}</p>}
					<div className="journey-fare-actions">
						<button type="submit" className="is-primary">Speichern</button>
						<button type="button" className="text-action" onClick={() => setEditing(false)}>
							Abbrechen
						</button>
					</div>
				</form>
			)}

			{saving && (
				<div className="journey-saving" aria-live="polite">
					<strong>{formatEuro(saving.savedEur)}&nbsp;&euro; gemessene Ersparnis</strong>
					<span className="caption">
						{formatEuro(saving.baselineEur)}&nbsp;&euro; h&ouml;chste passende
						{' '}Preisbeobachtung vor der Buchung
					</span>
				</div>
			)}
		</div>
	)
}

/** What the journey turned out to be, at the right edge of its row (F2). */
const Outcome = ({ journey, now }: { journey: TrackedJourney, now: number }) => {
	const status = journeyStatus(journey, now)
	const last = journey.legs[journey.legs.length - 1]
	if (status === 'nicht-erfasst') return <span className="caption">Ankunft nicht erfasst</span>
	if (last.cancelled) return <span className="caption">Ausgefallen</span>
	const delay = arrivalDelayMinutes(journey)
	if (delay === null || delay < 1) return <span className="caption">p&uuml;nktlich</span>
	// The same estimate the claim card leads with, the moment the fare is known
	// (F2/F7, 2026-09 audit); below the payout floor the chip stays bare.
	const estimate = journeyCompensation(journey)
	return (
		<>
			<span className="journey-outcome-delay">
				<strong className="num">+{delayLabel(delay)}</strong>
				<span className="caption">Ankunft</span>
			</span>
			{delay >= DELAY_25_MIN && (
				<span className="journey-claim-chip">
					Entsch&auml;digung m&ouml;glich
					{estimate && !estimate.belowMinimum && (
						<span className="journey-claim-estimate">ca. {formatEuro(estimate.gross)}&nbsp;&euro;</span>
					)}
				</span>
			)}
		</>
	)
}

const StatusNote = ({ journey, status }: { journey: TrackedJourney, status: ReturnType<typeof journeyStatus> }) => {
	const importedFromDb = journey.source?.kind === 'db-account'
	return (
		<>
			{importedFromDb && <p className="caption journey-source">Aus DB-Konto &uuml;bernommen</p>}
			{status === 'nicht-erfasst' && (
				<p className="caption">
					{importedFromDb
						? 'F\u00fcr diese Fahrt liegt keine tats\u00e4chliche Ankunft vor.'
						: <>
								Keine tats&auml;chliche Ankunft erfasst; Versp&auml;tung nicht nachtr&auml;glich berechenbar.
						</>}
				</p>
			)}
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

/**
 * What a card whose travel day has not begun says about the companion: the
 * promise on native, the honest mobile-only line on desktop, and - because a
 * promise the system cannot keep would be a lie - the real state plus the one
 * next step while notifications are off (2026-09 design, 1a/3b).
 */
const AutoCompanionNote = ({ native, blocked, onEnable }: {
	native: boolean
	blocked: boolean
	onEnable?: (() => Promise<boolean>) | undefined
}) => {
	const [hint, setHint] = useState<string | null>(null)
	if (!blocked) {
		return (
			<p className="caption journey-auto-note">
				<span className="journey-live-dot" aria-hidden="true" />
				<span>
					{native
						? 'Am Reisetag begleitet Bahnsparer die Fahrt von selbst \u2013 Mitteilung bei Versp\u00e4tung ab 5 min und bei Ausfall.'
						: 'Am Reisetag zeigt Bahnsparer hier Live-Zeiten. Mitteilungen gibt es auf Android und iOS.'}
				</span>
			</p>
		)
	}
	const enable = (): void => {
		if (!onEnable) return
		void onEnable().then(granted => {
			setHint(granted ? null : 'Benachrichtigungen sind in den Systemeinstellungen ausgeschaltet.')
		})
	}
	return (
		<div className="journey-auto-note-block">
			<p className="notice is-warn">
				<AlertIcon />
				<span>
					Mitteilungen sind ausgeschaltet &ndash; Bahnsparer kann sich bei Versp&auml;tung nicht melden.
					{onEnable && (
						<>
							{' '}
							<button type="button" className="link-button caption" onClick={enable}>
								Mitteilungen erlauben
							</button>
						</>
					)}
				</span>
			</p>
			{hint && <p className="caption journey-auto-note-hint">{hint}</p>}
		</div>
	)
}

/** A booked or running journey (F2): route, status chip, facts, two actions. */
const ActiveCard = ({ journey, watches, now, focused, native, notificationsBlocked, liveArrival, onFare, onRefresh, onRemove, onOpenLive, onChooseTicketConnection, onEnableNotifications }: {
	journey: TrackedJourney
	watches: Watch[]
	now: number
	focused: boolean
	native: boolean
	notificationsBlocked: boolean
	liveArrival?: { arrival: string, delayMin: number | null } | undefined
	onFare: (fare: number | null) => void
	onRefresh?: (() => Promise<void>) | undefined
	onRemove: () => void
	onOpenLive?: (() => void) | undefined
	onChooseTicketConnection?: (() => void) | undefined
	onEnableNotifications?: (() => Promise<boolean>) | undefined
}) => {
	const [open, setOpen] = useState(focused)
	const bodyId = useId()
	const status = journeyStatus(journey, now)
	/*
	 * The running journey is the card the tab exists for today, so it wears the
	 * accent and says so. "Heute" is earned, not styled: a journey only reaches
	 * `laeuft` between its departure and arrival, which is always today.
	 */
	const running = status === 'laeuft'
	const first = journey.legs[0]
	const last = journey.legs[journey.legs.length - 1]
	/*
	 * On the travel day the companion opens by itself and this card is only its
	 * collapsed form, so it keeps the way back ("Live ansehen") and the last
	 * loaded live arrival. Before the travel day there is nothing to watch yet -
	 * the card states what will happen without a button instead.
	 */
	const travelDay = running || first.departure.slice(0, 10) === todayInBerlin(new Date(now))
	return (
		<li className={`journey-card${running ? ' is-live' : ''}`}>
			<div className="journey-card-head">
				<strong className="journey-route">{route(journey)}</strong>
				<span className={`journey-status${running ? ' is-live' : ''}`}>
					{running && <span className="journey-live-dot" aria-hidden="true" />}
					{running ? 'Heute unterwegs' : travelDay ? 'Heute' : 'Vorgemerkt'}
				</span>
			</div>
			<p className="caption journey-meta">
				{shortDate(first.departure.slice(0, 10))}
				{' \u00b7 '}<span className="num">{first.departure.slice(11, 16)}&ndash;{last.arrival.slice(11, 16)}</span>
				{' \u00b7 '}{trainChain(journey)}
				{' \u00b7 '}{changesLabel(journey)}
			</p>
			<ExistingTicketFacts journey={journey} />
			<JourneyFare journey={journey} watches={watches} onFare={onFare} />
			{travelDay && liveArrival && (
				<p className="caption journey-live-line">
					Aktuelle DB-Ankunft <strong className="num">{formatClock(liveArrival.arrival)}</strong>
					{liveArrival.delayMin !== null && liveArrival.delayMin > 0 && (
						<> {'\u00b7'} +{delayLabel(liveArrival.delayMin)}</>
					)}
				</p>
			)}
			{!travelDay && (
				<AutoCompanionNote native={native} blocked={native && notificationsBlocked} onEnable={onEnableNotifications} />
			)}
			<div className="journey-card-actions">
				<button
					type="button"
					className="book is-quiet"
					aria-expanded={open}
					aria-controls={bodyId}
					onClick={() => setOpen(current => !current)}
				>
					Details
				</button>
				{travelDay && onOpenLive && (
					<button type="button" className="book" onClick={onOpenLive}>Live ansehen</button>
				)}
				{status === 'gebucht' && journey.existingTicket && onChooseTicketConnection && (
					<button type="button" className="book" onClick={onChooseTicketConnection}>
						Passenden Zug w&auml;hlen
					</button>
				)}
			</div>
			{open && (
				<div id={bodyId} className="journey-body journey-active-details">
					<StatusNote journey={journey} status={status} />
					<BookingFacts journey={journey} />
					<JourneyTravelFacts journey={journey} />
					<Itinerary journey={journey} />
					<JourneyActions journey={journey} route={route(journey)} onRefresh={onRefresh} onRemove={onRemove} />
				</div>
			)}
		</li>
	)
}

/** An ended journey: one line closed (F2), the full record open (F7). */
const EndedRow = ({ journey, watches, now, focused, onFare, onCompensation, onRemove }: {
	journey: TrackedJourney
	watches: Watch[]
	now: number
	focused: boolean
	onFare: (fare: number | null) => void
	onCompensation?: (amount: number | null) => void
	onRemove: () => void
}) => {
	const status = journeyStatus(journey, now)
	const booked = bookedJourneyLegs(journey)
	const plannedLast = booked[booked.length - 1]
	const actualLast = journey.legs[journey.legs.length - 1]
	const delay = arrivalDelayMinutes(journey)
	const first = journey.legs[0]
	/*
	 * How the journey ended, as one sentence above the two times (2a,
	 * 2026-09-18). Same rule as `Outcome`: under a minute is punctual. A missed
	 * capture and a cancelled arrival get no sentence - the row's chip and the
	 * time below already say "nicht erfasst" / "Ausgefallen", and a third
	 * telling is the redundancy this release removes. Earliness is read from the
	 * two shown times; `arrivalDelayMinutes` reports an early arrival as 0 on
	 * purpose.
	 */
	const arrived = actualLast.actualArrival
	const earlyMinutes = arrived
		? Math.max(0, Math.round((Date.parse(plannedLast.arrival) - Date.parse(arrived)) / 60_000))
		: 0
	const ending: { title: string, detail: string } | null = !arrived || delay === null
		? null
		: delay < 1
			? {
				title: 'P\u00fcnktlich angekommen',
				detail: `${formatClock(arrived)} \u00b7 ${earlyMinutes > 0 ? `${earlyMinutes} min vor Plan` : 'wie geplant'}`,
			}
			: { title: `${delayLabel(delay)} sp\u00e4ter angekommen`, detail: formatClock(arrived) }
	return (
		<li>
			<details className="journey-row" open={focused || undefined}>
				<summary>
					<span className="journey-row-copy">
						<strong>{route(journey)}</strong>
						<span className="caption">
							{shortDate(first.departure.slice(0, 10))}
							{' \u00b7 '}{trainChain(journey)}
							{journey.source?.kind === 'db-account' && <> {'\u00b7'} aus DB-Konto</>}
						</span>
					</span>
					<span className="journey-outcome">
						<Outcome journey={journey} now={now} />
					</span>
				</summary>
				<div className="journey-body">
					{ending && (
						<p className="journey-ending">
							<strong>{ending.title}</strong>
							<span className="caption num">{ending.detail}</span>
						</p>
					)}
					<div className="journey-arrivals">
						<div>
							<span className="caption">Geplante Ankunft</span>
							<strong className="num">{formatClock(plannedLast.arrival)}</strong>
						</div>
						<div>
							<span className="caption">Angekommen</span>
							<strong className="num">
								{actualLast.cancelled && !actualLast.actualArrival
									? 'Ausgefallen'
									: actualLast.actualArrival
										? <>{formatClock(actualLast.actualArrival)}{delay !== null && delay > 0 && <> {'\u00b7'} +{delayLabel(delay)}</>}</>
										: 'nicht erfasst'}
							</strong>
						</div>
					</div>
					<JourneyFare journey={journey} watches={watches} onFare={onFare} />
					<ExistingTicketFacts journey={journey} />
					<Claim journey={journey} />
					<JourneyBalance journey={journey} onCompensation={onCompensation} />
					<StatusNote journey={journey} status={status} />
					<BookingFacts journey={journey} />
					<JourneyTravelFacts journey={journey} />
					<Itinerary journey={journey} />
					<JourneyActions journey={journey} route={route(journey)} onRemove={onRemove} />
				</div>
			</details>
		</li>
	)
}

/**
 * Consecutive punctual journeys on one route, as one entry (13a, 2026-09-18).
 *
 * A commuter's history was ten equal rows of which the one that mattered - a
 * long delay with a possible claim - stood last. A run of two or more that all
 * arrived on time folds into one row; order stays chronological and every
 * other journey keeps its own row. "Punctual" is `Outcome`'s test, so a missed
 * capture or a cancelled arrival never hides inside a punctual run.
 */
const punctualRuns = (journeys: TrackedJourney[], now: number, liveJourneyId?: string | null): Array<TrackedJourney | TrackedJourney[]> => {
	const quietlyPunctual = (journey: TrackedJourney): boolean => {
		if (journey.id === liveJourneyId) return false
		if (journeyStatus(journey, now) === 'nicht-erfasst') return false
		if (journey.legs[journey.legs.length - 1].cancelled) return false
		const delay = arrivalDelayMinutes(journey)
		return delay !== null && delay < 1
	}
	const entries: Array<TrackedJourney | TrackedJourney[]> = []
	let run: TrackedJourney[] = []
	const flush = (): void => {
		if (run.length >= 2) entries.push(run)
		else entries.push(...run)
		run = []
	}
	for (const journey of journeys) {
		const continues = run.length > 0 && route(run[0]) === route(journey)
		if (quietlyPunctual(journey) && (run.length === 0 || continues)) {
			run.push(journey)
			continue
		}
		flush()
		if (quietlyPunctual(journey)) run.push(journey)
		else entries.push(journey)
	}
	flush()
	return entries
}

const LiveJourneyRow = ({ children }: { children: ReactNode }) => {
	const ref = useRef<HTMLLIElement>(null)
	useEffect(() => { ref.current?.scrollIntoView?.({ block: 'start' }) }, [])
	return <li ref={ref} className="journey-card is-live journey-live">{children}</li>
}

const EndedRows = ({ journeys, watches, now, focusedJourneyId, liveJourneyId, liveView, onFare, onCompensation, onRemove }: {
	journeys: TrackedJourney[]
	watches: Watch[]
	now: number
	focusedJourneyId?: string | null | undefined
	liveJourneyId?: string | null | undefined
	liveView?: ReactNode
	onFare: (id: string, fare: number | null) => void
	onCompensation?: (id: string, amount: number | null) => void
	onRemove: (id: string) => void
}) => {
	const row = (journey: TrackedJourney) => journey.id === liveJourneyId && liveView
		? <LiveJourneyRow key={journey.id}>{liveView}</LiveJourneyRow>
		: (
			<EndedRow
				key={journey.id}
				journey={journey}
				watches={watches}
				now={now}
				focused={journey.id === focusedJourneyId}
				onFare={fare => onFare(journey.id, fare)}
				onCompensation={onCompensation ? amount => onCompensation(journey.id, amount) : undefined}
				onRemove={() => onRemove(journey.id)}
			/>
		)
	return (
		<ul className="journey-list">
			{punctualRuns(journeys, now, liveJourneyId).map(entry => {
				if (!Array.isArray(entry)) return row(entry)
				const newest = entry[0]
				const oldest = entry[entry.length - 1]
				return (
					<li key={`run-${newest.id}`}>
						<details
							className="journey-row journey-run"
							open={entry.some(journey => journey.id === focusedJourneyId) || undefined}
						>
							<summary>
								<span className="journey-row-copy">
									<strong>{route(newest)}</strong>
									<span className="caption">
										{shortDate(oldest.legs[0].departure.slice(0, 10))}
										{'\u2013'}{shortDate(newest.legs[0].departure.slice(0, 10))}
										{' \u00b7 '}{entry.length} Fahrten p&uuml;nktlich
									</span>
								</span>
							</summary>
							<ul className="journey-list journey-run-rows">{entry.map(row)}</ul>
						</details>
					</li>
				)
			})}
		</ul>
	)
}

export const JourneyList = ({
	journeys, watches = [], now, focusJourneyId, liveJourneyId, liveView, overview,
	native = false, notificationsBlocked = false, liveArrivals,
	onFare, onCompensation, onRefresh, onRemove, onOpenLive, onChooseTicketConnection,
	onEnableNotifications, onSearch,
}: {
	journeys: TrackedJourney[]
	watches?: Watch[]
	now: number
	/** Opens the completed journey reached from a local claim notification. */
	focusJourneyId?: string | null
	/** The journey whose card currently carries the live companion. */
	liveJourneyId?: string | null
	/** The companion itself, rendered inside that journey's card. */
	liveView?: ReactNode
	/** The aggregate journey facts, placed ahead of the next journey (F2). */
	overview?: ReactNode
	/** Android or iOS: the only platforms whose cards may promise Mitteilungen. */
	native?: boolean
	/** Notifications not granted on native - the promise would be a lie. */
	notificationsBlocked?: boolean
	/** Per journey id, the companion's last loaded live arrival (3a). */
	liveArrivals?: Record<string, { arrival: string, delayMin: number | null }>
	onFare: (id: string, fare: number | null) => void
	onCompensation?: (id: string, amount: number | null) => void
	onRefresh?: (journey: TrackedJourney) => Promise<void>
	onRemove: (id: string) => void
	onOpenLive?: (journey: TrackedJourney) => void
	onChooseTicketConnection?: (journey: TrackedJourney) => void
	onEnableNotifications?: () => Promise<boolean>
	/** Takes a first-time traveller to the only flow that can fill this list. */
	onSearch?: () => void
}) => {
	if (journeys.length === 0) return onSearch
		? <ProductEmptyState kind="journeys" onSearch={onSearch} />
		: null
	const active = journeys
		.filter(one => ['gebucht', 'laeuft'].includes(journeyStatus(one, now)))
		.sort((a, b) => a.legs[0].departure.localeCompare(b.legs[0].departure))
	const ended = journeys
		.filter(one => !['gebucht', 'laeuft'].includes(journeyStatus(one, now)))
		.sort((a, b) => b.legs[0].departure.localeCompare(a.legs[0].departure))
	const recent = ended.filter(one => now - scheduledArrival(one) < JOURNEY_ARCHIVE_AFTER_MS)
	const archived = ended.filter(one => now - scheduledArrival(one) >= JOURNEY_ARCHIVE_AFTER_MS)
	const rows = { watches, now, focusedJourneyId: focusJourneyId, liveJourneyId, liveView, onFare, onCompensation, onRemove }

	return (
		<div className="journeys">
			{overview}
			{active.length > 0 && (
				<section className="journey-section" aria-labelledby="active-journeys-title">
					<h3 id="active-journeys-title" className="caption is-strong">
						{active.length === 1 ? 'N\u00e4chste Fahrt' : 'N\u00e4chste Fahrten'}
					</h3>
					<ul className="journey-list">
						{active.map(journey => (journey.id === liveJourneyId && liveView
							? <LiveJourneyRow key={journey.id}>{liveView}</LiveJourneyRow>
							: (
								<ActiveCard
									key={journey.id}
									journey={journey}
									watches={watches}
									now={now}
									focused={journey.id === focusJourneyId}
									native={native}
									notificationsBlocked={notificationsBlocked}
									liveArrival={liveArrivals?.[journey.id]}
									onFare={fare => onFare(journey.id, fare)}
									onRefresh={onRefresh ? () => onRefresh(journey) : undefined}
									onRemove={() => onRemove(journey.id)}
									onOpenLive={onOpenLive ? () => onOpenLive(journey) : undefined}
									onChooseTicketConnection={onChooseTicketConnection
										? () => onChooseTicketConnection(journey)
										: undefined}
									onEnableNotifications={onEnableNotifications}
								/>
							)))}
					</ul>
				</section>
			)}
			{recent.length > 0 && (
				<details className="disclosure journey-recent" open>
					<summary>
						<strong>Fr&uuml;here Fahrten</strong>
						<span className="caption">{countLabel(recent.length)}</span>
					</summary>
					<EndedRows journeys={recent} {...rows} />
				</details>
			)}
			{archived.length > 0 && (
				<details className="disclosure journey-archive" open={archived.some(journey => journey.id === focusJourneyId || journey.id === liveJourneyId) || undefined}>
					<summary>
						<strong>Archiv</strong>
						<span className="caption">{countLabel(archived.length)} {'\u00b7'} &auml;lter als 30 Tage</span>
					</summary>
					<EndedRows journeys={archived} {...rows} />
				</details>
			)}
		</div>
	)
}
