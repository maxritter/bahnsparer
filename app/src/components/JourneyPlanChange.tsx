import { todayInBerlin, weekdayIndex } from '../lib/calendar.js'
import { formatClock } from '../lib/filters.js'
import { brokenTransfers, currentPlanChanges, hhmm, type JourneyPlanChange } from '../lib/journey-plan-change.js'
import type { TrackedJourney } from '../lib/journeys.js'
import { WEEKDAYS_SHORT } from '../lib/labels.js'
import { AlertIcon, InfoIcon } from './Icons.js'

const ChangeText = ({ change }: { change: JourneyPlanChange }) => {
	switch (change.kind) {
		case 'cancelled':
			return <>{change.line} f&auml;llt laut DB zwischen {change.station} und {change.to} aus.</>
		case 'message':
			return <>DB-Meldung zu {change.line}: <span lang="de">{change.text}</span></>
		case 'departure-time':
			return <>Abfahrt in {change.station}: <span className="num">{hhmm(change.current)}</span> statt <span className="num">{hhmm(change.previous)}</span> ({change.line}).</>
		case 'arrival-time':
			return <>Ankunft in {change.station}: <span className="num">{hhmm(change.current)}</span> statt <span className="num">{hhmm(change.previous)}</span> ({change.line}).</>
		default:
			return <>Gleis in {change.station}: {change.current} statt {change.previous} ({change.line}).</>
	}
}

/** When the plan was read: "Stand So, 17:40", in Berlin time. */
const ReadAt = ({ at }: { at: number }) => {
	const instant = new Date(at)
	// One text node, so English reads "As of Sun," rather than the status word "Stand".
	const day = `Stand ${WEEKDAYS_SHORT[weekdayIndex(todayInBerlin(instant))]},`
	return <>{day} <span className="num">{formatClock(instant.toISOString())}</span></>
}

/**
 * What DB already plans differently for a booked journey, read by the
 * Background Runner before the travel day (2026-12 design, variant A): on the
 * card between fare and companion promise. Nothing without a reported change;
 * an unread or unanswered plan is never shown as "keine Aenderung".
 */
export const JourneyPlanChangeHint = ({ journey }: { journey: TrackedJourney }) => {
	const changes = currentPlanChanges(journey.planCheck, journey.legs)
	const readAt = journey.planCheck?.readAt
	if (changes.length === 0 || !readAt) {
		return null
	}
	const transfers = brokenTransfers(changes, journey.legs)
	const decision = changes.some(change => change.kind === 'cancelled') || transfers.length > 0
	const timetableOnly = changes.every(change => change.kind !== 'cancelled' && change.kind !== 'message')
	return (
		<div className="journey-plan-change">
			{changes.map(change => (
				<p
					key={`${change.kind}-${change.legKey}-${change.station}-${change.text ?? ''}`}
					className={`notice${change.kind === 'platform' ? '' : ' is-warn'}`}
				>
					{change.kind === 'platform' ? <InfoIcon /> : <AlertIcon />}
					<span><ChangeText change={change} /></span>
				</p>
			))}
			{transfers.map(station => (
				<p key={`transfer-${station}`} className="notice is-warn">
					<AlertIcon />
					<span>Umstieg in {station} reicht danach nicht mehr.</span>
				</p>
			))}
			<p className="caption">
				<ReadAt at={readAt} />
				{decision && <> &middot; Ob dein Ticket in einem anderen Zug gilt, entscheidet die DB.</>}
				{!decision && timetableOnly && <> &middot; laut DB-Fahrplan</>}
			</p>
		</div>
	)
}

/** Whether the card offers "Alternative pruefen": a cancelled section or a transfer that no longer works. */
export const planNeedsAlternative = (journey: TrackedJourney): boolean => {
	const changes = currentPlanChanges(journey.planCheck, journey.legs)
	return changes.some(change => change.kind === 'cancelled') || brokenTransfers(changes, journey.legs).length > 0
}
