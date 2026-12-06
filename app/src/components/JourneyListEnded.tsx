import type { ReactNode } from 'react'
import { DELAY_25_MIN } from '../lib/fahrgastrechte.js'
import { delayLabel, formatClock, formatEuro } from '../lib/filters.js'
import {
	arrivalDelayMinutes, bookedJourneyLegs, journeyCompensation, journeyStatus, type TrackedJourney, type TrackedLeg,
} from '../lib/journeys.js'
import { separateTicketDelay } from '../lib/journey-separate-claim.js'
import { shortDate } from '../lib/labels.js'
import type { Watch } from '../lib/types.js'
import { JourneyActions } from './JourneyRefresh.js'
import { JourneyTravelFacts } from './JourneyTravelFacts.js'
import { Claim } from './JourneyListClaim.js'
import {
	DB_ACCOUNT, departureDay, FACT_SEPARATOR, finalLeg, lastEntry, NOT_CAPTURED, route, trainChain,
} from './JourneyListFormat.js'
import { journeyEnding, punctualRuns } from './JourneyListRuns.js'
import { JourneyBalance, JourneyFare } from './JourneyListMoney.js'
import { JourneyWatchOffer } from './JourneyWatchOffer.js'
import { BookingFacts, ExistingTicketFacts, Itinerary, LiveJourneyRow, StatusNote } from './JourneyListParts.js'

const DelayChip = ({ journey, delay }: { journey: TrackedJourney, delay: number }) => {
	// The same estimate the claim card leads with, the moment the fare is known
	// (F2/F7, 2026-09 audit); below the payout floor the chip stays bare.
	const estimate = journeyCompensation(journey)
	// Two tickets (commuter design 4): plain words instead of a green amount.
	const separate = delay >= DELAY_25_MIN ? separateTicketDelay(journey) : null
	return (
		<>
			<span className="journey-outcome-delay">
				<strong className="num">+{delayLabel(delay)}</strong>
				<span className="caption">Ankunft</span>
			</span>
			{separate && (
				<span className="caption">{separate.kind === 'feeder-late' ? 'Zubringer versp\u00e4tet' : 'Ursache offen'}</span>
			)}
			{delay >= DELAY_25_MIN && !separate && (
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

/** What the journey turned out to be, at the right edge of its row (F2). */
const Outcome = ({ journey, now }: { journey: TrackedJourney, now: number }) => {
	if (journeyStatus(journey, now) === NOT_CAPTURED) {
		return <span className="caption">Ankunft nicht erfasst</span>
	}
	if (finalLeg(journey.legs).cancelled) {
		return <span className="caption">Ausgefallen</span>
	}
	const delay = arrivalDelayMinutes(journey)
	if (delay === null || delay < 1) {
		return <span className="caption">p&uuml;nktlich</span>
	}
	return <DelayChip journey={journey} delay={delay} />
}

const ArrivedValue = ({ leg, delay }: { leg: TrackedLeg, delay: number | null }) => {
	if (leg.actualArrival) {
		return <>{formatClock(leg.actualArrival)}{delay !== null && delay > 0 && <> {'\u00b7'} +{delayLabel(delay)}</>}</>
	}
	return <>{leg.cancelled ? 'Ausgefallen' : 'nicht erfasst'}</>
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
	const plannedLast = finalLeg(bookedJourneyLegs(journey))
	const actualLast = finalLeg(journey.legs)
	const delay = arrivalDelayMinutes(journey)
	const ending = journeyEnding(plannedLast.arrival, actualLast.actualArrival, delay)
	return (
		<li>
			<details className="journey-row" open={focused || undefined}>
				<summary>
					<span className="journey-row-copy">
						<strong>{route(journey)}</strong>
						<span className="caption">
							{shortDate(departureDay(journey))}
							{FACT_SEPARATOR}{trainChain(journey)}
							{journey.source?.kind === DB_ACCOUNT && <> {'\u00b7'} aus DB-Konto</>}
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
								<ArrivedValue leg={actualLast} delay={delay} />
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
					<JourneyWatchOffer journey={journey} />
					<JourneyActions journey={journey} route={route(journey)} onRemove={onRemove} />
				</div>
			</details>
		</li>
	)
}

const PunctualRun = ({ entry, focusedJourneyId, renderRow }: {
	entry: TrackedJourney[]
	focusedJourneyId?: string | null
	renderRow: (journey: TrackedJourney) => ReactNode
}) => {
	const newest = entry[0]
	const oldest = lastEntry(entry)
	return (
		<li>
			<details
				className="journey-row journey-run"
				open={entry.some(journey => journey.id === focusedJourneyId) || undefined}
			>
				<summary>
					<span className="journey-row-copy">
						<strong>{route(newest)}</strong>
						<span className="caption">
							{shortDate(departureDay(oldest))}
							{'\u2013'}{shortDate(departureDay(newest))}
							{FACT_SEPARATOR}{entry.length} Fahrten p&uuml;nktlich
						</span>
					</span>
				</summary>
				<ul className="journey-list journey-run-rows">{entry.map(renderRow)}</ul>
			</details>
		</li>
	)
}

export const EndedRows = ({ journeys, watches, now, focusedJourneyId, liveJourneyId, liveView, onFare, onCompensation, onRemove }: {
	journeys: TrackedJourney[]
	watches: Watch[]
	now: number
	focusedJourneyId?: string | null
	liveJourneyId?: string | null
	liveView?: ReactNode
	onFare: (id: string, fare: number | null) => void
	onCompensation?: (id: string, amount: number | null) => void
	onRemove: (id: string) => void
}) => {
	const row = (journey: TrackedJourney): ReactNode => {
		if (journey.id === liveJourneyId && liveView) {
			return <LiveJourneyRow key={journey.id}>{liveView}</LiveJourneyRow>
		}
		return (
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
	}
	return (
		<ul className="journey-list">
			{punctualRuns(journeys, now, liveJourneyId).map(entry => (Array.isArray(entry)
				? <PunctualRun key={`run-${entry[0].id}`} entry={entry} focusedJourneyId={focusedJourneyId} renderRow={row} />
				: row(entry)))}
		</ul>
	)
}
