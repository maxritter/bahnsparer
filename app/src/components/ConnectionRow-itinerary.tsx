import { formatClock, transferMinutes } from '../lib/filters.js'
import type { DelayTable } from '../lib/delay-table.js'
import type { ConnectionScore } from '../lib/score.js'
import type { Leg, Realtime } from '../lib/types.js'
import { ArrivalProfile, arrivalBasisLabel } from './ConnectionRow-arrival.js'
import { LegFacts } from './ConnectionRow-legfacts.js'
import { TransferBox, transferPart } from './ConnectionRow-transfer.js'

/**
 * How late DB expects this train to be, or nothing at all.
 *
 * Renders nothing below a minute, and nothing when there is no prognosis - the
 * two cases look the same to a traveller, and both mean "no reason to worry".
 * The expanded view is where the difference is spelled out.
 */
export const Delay = ({ realtime }: { realtime: Realtime | null }) => {
	if (!realtime || realtime.delayMinutes < 1) {
		return null
	}
	return (
		<span className="delay num" title={`Erwartet ${formatClock(realtime.actual)} Uhr`}>
			+{realtime.delayMinutes}
			<span className="sr-only"> Minuten Versp&auml;tung erwartet</span>
		</span>
	)
}

/** The next train the day's list offers from a change, should the booked one be missed. */
export type OnwardAfterMiss = (station: string, afterDeparture: string) => { departure: string, arrival: string } | null

/**
 * Which leg gets the measured arrival under its stop: only the ANCHOR, the
 * last leg with a record - the destination, or the last train before an
 * unlisted S-Bahn or bus to the door. Between 2026-09-06 and 2026-09-17
 * every long-distance train carried its own figures too; Entwurf 2a dropped
 * that, because the transfer box now says what a feeder's lateness means
 * for the change, and a second block of figures per train was the noise
 * travellers could not read past.
 */
export type LegProfile = 'anchor' | null

export const legProfiles = (itinerary: Leg[], delays: DelayTable | null): LegProfile[] => {
	if (!delays) {
		return itinerary.map(() => null)
	}
	const measured = itinerary.map(leg => leg.product !== 'WALK' && delays.lookup(leg, 'to') !== null)
	const anchor = measured.lastIndexOf(true)
	return itinerary.map((_, index) => index === anchor ? 'anchor' : null)
}

const isSameStationWalk = (walk: Leg, stationId: string): boolean =>
	walk.fromExtId === stationId && walk.toExtId === stationId

/** Same-station platform walks belong to the transfer, not a second boarding gap. */
export const transferPredecessor = (legs: readonly Leg[], index: number): Leg | null => {
	const previous = legs[index - 1] ?? null
	const current = legs[index]
	const stationId = current?.fromExtId
	if (previous?.product !== 'WALK' || current?.product === 'WALK' || !stationId) {
		return previous
	}
	let before = index - 1
	while (before >= 0 && legs[before].product === 'WALK') {
		// Equal labels are not station identity: an inter-station walk or an
		// unknown endpoint must retain its actual post-walk boarding window.
		if (!isSameStationWalk(legs[before], stationId)) {
			return previous
		}
		before--
	}
	const arriving = legs[before]
	return arriving?.toExtId === stationId ? arriving : previous
}

const StopNote = ({ note }: { note: string | null | undefined }) => {
	if (!note) {
		return null
	}
	return (
		<>
			<span className="itinerary-rail" aria-hidden="true" />
			<span className="itinerary-service caption itinerary-stop-note">{note}</span>
		</>
	)
}

const PlatformChange = ({ leg }: { leg: Leg }) => {
	if (leg.fromPlatformActual === null || leg.fromPlatformActual === leg.fromPlatform) {
		return null
	}
	return (
		<>
			<span className="itinerary-rail" aria-hidden="true" />
			<span className="itinerary-service caption is-strong">
				Heute Gleis {leg.fromPlatformActual} statt Gleis {leg.fromPlatform}
			</span>
		</>
	)
}

