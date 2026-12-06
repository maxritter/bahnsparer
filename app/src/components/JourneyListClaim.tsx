import { useState } from 'react'
import { arrivalDelayMinutes, bookedJourneyLegs, journeyCompensation, type TrackedJourney } from '../lib/journeys.js'
import { paidTicketName, separateTicketDelay, type SeparateTicketDelay } from '../lib/journey-separate-claim.js'
import { feederArrivalText } from '../lib/journey-separate-facts.js'
import { DELAY_25_MIN, DELAY_50_MIN, MIN_PAYOUT_EUR } from '../lib/fahrgastrechte.js'
import { delayLabel, formatClock, formatEuro } from '../lib/filters.js'
import { longDate } from '../lib/labels.js'
import { DB_PAST_JOURNEYS_URL, openShareSheet, shareButtonLabel, shareClaimFacts, type ShareOutcome } from '../lib/share.js'
import { ClaimGuideDialog } from './ClaimGuideDialog.js'
import { InfoIcon } from './Icons.js'
import { finalLeg } from './JourneyListFormat.js'
import { EuroAmount } from './JourneyListParts.js'

type Compensation = ReturnType<typeof journeyCompensation>
type BookingClaim = NonNullable<TrackedJourney['booking']>['claim']

const CLAIM_STEPS = ['Fakten', 'DB-Antrag', 'Erstattung']

/*
 * Where the traveller stands in the claim (9a, 2026-09-18), from what the
 * app knows and nothing else: a recorded reimbursement, a claim the DB
 * account reports, or facts shared in this session. The step that is "now"
 * is the first one without evidence; nothing is ticked on a guess.
 */
const currentClaimStep = (journey: TrackedJourney, filed: number, shareOutcome: ShareOutcome | null): number => {
	if (typeof journey.compensationReceivedEur === 'number') {
		return 4
	}
	if (filed > 0) {
		return 3
	}
	return shareOutcome === 'shared' || shareOutcome === 'copied' ? 2 : 1
}

const claimStepClass = (step: number, current: number): string => {
	if (step < current) {
		return 'is-done'
	}
	return step === current ? 'is-now' : ''
}

const ClaimRule = ({ journey, delay }: { journey: TrackedJourney, delay: number }) => {
	const rate = delay >= DELAY_50_MIN ? 50 : 25
	const from = delay >= DELAY_50_MIN ? delayLabel(DELAY_50_MIN) : `${DELAY_25_MIN} min`
	return (
		<p className="caption claim-rule">
			{rate}&nbsp;% {journey.farePaidEur === null
				? 'des Fahrpreises'
				: <>von {formatEuro(journey.farePaidEur)}&nbsp;&euro;</>} ab {from} Versp&auml;tung
			{' \u00b7 '}unverbindliche Sch&auml;tzung, die DB entscheidet.
		</p>
	)
}

const ClaimNote = ({ delay, compensation }: { delay: number, compensation: Compensation }) => (
	<p className="caption claim-note">
		{delay < DELAY_50_MIN && <>Ab {delayLabel(DELAY_50_MIN)} Versp&auml;tung w&auml;ren es 50&nbsp;%. </>}
		{compensation?.belowMinimum
			? <>Betr&auml;ge unter {MIN_PAYOUT_EUR}&nbsp;&euro; werden nicht ausgezahlt.</>
			: <>Gilt f&uuml;r Einzelfahrkarten.</>}
	</p>
)

/*
 * What DB itself says about this order (5a/5b, 2026-09 design). The
 * app's own estimate stays the headline figure; DB's verdict is a
 * quiet row beneath it, and a claim that already exists turns the
 * primary action into a pointer rather than a second submission.
 */
const AccountClaimRows = ({ claim, filed, orderNumber }: {
	claim: BookingClaim
	filed: number
	orderNumber?: string
}) => (
	<>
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
	</>
)

const ClaimProgress = ({ current }: { current: number }) => (
	<ol className="check-steps claim-progress" aria-label={'Schritte zur Entsch\u00e4digung'}>
		{CLAIM_STEPS.map((name, index) => {
			const step = index + 1
			return (
				<li
					key={name}
					className={claimStepClass(step, current)}
					aria-current={step === current ? 'step' : undefined}
				>
					{step} {name}
				</li>
			)
		})}
	</ol>
)

/* The same facts shareClaimFacts sends, laid out as rows rather than
 * prose - what leaves the device is what the traveller just read. */
