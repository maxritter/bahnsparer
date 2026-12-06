import type { ReactNode } from 'react'
import { journeyStatus, scheduledArrival, type JourneyStatus, type TrackedJourney } from '../lib/journeys.js'
import type { Watch } from '../lib/types.js'
import { ActiveCard, type LiveArrival } from './JourneyListActive.js'
import { EndedRows } from './JourneyListEnded.js'
import { countLabel } from './JourneyListFormat.js'
import { LiveJourneyRow } from './JourneyListParts.js'
import { ProductEmptyState } from './ProductEmptyState.js'

export const JOURNEY_ARCHIVE_AFTER_MS = 30 * 24 * 60 * 60 * 1000

const UPCOMING_STATUSES: ReadonlySet<JourneyStatus> = new Set(['gebucht', 'laeuft'])

const firstDeparture = (journey: TrackedJourney): string => journey.legs[0].departure

/** Upcoming journeys soonest first; ended ones split at the archive age, newest first. */
const partitionJourneys = (journeys: TrackedJourney[], now: number) => {
	const upcoming = (journey: TrackedJourney): boolean => UPCOMING_STATUSES.has(journeyStatus(journey, now))
	const age = (journey: TrackedJourney): number => now - scheduledArrival(journey)
	// Both comparisons stay explicit: an unreadable arrival (NaN age) belongs to neither list.
	const recentAt = (journey: TrackedJourney): boolean => age(journey) < JOURNEY_ARCHIVE_AFTER_MS
	const archivedAt = (journey: TrackedJourney): boolean => age(journey) >= JOURNEY_ARCHIVE_AFTER_MS
	const active = journeys
		.filter(upcoming)
		.sort((a, b) => firstDeparture(a).localeCompare(firstDeparture(b)))
	const ended = journeys
		.filter(one => !upcoming(one))
		.sort((a, b) => firstDeparture(b).localeCompare(firstDeparture(a)))
	return {
		active,
		recent: ended.filter(recentAt),
		archived: ended.filter(archivedAt),
	}
}

interface ActiveSectionProps {
	journeys: TrackedJourney[]
	watches: Watch[]
	now: number
	focusJourneyId?: string | null
	liveJourneyId?: string | null
	liveView?: ReactNode
	native: boolean
	notificationsBlocked: boolean
	liveArrivals?: Record<string, LiveArrival>
	onFare: (id: string, fare: number | null) => void
	onRefresh?: (journey: TrackedJourney) => Promise<void>
	onRemove: (id: string) => void
	onOpenLive?: (journey: TrackedJourney) => void
	onChooseTicketConnection?: (journey: TrackedJourney) => void
	onCheckAlternative?: (journey: TrackedJourney) => void
	onEnableNotifications?: () => Promise<boolean>
}

/** A per-journey card action, or undefined so the card hides it when the list offers none. */
const bindJourney = <Result,>(
	action: ((journey: TrackedJourney) => Result) | undefined, journey: TrackedJourney,
): (() => Result) | undefined => (action ? () => action(journey) : undefined)

const ActiveSection = ({
	journeys, watches, now, focusJourneyId, liveJourneyId, liveView, native, notificationsBlocked, liveArrivals,
	onFare, onRefresh, onRemove, onOpenLive, onChooseTicketConnection, onCheckAlternative, onEnableNotifications,
}: ActiveSectionProps) => {
	const card = (journey: TrackedJourney): ReactNode => {
		if (journey.id === liveJourneyId && liveView) {
			return <LiveJourneyRow key={journey.id}>{liveView}</LiveJourneyRow>
		}
		return (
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
				onRefresh={bindJourney(onRefresh, journey)}
				onRemove={() => onRemove(journey.id)}
				onOpenLive={bindJourney(onOpenLive, journey)}
				onChooseTicketConnection={bindJourney(onChooseTicketConnection, journey)}
				onCheckAlternative={bindJourney(onCheckAlternative, journey)}
				onEnableNotifications={onEnableNotifications}
			/>
		)
	}
	return (
		<section className="journey-section" aria-labelledby="active-journeys-title">
			<h3 id="active-journeys-title" className="caption is-strong">
				{journeys.length === 1 ? 'N\u00e4chste Fahrt' : 'N\u00e4chste Fahrten'}
			</h3>
			<ul className="journey-list">
				{journeys.map(card)}
			</ul>
		</section>
	)
}

export const JourneyList = ({
	journeys, watches = [], now, focusJourneyId, liveJourneyId, liveView, overview,
	native = false, notificationsBlocked = false, liveArrivals,
	onFare, onCompensation, onRefresh, onRemove, onOpenLive, onChooseTicketConnection, onCheckAlternative,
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
	liveArrivals?: Record<string, LiveArrival>
	onFare: (id: string, fare: number | null) => void
	onCompensation?: (id: string, amount: number | null) => void
	onRefresh?: (journey: TrackedJourney) => Promise<void>
	onRemove: (id: string) => void
	onOpenLive?: (journey: TrackedJourney) => void
	onChooseTicketConnection?: (journey: TrackedJourney) => void
	/** Opens the connection list for the journey's route and day (plan change). */
	onCheckAlternative?: (journey: TrackedJourney) => void
	onEnableNotifications?: () => Promise<boolean>
	/** Takes a first-time traveller to the only flow that can fill this list. */
	onSearch?: () => void
}) => {
	if (journeys.length === 0) {
		return onSearch
			? <ProductEmptyState kind="journeys" onSearch={onSearch} />
			: null
	}
	const { active, recent, archived } = partitionJourneys(journeys, now)
	const rows = { watches, now, focusedJourneyId: focusJourneyId, liveJourneyId, liveView, onFare, onCompensation, onRemove }
	const archiveOpen = archived.some(journey => journey.id === focusJourneyId || journey.id === liveJourneyId)

	return (
		<div className="journeys">
			{overview}
			{active.length > 0 && (
				<ActiveSection
					journeys={active}
					watches={watches}
					now={now}
					focusJourneyId={focusJourneyId}
					liveJourneyId={liveJourneyId}
					liveView={liveView}
					native={native}
					notificationsBlocked={notificationsBlocked}
					liveArrivals={liveArrivals}
					onFare={onFare}
					onRefresh={onRefresh}
					onRemove={onRemove}
					onOpenLive={onOpenLive}
					onChooseTicketConnection={onChooseTicketConnection}
					onCheckAlternative={onCheckAlternative}
					onEnableNotifications={onEnableNotifications}
				/>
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
				<details className="disclosure journey-archive" open={archiveOpen || undefined}>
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