export const ItineraryLeg = ({
	leg, previous, last, profile, firstClass, score, delays, notableCancellation, reliability, changes,
	plannedArrival, onwardAfterMiss,
}: {
	leg: Leg
	previous: Leg | null
	last: boolean
	profile: LegProfile
	firstClass: boolean
	score: ConnectionScore | null
	delays: DelayTable | null
	notableCancellation: boolean
	reliability: number | null
	changes: number
	/** The journey's planned arrival, so a missed change can say how much later you are. */
	plannedArrival: string
	onwardAfterMiss?: OnwardAfterMiss
}) => {
	const walk = leg.product === 'WALK'
	// Never into a walk: the walk IS the transfer, so a gap row in front of it
	// announced "0 min Umstieg - knapp" between a tram and the Fussweg leaving
	// the same stop in the same minute (tester report 2026-08-20, Stuttgart
	// Flughafen/Messe -> Muenchen Hbf). Same-station walks are already folded
	// into `previous`; an inter-station walk retains its boarding window.
	const gap = previous && !walk ? transferMinutes(previous.arrival, leg.departure) : null
	// The ARRIVAL end: leaving on time and arriving late is the ordinary failure,
	// and on a trip with a change it is the arrival that decides whether the
	// connection holds.
	const profileDelays = profile ? delays : null
	const record = profileDelays?.lookup(leg, 'to') ?? null
	// The 30-day layer only ships rows that DISAGREE with the season figure, so
	// a hit here is itself the message - and it carries no p90, which is why the
	// cards stay on the season row and the recent figure gets a labelled pair of
	// its own instead of silently mixing two windows.
	const recentRow = profileDelays?.recent(leg, 'to') ?? null
	// What the same list offers from this station after the booked train, so
	// a missed change has a named answer (2026-09-05 audit, 6b). Read from
	// connections already loaded - it costs no request.
	const onward = gap !== null && onwardAfterMiss ? onwardAfterMiss(leg.from, leg.departure) : null

	return (
		<li className={`itinerary-leg${walk ? ' is-walk' : ''}`}>
			{gap !== null && (
				<TransferBox gap={gap} chance={transferPart(score, leg)} leg={leg} previous={previous}
					onward={onward} plannedArrival={plannedArrival} />
			)}
			<span className="itinerary-time num">
				{formatClock(leg.departure)}
				<Delay realtime={leg.departureRealtime} />
			</span>
			<span className="itinerary-dot" aria-hidden="true" />
			<strong className="itinerary-stop">{leg.from}</strong>
			<span className="itinerary-platform caption">{leg.fromPlatform && <>Gl. {leg.fromPlatform}</>}</span>
			<PlatformChange leg={leg} />
			<StopNote note={leg.fromStopNote} />
			<span className="itinerary-rail" aria-hidden="true" />
			{/*
			  * The direction stays a line of its own only when the train goes on
			  * beyond the traveller's stop - that is what the platform sign says.
			  */}
			<span className="itinerary-service caption">
				<strong>{leg.line}</strong>
				<LegFacts leg={leg} firstClass={firstClass} />
				{leg.direction && leg.direction !== leg.to && (
					<span className="itinerary-direction">Richtung {leg.direction}</span>
				)}
			</span>
			<span className="itinerary-time num">
				{formatClock(leg.arrival)}
				<Delay realtime={leg.arrivalRealtime} />
			</span>
			<span className={`itinerary-dot${last ? '' : ' is-open'}`} aria-hidden="true" />
			<strong className="itinerary-stop">{leg.to}</strong>
			<span className="itinerary-platform caption">{leg.toPlatform && <>Gl. {leg.toPlatform}</>}</span>
			<StopNote note={leg.toStopNote} />
			{record && profileDelays && (
				<ArrivalProfile
					leg={leg}
					record={record}
					recent={recentRow}
					delays={profileDelays}
					basisLabel={arrivalBasisLabel(record, leg)}
					notableCancellation={notableCancellation}
					reliability={reliability}
					changes={changes}
					score={score}
				/>
			)}
		</li>
	)
}