const ClaimFacts = ({ journey, delay }: { journey: TrackedJourney, delay: number }) => {
	const separate = separateTicketDelay(journey)
	const booked = bookedJourneyLegs(journey)
	const plannedLast = finalLeg(booked)
	const actualLast = finalLeg(journey.legs)
	const bookedChain = booked.map(one => one.line).join(' \u2192 ')
	const actualChain = journey.legs.map(one => one.line).join(' \u2192 ')
	return (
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
					{separate && (
						<div>
							<dt>{separate.feeder.line} an {separate.feeder.to}</dt>
							<dd className="num">{feederArrivalText(separate)}</dd>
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
							<EuroAmount amount={journey.farePaidEur} missing="nicht eingetragen" />
						</dd>
					</div>
				</dl>
			</div>
		</details>
	)
}

/** "; weiter mit ICE 605 statt ICE 1601", when the trip went on with another train. */
const onwardClause = (separate: SeparateTicketDelay): string =>
	(separate.takenOnward ? `; weiter mit ${separate.takenOnward.line} statt ${separate.bookedOnward.line}` : '')

/*
 * Two tickets, one delay (commuter design 4, 2026-12-06): the feeder's
 * Deutschlandticket and the long-distance ticket are checked one by one, so
 * the card names no amount from the long-distance fare. Grey, because no money
 * is in reach that the app can name. Only the open case keeps a quiet way to
 * DB's claim: the long-distance train may still have caused the delay.
 */
const SeparateClaim = ({ journey, separate, delay }: {
	journey: TrackedJourney
	separate: SeparateTicketDelay
	delay: number
}) => {
	const [shareOutcome, setShareOutcome] = useState<ShareOutcome | null>(null)
	const share = async (): Promise<void> => {
		setShareOutcome(await openShareSheet(shareClaimFacts(journey)))
	}
	const { feeder } = separate
	const paidTicket = paidTicketName(separate.bookedOnward)
	const late = separate.kind === 'feeder-late'
	return (
		<div className="claim is-separate">
			<div className="claim-head">
				<h3>{late ? 'Zwei Tickets, einzeln gepr\u00fcft' : 'Ursache der Versp\u00e4tung offen'}</h3>
			</div>
			<p className="caption claim-rule">
				{late
					? `${feeder.line} kam ${separate.feederDelayMin} min sp\u00e4ter in ${feeder.to} an${onwardClause(separate)}.`
					: `Ankunft des ${feeder.line} in ${feeder.to} nicht erfasst${onwardClause(separate)}.`}
			</p>
			{late
				? (
					<>
						<p className="caption claim-note">
							Die DB pr&uuml;ft Deutschlandticket und {paidTicket} einzeln.
							{' '}Die Versp&auml;tung des {feeder.line} z&auml;hlt nur f&uuml;r das Deutschlandticket.
						</p>
						<p className="caption claim-note">
							Ob das Deutschlandticket eine Pauschale gibt, entscheidet die DB. Bahnsparer sch&auml;tzt sie nicht.
						</p>
					</>
				)
				: (
					<>
						<p className="caption claim-note">
							Ohne diese Zeit ist offen, ob {feeder.line} oder {(separate.takenOnward ?? separate.bookedOnward).line}
							{' '}die Versp&auml;tung verursacht hat.
							{' '}Deshalb steht hier kein Betrag.
						</p>
						<p className="caption claim-note">Die DB pr&uuml;ft Deutschlandticket und {paidTicket} einzeln.</p>
					</>
				)}
			<div className="claim-actions">
				<button type="button" className="book is-quiet" aria-live="polite" onClick={() => void share()}>
					{shareButtonLabel(shareOutcome, 'Fakten teilen', 'Fakten kopiert')}
				</button>
				{!late && (
					<a className="book is-quiet" href={DB_PAST_JOURNEYS_URL} target="_blank" rel="noreferrer">
						Zum DB-Antrag
					</a>
				)}
			</div>
			<ClaimFacts journey={journey} delay={delay} />
		</div>
	)
}

/**
 * The compensation estimate as one green card (F7, 2026-08 design): amount,
 * the rule it follows, the two actions, and the collected facts one level down.
 * Bahnsparer files nothing - the DB decides, and the card says so.
 */
export const Claim = ({ journey }: { journey: TrackedJourney }) => {
	const [shareOutcome, setShareOutcome] = useState<ShareOutcome | null>(null)
	const delay = arrivalDelayMinutes(journey)
	const compensation = journeyCompensation(journey)
	if (delay === null || delay < DELAY_25_MIN) {
		return null
	}
	const separate = separateTicketDelay(journey)
	if (separate) {
		return <SeparateClaim journey={journey} separate={separate} delay={delay} />
	}

	const share = async (): Promise<void> => {
		setShareOutcome(await openShareSheet(shareClaimFacts(journey)))
	}
	const claim = journey.booking?.claim
	const filed = claim?.filedCount ?? 0
	const filedBefore = filed > 0
	return (
		<div className="claim">
			<div className="claim-head">
				<h3>M&ouml;gliche Entsch&auml;digung</h3>
				{compensation && !compensation.belowMinimum && (
					<strong className="num claim-amount">{formatEuro(compensation.gross)}&nbsp;&euro;</strong>
				)}
			</div>
			<ClaimRule journey={journey} delay={delay} />
			<ClaimNote delay={delay} compensation={compensation} />
			<AccountClaimRows claim={claim} filed={filed} orderNumber={journey.booking?.orderNumber} />
			<ClaimProgress current={currentClaimStep(journey, filed, shareOutcome)} />
			<div className="claim-actions">
				<button type="button" className="book is-quiet" aria-live="polite" onClick={() => void share()}>
					{shareButtonLabel(shareOutcome, 'Fakten teilen', 'Fakten kopiert')}
				</button>
				{/* One tap to DB's own flow; the dialog stays as the map for anyone
				    unsure what awaits there. */}
				<a
					className={filedBefore ? 'book is-quiet' : 'book'}
					href={DB_PAST_JOURNEYS_URL}
					target="_blank"
					rel="noreferrer"
				>
					{filedBefore ? 'Antrag ansehen' : 'Zum DB-Antrag'}
				</a>
			</div>
			<ClaimGuideDialog />
			<ClaimFacts journey={journey} delay={delay} />
		</div>
	)
}
