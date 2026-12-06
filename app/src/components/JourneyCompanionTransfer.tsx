import { transferAtRisk, type JourneyTransfer } from '../lib/journey-track.js'
import type { RescueResult } from '../lib/rescue.js'
import { longDistanceWord, type MissedChangeTicket } from '../lib/separate-tickets.js'
import type { Leg } from '../lib/types.js'
import { MissedShare } from './ConnectionRow.js'
import { type Async, clockWithDelay, TIER_TEXT } from './JourneyCompanionClock.js'

const DOT = ' \u00b7 '

/** The window as the chip writes it: the tier word, the minutes, or both. */
const transferChip = (transfer: JourneyTransfer): string => {
	const label = TIER_TEXT[transfer.tier].label
	const minutes = Math.max(0, transfer.realMinutes)
	if (label === null) {
		return `${minutes} min`
	}
	if (transfer.tier === 'missed') {
		return label
	}
	return `${label}${DOT}${minutes} min`
}

const searchLabel = (searching: boolean, missed: boolean): string => {
	if (searching) {
		return 'Suche \u2026'
	}
	return missed ? 'Erreichbare Weiterfahrt suchen' : 'Fr\u00fchere Alternative pr\u00fcfen'
}

/**
 * What the lost change means for the next train's ticket. Only a late
 * long-distance train lifts the Zugbindung; after a Deutschlandticket feeder
 * the Sparpreis stays bound (`separate-tickets.ts`), and without proof DB
 * decides.
 */
const TicketVerdict = ({ ticket }: { ticket: MissedChangeTicket }) => {
	if (ticket === 'lifted') {
		return <>{' '}Zugbindung ab +20&nbsp;min voraussichtlich aufgehoben.</>
	}
	if (ticket === 'open') {
		return <>{' '}Ob dein Ticket f&uuml;r einen sp&auml;teren Zug gilt, entscheidet die DB.</>
	}
	return null
}

const BindingSentence = ({ arrivingLeg, onwardLeg }: { arrivingLeg: Leg, onwardLeg: Leg }) => {
	const word = longDistanceWord(onwardLeg)
	return (
		<p className="caption jc-transfer-binding">
			<strong>Sparpreis bleibt an {onwardLeg.line} gebunden.</strong>
			{' '}Der {arrivingLeg.line} z&auml;hlt zum Deutschlandticket, nicht zu deinem {word}-Ticket.
			{' '}F&uuml;r einen sp&auml;teren {word} brauchst du ein neues Ticket; ein Flexpreis gilt weiter.
		</p>
	)
}

/** The measured evidence under the times, or the plain gap once the change is lost. */
const TransferBasis = ({ transfer, arrivingLeg, onwardLeg, ticket }: {
	transfer: JourneyTransfer
	arrivingLeg: Leg
	onwardLeg: Leg
	ticket: MissedChangeTicket
}) => {
	const missedGap = transfer.tier === 'missed' && transfer.realMinutes < 0 ? -transfer.realMinutes : null
	if (missedGap !== null) {
		return (
			<>
				<p className="caption jc-transfer-basis">
					{onwardLeg.line} f&auml;hrt {missedGap}&nbsp;min vor deiner Ankunft ab.
					<TicketVerdict ticket={ticket} />
				</p>
				{ticket === 'bound' && <BindingSentence arrivingLeg={arrivingLeg} onwardLeg={onwardLeg} />}
			</>
		)
	}
	if (transfer.probability === null) {
		return null
	}
	return (
		<p className="caption jc-transfer-basis">
			<MissedShare probability={transfer.probability} />
		</p>
	)
}

/**
 * One change as a card (F3/F4): the station, the window as a chip, the times
 * with platforms and the reading in one line, the measured evidence below.
 * The rescue search is the card's one action once the change is at risk.
 */
export const TransferCard = ({
	transfer, urgent = false, arrivalDelayMin, departureDelayMin, arrivalPlatform, departurePlatform,
	arrivingLeg, onwardLeg, state, onSearch, corridor = [], ticket = 'lifted',
}: {
	transfer: JourneyTransfer
	urgent?: boolean
	arrivalDelayMin: number
	departureDelayMin: number
	arrivalPlatform: string | null
	departurePlatform: string | null
	arrivingLeg: Leg
	onwardLeg: Leg
	state?: Async<RescueResult>
	onSearch: () => void
	/**
	 * The stops the onward train shares with the arriving one past this
	 * station (`sharedCorridorAhead`): a train on the same line behind a late
	 * one cannot overtake it and is often held - a hidden dependency DB's own
	 * app does not name (user report, 2026-09-08).
	 */
	corridor?: string[]
	/** What a lost change means for the next train's ticket (`missedChangeTicket`). */
	ticket?: MissedChangeTicket
}) => {
	const missed = transfer.tier === 'missed'
	const atRisk = transferAtRisk(transfer.tier)
	const searching = state?.kind === 'loading'
	const behindLateTrain = atRisk && arrivalDelayMin > 0 && corridor.length > 0
	const regionProps = urgent ? { role: 'region', 'aria-label': `Aktueller Anschluss in ${transfer.station}` } : {}
	return (
		<section
			className={`card jc-transfer is-${transfer.tier}${urgent ? ' jc-urgent-transfer' : ''}`}
			{...regionProps}
		>
			<div className="jc-transfer-head">
				<strong>Umstieg {transfer.station}</strong>
				<span className={`jc-transfer-chip${atRisk ? ' is-risk' : ''}`}>{transferChip(transfer)}</span>
			</div>
			<p className="caption jc-transfer-detail">
				an {clockWithDelay(arrivingLeg.arrival, arrivalDelayMin)}
				{arrivalPlatform && <> Gl. {arrivalPlatform}</>}
				{DOT}ab {clockWithDelay(onwardLeg.departure, departureDelayMin)}
				{departurePlatform && <> Gl. {departurePlatform}</>}
				{transfer.samePlatform && <>, gleicher Bahnsteig</>}
				{/* The phrase is the verdict only where no measured share follows;
				    beside one it said the same thing a second time. */}
				{(missed || transfer.probability === null) && <>{DOT}{TIER_TEXT[transfer.tier].phrase}</>}
			</p>
			<TransferBasis transfer={transfer} arrivingLeg={arrivingLeg} onwardLeg={onwardLeg} ticket={ticket} />
			{behindLateTrain && (
				<p className="caption jc-transfer-corridor">
					{onwardLeg.line} f&auml;hrt hinter deinem Zug und kann nicht &uuml;berholen.
					{' '}Ob er wartet, entscheidet die DB.
				</p>
			)}
			{atRisk && state?.kind !== 'done' && (
				<button
					type="button"
					className={missed ? 'book' : 'book is-quiet'}
					disabled={searching}
					onClick={onSearch}
				>
					{searchLabel(searching, missed)}
				</button>
			)}
		</section>
	)
}
