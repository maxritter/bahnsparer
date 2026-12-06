import { useId, useState } from 'react'
import { todayInBerlin } from '../lib/calendar.js'
import { delayLabel, formatClock } from '../lib/filters.js'
import { journeyStatus, type TrackedJourney } from '../lib/journeys.js'
import { shortDate } from '../lib/labels.js'
import type { Watch } from '../lib/types.js'
import { AlertIcon } from './Icons.js'
import { JourneyActions } from './JourneyRefresh.js'
import { JourneyTravelFacts } from './JourneyTravelFacts.js'
import { changesLabel, departureDay, FACT_SEPARATOR, finalLeg, route, trainChain } from './JourneyListFormat.js'
import { JourneyFare } from './JourneyListMoney.js'
import { JourneyWatchOffer } from './JourneyWatchOffer.js'
import { JourneyPlanChangeHint, planNeedsAlternative } from './JourneyPlanChange.js'
import { BookingFacts, ExistingTicketFacts, Itinerary, StatusNote } from './JourneyListParts.js'

export interface LiveArrival {
	arrival: string
	delayMin: number | null
}

const companionPromise = (native: boolean): string => (native
	? 'Am Reisetag begleitet Bahnsparer die Fahrt von selbst \u2013 Mitteilung bei Versp\u00e4tung ab 5 min und bei Ausfall.'
	: 'Am Reisetag zeigt Bahnsparer hier Live-Zeiten. Mitteilungen gibt es auf Android und iOS.')

const BlockedCompanionNote = ({ onEnable }: { onEnable?: () => Promise<boolean> }) => {
	const [hint, setHint] = useState<string | null>(null)
	const enable = (): void => {
		if (!onEnable) {
			return
		}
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

/**
 * What a card whose travel day has not begun says about the companion: the
 * promise on native, the honest mobile-only line on desktop, and - because a
 * promise the system cannot keep would be a lie - the real state plus the one
 * next step while notifications are off (2026-09 design, 1a/3b).
 */
const AutoCompanionNote = ({ native, blocked, onEnable }: {
	native: boolean
	blocked: boolean
	onEnable?: () => Promise<boolean>
}) => {
	if (blocked) {
		return <BlockedCompanionNote onEnable={onEnable} />
	}
	return (
		<p className="caption journey-auto-note">
			<span className="journey-live-dot" aria-hidden="true" />
			<span>{companionPromise(native)}</span>
		</p>
	)
}

const statusLabel = (running: boolean, travelDay: boolean): string => {
	if (running) {
		return 'Heute unterwegs'
	}
	return travelDay ? 'Heute' : 'Vorgemerkt'
}

const LiveArrivalLine = ({ liveArrival }: { liveArrival: LiveArrival }) => (
	<p className="caption journey-live-line">
		Aktuelle DB-Ankunft <strong className="num">{formatClock(liveArrival.arrival)}</strong>
		{liveArrival.delayMin !== null && liveArrival.delayMin > 0 && (
			<> {'\u00b7'} +{delayLabel(liveArrival.delayMin)}</>
		)}
	</p>
)

const JourneyMeta = ({ journey }: { journey: TrackedJourney }) => (
	<p className="caption journey-meta">
		{shortDate(departureDay(journey))}
		{FACT_SEPARATOR}<span className="num">{journey.legs[0].departure.slice(11, 16)}&ndash;{finalLeg(journey.legs).arrival.slice(11, 16)}</span>
		{FACT_SEPARATOR}{trainChain(journey)}
		{FACT_SEPARATOR}{changesLabel(journey)}
	</p>
)

/** A booked or running journey (F2): route, status chip, facts, two actions. */
export const ActiveCard = ({ journey, watches, now, focused, native, notificationsBlocked, liveArrival, onFare, onRefresh, onRemove, onOpenLive, onChooseTicketConnection, onCheckAlternative, onEnableNotifications }: {
	journey: TrackedJourney
	watches: Watch[]
	now: number
	focused: boolean
	native: boolean
	notificationsBlocked: boolean
	liveArrival?: LiveArrival
	onFare: (fare: number | null) => void
	onRefresh?: () => Promise<void>
	onRemove: () => void
	onOpenLive?: () => void
	onChooseTicketConnection?: () => void
	/** Opens the connection list for the same route and day. */
	onCheckAlternative?: () => void
	onEnableNotifications?: () => Promise<boolean>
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
	/*
	 * On the travel day the companion opens by itself and this card is only its
	 * collapsed form, so it keeps the way back ("Live ansehen") and the last
	 * loaded live arrival. Before the travel day there is nothing to watch yet -
	 * the card states what will happen without a button instead.
	 */
	const travelDay = running || departureDay(journey) === todayInBerlin(new Date(now))
	const booked = status === 'gebucht'
	const canChooseTicketTrain = booked && Boolean(journey.existingTicket) && onChooseTicketConnection !== undefined
	// Only a cancelled section or a transfer DB's new times break asks for another train.
	const canCheckAlternative = booked && onCheckAlternative !== undefined && planNeedsAlternative(journey)
	return (
		<li className={`journey-card${running ? ' is-live' : ''}`}>
			<div className="journey-card-head">
				<strong className="journey-route">{route(journey)}</strong>
				<span className={`journey-status${running ? ' is-live' : ''}`}>
					{running && <span className="journey-live-dot" aria-hidden="true" />}
					{statusLabel(running, travelDay)}
				</span>
			</div>
			<JourneyMeta journey={journey} />
			<ExistingTicketFacts journey={journey} />
			<JourneyFare journey={journey} watches={watches} onFare={onFare} />
			{booked && <JourneyPlanChangeHint journey={journey} />}
			{travelDay && liveArrival && <LiveArrivalLine liveArrival={liveArrival} />}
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
				{canChooseTicketTrain && (
					<button type="button" className="book" onClick={onChooseTicketConnection}>
						Passenden Zug w&auml;hlen
					</button>
				)}
				{canCheckAlternative && (
					<button type="button" className="book" onClick={onCheckAlternative}>Alternative pr&uuml;fen</button>
				)}
			</div>
			{open && (
				<div id={bodyId} className="journey-body journey-active-details">
					<StatusNote journey={journey} status={status} />
					<BookingFacts journey={journey} />
					<JourneyTravelFacts journey={journey} />
					<Itinerary journey={journey} />
					<JourneyWatchOffer journey={journey} upcoming />
					<JourneyActions journey={journey} route={route(journey)} onRefresh={onRefresh} onRemove={onRemove} />
				</div>
			)}
		</li>
	)
}
