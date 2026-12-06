import { delayLabel, formatClock, formatDuration, transferMinutes } from '../lib/filters.js'
import type { ConnectionScore, ReliabilityPart } from '../lib/score.js'
import type { Leg } from '../lib/types.js'

/** The score part that measured the change INTO this leg, if any. */
export const transferPart = (score: ConnectionScore | null, leg: Leg): ReliabilityPart | null =>
	score?.parts.find(part => part.minutes !== null && part.label.startsWith(`Umstieg in ${leg.from},`)) ?? null

/**
 * The chance a change holds, as one word (2026-09-17, Entwurf 2a).
 *
 * A traveller asking "how likely do I miss it" is not answered by "50 %
 * Anschlusschance"; they are answered by a tier and the miss share in the
 * same "N von 10" language as the arrival. The cut points are a proposal Max
 * approved with 2a: sicher from 90, meist sicher from 75, knapp from 55,
 * unsicher below. Derived from the fitted probability, so it inherits its
 * calibration and stays historical evidence rather than a forecast.
 */
const transferTier = (probability: number): string => {
	const percent = Math.round(probability * 100)
	if (percent >= 90) {
		return 'Anschluss sicher'
	}
	if (percent >= 75) {
		return 'Anschluss meist sicher'
	}
	if (percent >= 55) {
		return 'Anschluss knapp'
	}
	return 'Anschluss unsicher'
}

/** "5 von 10 Fahrten verpassen ihn" - the miss share of a change, in tenths. */
export const MissedShare = ({ probability }: { probability: number }) => {
	const missed = 10 - Math.round(probability * 10)
	if (missed <= 0) {
		return <>fast keine Fahrt verpasst ihn</>
	}
	if (missed === 1) {
		return <>1 von 10 Fahrten verpasst ihn</>
	}
	return <>{missed} von 10 Fahrten verpassen ihn</>
}

/** Long waits read better in hours: "1 h 24 min Wartezeit" lands, "84 min Umstieg" has to be divided first. */
const TransferWindow = ({ gap }: { gap: number }) => {
	if (gap >= 60) {
		return <>{formatDuration(gap * 60_000)}{' Wartezeit'}</>
	}
	return <>{`${gap} min`}{' Umstieg'}</>
}

const MissedOnward = ({ onward, plannedArrival }: {
	onward: { departure: string, arrival: string }
	plannedArrival: string
}) => {
	const laterBy = transferMinutes(plannedArrival, onward.arrival)
	return (
		<span className="caption">
			Verpasst: {formatClock(onward.departure)} weiter,
			{laterBy !== null && laterBy > 0
				? <> {delayLabel(laterBy).replace(/^\+/, '')} sp&auml;ter da</>
				: <> Ankunft {formatClock(onward.arrival)}</>}
		</span>
	)
}

export const TransferBox = ({ gap, chance, leg, previous, onward, plannedArrival }: {
	gap: number
	chance: ReliabilityPart | null
	leg: Leg
	previous: Leg | null
	onward: { departure: string, arrival: string } | null
	plannedArrival: string
}) => {
	const departurePlatform = leg.fromPlatformActual ?? leg.fromPlatform
	return (
		<>
			<span className="itinerary-rail is-transfer" aria-hidden="true" />
			<div className="itinerary-transfer">
				{/*
				  * The change as advice (2026-09-17, Entwurf 2a): a tier word, the
				  * miss share in tenths, and what missing it costs. Without a
				  * measured chance the box keeps the window and, under ten minutes,
				  * the word "knapp".
				  */}
				<strong>
					{chance
						? transferTier(chance.probability)
						: <>
							<TransferWindow gap={gap} />
							{gap < 10 ? ' \u2013 knapp' : null}
						</>}
				</strong>
				{chance && (
					<span className="caption">
						<TransferWindow gap={gap} />
						{' \u00b7 '}<MissedShare probability={chance.probability} />
					</span>
				)}
				<span className="caption">
					weiter {formatClock(leg.departure)}
					{departurePlatform && <> ab Gleis {departurePlatform}</>}
					{previous?.samePlatformAfter && ', gleicher Bahnsteig'}
				</span>
				{onward && <MissedOnward onward={onward} plannedArrival={plannedArrival} />}
			</div>
		</>
	)
}

